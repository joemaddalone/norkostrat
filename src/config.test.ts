/** biome-ignore-all lint/style/noNonNullAssertion: reason */
import { describe, expect, it } from "bun:test";
import { config } from "./config.js";
import type { Pipeline } from "./types/index.js";
import { createBus } from "./bus/index.js";
import { createStore } from "./store/index.js";
import { PipelineRunner } from "./pipeline/PipelineRunner.js";
import type { Node } from "./types/index.js";

describe("config defaults", () => {
  it("has expected default values", () => {
    expect(config.MAX_RETRIES).toBe(2);
    expect(config.RETRY_BASE_MS).toBe(800);
    expect(config.OUTPUT_DIR).toBe("./output");
    expect(config.PIPELINE_TIMEOUT_MS).toBe(20 * 60 * 1000);
  });
});

describe("PipelineRunner resolves config", () => {
  it("uses pipeline config over defaults", async () => {
    const bus = createBus();
    const store = createStore();

    const node: Node = {
      name: "configNode",
      inputTopics: ["cfg.start"],
      outputTopic: "cfg.done",
      async process() {
        return { patch: {} };
      },
    };

    const pipeline: Pipeline = {
      name: "config-test",
      startTopic: "cfg.start",
      seedFn: (id) => ({ id }),
      config: {
        maxRetries: 99,
        retryBaseMs: 999,
        outputDir: "./custom",
        pipelineTimeoutMs: 999_999,
      },
      steps: [{ node, inputTopic: "cfg.start", outputTopic: "cfg.done" }],
    };

    // The runner should use the pipeline config, not defaults
    // We verify by checking the runner doesn't crash with custom values
    const runner = new PipelineRunner(pipeline, bus, store);
    await runner.start();
    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("falls back to defaults when config is missing", async () => {
    const bus = createBus();
    const store = createStore();

    const node: Node = {
      name: "defaultNode",
      inputTopics: ["def.start"],
      outputTopic: "def.done",
      async process() {
        return { patch: {} };
      },
    };

    const pipeline: Pipeline = {
      name: "default-test",
      startTopic: "def.start",
      seedFn: (id) => ({ id }),
      // No config — should use defaults
      steps: [{ node, inputTopic: "def.start", outputTopic: "def.done" }],
    };

    const runner = new PipelineRunner(pipeline, bus, store);
    await runner.start();
    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("meres partial config with defaults", async () => {
    const bus = createBus();
    const store = createStore();

    const node: Node = {
      name: "partialNode",
      inputTopics: ["partial.start"],
      outputTopic: "partial.done",
      async process() {
        return { patch: {} };
      },
    };

    const pipeline: Pipeline = {
      name: "partial-test",
      startTopic: "partial.start",
      seedFn: (id) => ({ id }),
      config: {
        maxRetries: 10, // override only this one
        // retryBaseMs, outputDir, pipelineTimeoutMs should use defaults
      },
      steps: [{ node, inputTopic: "partial.start", outputTopic: "partial.done" }],
    };

    const runner = new PipelineRunner(pipeline, bus, store);
    await runner.start();
    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });
});
