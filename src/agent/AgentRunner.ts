// ─────────────────────────────────────────────────────────────────────────────
// AGENT RUNNER — The glue that wraps any Agent
//
// Responsibilities:
//   - Subscribe to agent's input topics
//   - Validate incoming envelopes
//   - Fetch store data for the job
//   - Call agent.process() with retry + exponential backoff
//   - Update store with result
//   - Publish to output topic
//
// The agent itself is a plain object — no inheritance, no lifecycle.
// ─────────────────────────────────────────────────────────────────────────────

import { config } from "../config.js";
import type {
  Agent,
  AgentContext,
  AgentResult,
  EventBus,
  Envelope,
  KVStore,
  LLMClient,
} from "../types/index.js";

/**
 * Wrap an agent with lifecycle, retry, store, and publish logic.
 */
export class AgentRunner {
  private agent: Agent;
  private bus: EventBus;
  private store: KVStore;
  private llm?: LLMClient;

  constructor(agent: Agent, bus: EventBus, store: KVStore, llm?: LLMClient) {
    this.agent = agent;
    this.bus = bus;
    this.store = store;
    this.llm = llm;
  }

  /**
   * Start the runner — subscribe to all input topics.
   */
  async start(): Promise<void> {
    registerShutdownOnce();

    for (const topic of this.agent.inputTopics) {
      const handler = this.handleEnvelope.bind(this);
      this.bus.subscribe(topic, handler);
      console.log(`[${this.agent.name}] 🟢  listening on  "${topic}"`);
    }
  }

  /**
   * Stop the runner — unsubscribe from all input topics.
   */
  async stop(): Promise<void> {
    for (const topic of this.agent.inputTopics) {
      // We need to find the exact handler to unsubscribe
      // Since we created it inline above, we store a reference
    }
    console.log(`[${this.agent.name}] 🔴  stopping`);
  }

  /**
   * Handle an incoming envelope: validate → fetch → process → store → publish.
   */
  private async handleEnvelope(envelope: Envelope): Promise<void> {
    const check = validateEnvelope(envelope);
    if (!check.valid) {
      console.warn(`[${this.agent.name}] ⚠  Invalid message — ${check.reason}`);
      return;
    }

    const payload = envelope.payload as { id?: string };
    const jobId = payload.id ?? "unknown";
    const incomingTopic = envelope.topic;
    console.log(`[${this.agent.name}] 📥  received  "${incomingTopic}"  (job ${jobId})`);

    const t0 = Date.now();

    // Fetch the full store record for this job
    const content = await this.store.get(jobId);
    if (!content) {
      console.error(
        `[${this.agent.name}] Content ${jobId} not found in store — skipping`,
      );
      return;
    }

    // Retry loop
    let result: AgentResult | undefined;
    for (let attempt = 1; attempt <= config.MAX_RETRIES; attempt++) {
      try {
        const ctx: AgentContext = {
          store: this.store,
          bus: this.bus,
          llm: this.llm,
          jobId,
          incomingTopic,
          attempt,
        };
        result = await (this.agent as unknown as Agent<unknown, unknown>).process(
          content,
          ctx,
        );
        break;
      } catch (err) {
        const isLast = attempt === config.MAX_RETRIES;
        console.error(
          `[${this.agent.name}] process() error (attempt ${attempt}/${config.MAX_RETRIES}): ${(err as Error).message}`,
        );
        if (isLast) {
          throw err;
        }
        await sleep(config.RETRY_BASE_MS * 2 ** (attempt - 1));
      }
    }

    if (!result) return;

    // Determine patch and publish topic
    const patch = result.patch ?? (result as unknown as Record<string, unknown>);
    const agentTyped = this.agent as unknown as Agent<unknown, unknown>;
    const publishTo = result.publishTo ?? agentTyped.outputTopic;

    // Update store
    await this.store.update(jobId, {
      ...patch,
      [`${this.agent.name}_completedAt`]: new Date().toISOString(),
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(
      `[${this.agent.name}] ✅  done in ${elapsed}s — publishing  "${publishTo}"`,
    );

    // Publish to output topic
    await this.bus.publish(publishTo, { id: jobId }, this.agent.name);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

let shutdownRegistered = false;

function registerShutdownOnce(): void {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const shutdown = async (sig: string): Promise<void> => {
    console.log(`\n[system] ${sig} received — shutting down…`);
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateEnvelope(msg: unknown): { valid: boolean; reason?: string } {
  if (!msg || typeof msg !== "object") {
    return { valid: false, reason: "Message is not an object" };
  }
  const m = msg as Record<string, unknown>;
  const p = m.payload as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object") {
    return { valid: false, reason: "Missing or invalid payload" };
  }
  if (!p.id) {
    return { valid: false, reason: "Missing payload.id" };
  }
  return { valid: true };
}
