// ─────────────────────────────────────────────────────────────────────────────
// PIPELINE RUNNER
// Wires a declarative Pipeline definition to the bus/store.
// Manages lifecycle (start/stop) and job submission.
// ─────────────────────────────────────────────────────────────────────────────

import { v4 as uuidv4 } from "uuid";
import { config } from "../config.js";
import type { EventBus, KVStore, Pipeline } from "../types/index.js";
import { NodeRunner } from "../node/NodeRunner.js";

/** Resolve pipeline config with global defaults as fallback. */
function resolveConfig(pipeline: Pipeline) {
  const p = pipeline.config ?? {};
  return {
    maxRetries: p.maxRetries ?? config.MAX_RETRIES,
    retryBaseMs: p.retryBaseMs ?? config.RETRY_BASE_MS,
    outputDir: p.outputDir ?? config.OUTPUT_DIR,
    pipelineTimeoutMs: p.pipelineTimeoutMs ?? config.PIPELINE_TIMEOUT_MS,
  };
}

/**
 * Runs a declarative pipeline: wires nodes to topics, manages lifecycle,
 * submits jobs, and waits for completion.
 */
export class PipelineRunner {
  private pipeline: Pipeline;
  private bus: EventBus;
  private store: KVStore;
  private cfg: ReturnType<typeof resolveConfig>;
  private runners: NodeRunner[] = [];
  private started = false;

  constructor(pipeline: Pipeline, bus: EventBus, store: KVStore) {
    this.pipeline = pipeline;
    this.bus = bus;
    this.store = store;
    this.cfg = resolveConfig(pipeline);
  }

  /**
   * Start the pipeline — create runners and subscribe to all topics.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    for (const step of this.pipeline.steps) {
      const runner = new NodeRunner(
        step.node,
        this.bus,
        this.store,
        this.cfg,
        step.inputTopic,
        step.outputTopic,
      );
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
   * @param rawTopic - The topic to publish the job to.
   * @param seedData - Optional seed data. When provided, overrides seedFn
   *   (useful for resume scenarios where you need control over initial state).
   */
  async submitJob(rawTopic: string, seedData?: Record<string, unknown>): Promise<string> {
    const id = uuidv4();

    console.log(`\n${"─".repeat(60)}`);
    console.log(`  Job  →  ${rawTopic}`);
    console.log(`  ID   →  ${id}`);
    console.log(`${"─".repeat(60)}\n`);

    // Seed the store — use provided seedData or call seedFn
    const data = seedData ?? this.pipeline.seedFn(id, rawTopic);
    this.store.set(id, data);
    console.log(`[pipeline] 📦  store seeded  (job ${id})`);

    // Set up timeout
    const keepAlive = setInterval(() => {}, 5_000);

    const timeoutHandle = setTimeout(() => {
      clearInterval(keepAlive);
      console.error(
        "\n❌  PIPELINE TIMEOUT — no \"published\" event after 20 minutes.",
      );
      console.error("    Check node logs above for last successful step.");
      process.exit(2);
    }, this.cfg.pipelineTimeoutMs);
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
      console.log(`${"=".repeat(60)}\n`);
      setTimeout(() => process.exit(0), 500);
    });

    // Kick off the pipeline
    await this.bus.publish(this.pipeline.startTopic, { id }, "pipeline");
    console.log(`[pipeline] 🚀  fired "${this.pipeline.startTopic}"  (job ${id})\n`);
    return id;
  }
}
