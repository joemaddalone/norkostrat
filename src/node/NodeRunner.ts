// ─────────────────────────────────────────────────────────────────────────────
// NODE RUNNER — The glue that wraps any Node
//
// Responsibilities:
//   - Subscribe to node's input topics
//   - Validate incoming envelopes
//   - Fetch store data for the job
//   - Call node.process() with retry + exponential backoff
//   - Update store with result
//   - Publish to output topic
//
// The node itself is a plain object — no inheritance, no lifecycle.
// ─────────────────────────────────────────────────────────────────────────────

import type {
  Node,
  NodeContext,
  EventBus,
  Envelope,
  KVStore,
  Topic,
} from "../types/index.js";

/**
 * Wrap a node with lifecycle, retry, store, and publish logic.
 */
export class NodeRunner {
  // Stored once so start() and stop() share the same reference.
  private handler = this.handleEnvelope.bind(this);

  constructor(
    private node: Node<unknown, unknown>,
    private bus: EventBus,
    private store: KVStore,
    private cfg: { maxRetries: number; retryBaseMs: number },
    private inputTopic: Topic,
    private outputTopic: Topic,
  ) {}

  /** Start the runner — subscribe to the assigned input topic(s). */
  async start(): Promise<void> {
    registerShutdownOnce();
    // Multi-topic nodes: subscribe to all declared topics
    const topics = this.node.inputTopics ?? [this.inputTopic];
    for (const topic of topics) {
      this.bus.subscribe(topic, this.handler);
      console.log(`[${this.node.name}] 🟢  listening on  "${topic}"`);
    }
  }

  /** Stop the runner — unsubscribe from all assigned input topics. */
  async stop(): Promise<void> {
    const topics = this.node.inputTopics ?? [this.inputTopic];
    for (const topic of topics) {
      this.bus.unsubscribe(topic, this.handler);
    }
    console.log(`[${this.node.name}] 🔴  stopping`);
  }

  /** Handle an incoming envelope: validate → fetch → process → store → publish. */
  private async handleEnvelope(envelope: Envelope): Promise<void> {
    const reason = invalidReason(envelope);
    if (reason) {
      console.warn(`[${this.node.name}] ⚠  Invalid message — ${reason}`);
      return;
    }

    const jobId = (envelope.payload as { id?: string }).id ?? "unknown";
    const incomingTopic = envelope.topic;
    console.log(`[${this.node.name}] 📥  received  "${incomingTopic}"  (job ${jobId})`);

    const t0 = Date.now();

    const content = this.store.get(jobId);
    if (!content) {
      console.error(`[${this.node.name}] Content ${jobId} not found in store — skipping`);
      return;
    }

    const ctx: NodeContext = {
      store: this.store,
      bus: this.bus,
      jobId,
      incomingTopic,
      attempt: 0,
      record: content,
    };

    const result = await withRetry(
      (attempt) => this.node.process(content, { ...ctx, attempt }),
      this.cfg.maxRetries,
      this.cfg.retryBaseMs,
      (err, attempt) => console.error(
        `[${this.node.name}] process() error (attempt ${attempt}/${this.cfg.maxRetries}): ${err.message}`,
      ),
    );

    if (!result) return;

    const patch = result.patch ?? (result as unknown as Record<string, unknown>);

    // Determine output topic: nextTopic overrides the step's outputTopic
    const publishTo = result.nextTopic ?? this.outputTopic;

    this.store.update(jobId, {
      ...patch,
      [`${this.node.name}_completedAt`]: new Date().toISOString(),
    });

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.log(`[${this.node.name}] ✅  done in ${elapsed}s — publishing  "${publishTo}"`);

    await this.bus.publish(publishTo, { id: jobId }, this.node.name);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

/** Returns null if valid, or a reason string if invalid. */
function invalidReason(msg: unknown): string | null {
  const p = (msg as Envelope)?.payload as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object") return "Missing or invalid payload";
  if (!p.id) return "Missing payload.id";
  return null;
}

/** Retry with exponential backoff. Throws on final failure. */
async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  maxRetries: number,
  baseMs: number,
  onError?: (err: Error, attempt: number) => void,
): Promise<T> {
  for (let i = 1; i <= maxRetries; i++) {
    try {
      return await fn(i);
    } catch (err) {
      onError?.(err as Error, i);
      if (i === maxRetries) throw err;
      await sleep(baseMs * 2 ** (i - 1));
    }
  }
  throw new Error("unreachable");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let shutdownRegistered = false;

function registerShutdownOnce(): void {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const shutdown = (sig: string) => {
    console.log(`\n[system] ${sig} received — shutting down…`);
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
