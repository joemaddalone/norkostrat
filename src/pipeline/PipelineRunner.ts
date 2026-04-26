// ─────────────────────────────────────────────────────────────────────────────
// PIPELINE RUNNER
// Wires a declarative Pipeline definition to the bus/store/LLM.
// Manages lifecycle (start/stop) and job submission.
// ─────────────────────────────────────────────────────────────────────────────

import { v4 as uuidv4 } from "uuid";
import { config } from "../config.js";
import type { EventBus, KVStore, LLMClient, Pipeline } from "../types/index.js";
import { AgentRunner } from "../agent/AgentRunner.js";

/**
 * Runs a declarative pipeline: wires agents to topics, manages lifecycle,
 * submits jobs, and waits for completion.
 */
export class PipelineRunner {
  private pipeline: Pipeline;
  private bus: EventBus;
  private store: KVStore;
  private llm?: LLMClient;
  private runners: AgentRunner[] = [];
  private started = false;

  constructor(pipeline: Pipeline, bus: EventBus, store: KVStore, llm?: LLMClient) {
    this.pipeline = pipeline;
    this.bus = bus;
    this.store = store;
    this.llm = llm;
  }

  /**
   * Start the pipeline — create runners and subscribe to all topics.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    for (const step of this.pipeline.steps) {
      const runner = new AgentRunner(step.agent, this.bus, this.store, this.llm);
      await runner.start();
      this.runners.push(runner);
    }
  }

  /**
   * Stop the pipeline — unsubscribe all runners.
   */
  async stop(): Promise<void> {
    this.started = false;
    await Promise.allSettled(this.runners.map((r) => r.stop()));
    this.runners = [];
  }

  /**
   * Submit a job to the pipeline.
   * Creates a UUID, seeds the store, publishes to the start topic,
   * and waits for the "published" event (or timeout).
   */
  async submitJob(rawTopic: string): Promise<void> {
    const id = uuidv4();

    console.log(`\n${"─".repeat(60)}`);
    console.log(`  Job  →  ${rawTopic}`);
    console.log(`  ID   →  ${id}`);
    console.log(`  LLM  →  ${config.LLM_MODEL} @ ${config.LLM_BASE_URL}`);
    console.log(`${"─".repeat(60)}\n`);

    // Seed the store
    const seedData = this.pipeline.seedFn(id, rawTopic);
    await this.store.set(id, seedData);
    console.log(`[pipeline] 📦  store seeded  (job ${id})`);

    // Set up timeout
    const PIPELINE_TIMEOUT_MS = config.PIPELINE_TIMEOUT_MS;
    const keepAlive = setInterval(() => {}, 5_000);

    const timeoutHandle = setTimeout(() => {
      clearInterval(keepAlive);
      console.error(
        "\n❌  PIPELINE TIMEOUT — no \"published\" event after 20 minutes.",
      );
      console.error("    Check agent logs above for last successful step.");
      process.exit(2);
    }, PIPELINE_TIMEOUT_MS);
    if (timeoutHandle.unref) timeoutHandle.unref();

    // Listen for the final topic (last step's output)
    const finalTopic = this.pipeline.steps[this.pipeline.steps.length - 1].outputTopic;
    await this.bus.subscribe(finalTopic, async (envelope) => {
      const p = envelope.payload as { id?: string };
      if (p.id !== id) return;
      clearInterval(keepAlive);
      clearTimeout(timeoutHandle);
      console.log(`\n${"=".repeat(60)}`);
      console.log("🎉  PIPELINE COMPLETE!");
      console.log(`    Job ID : ${id}`);
      console.log(`    Topic  : ${rawTopic}`);
      console.log(`    Output : ${config.OUTPUT_DIR}/`);
      console.log(`${"=".repeat(60)}\n`);
      setTimeout(() => process.exit(0), 500);
    });

    // Kick off the pipeline
    await this.bus.publish(this.pipeline.startTopic, { id }, "pipeline");
    console.log(`[pipeline] 🚀  fired "${this.pipeline.startTopic}"  (job ${id})\n`);
  }
}
