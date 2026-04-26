import { describe, expect, it } from "bun:test";
import { createBus } from "../bus/index.js";
import { createStore } from "../store/index.js";
import { PipelineRunner } from "./PipelineRunner.js";
import type { Node, Pipeline } from "../types/index.js";

// Yield for setImmediate dispatch
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("PipelineRunner", () => {
  it("runs a two-step pipeline end-to-end", async () => {
    const bus = createBus();
    const store = createStore();

    const step1Node: Node<string, string> = {
      name: "step1",
      inputTopics: ["pipeline.start"],
      outputTopic: "step1.done",
      async process(content) {
        const input = (content as any).input as string;
        return { patch: { step1Result: input.toUpperCase() } };
      },
    };

    const step2Node: Node<Record<string, unknown>, void> = {
      name: "step2",
      inputTopics: ["step1.done"],
      outputTopic: "pipeline.done",
      async process(content) {
        const step1Result = (content as any).step1Result as string;
        return { patch: { step2Result: `${step1Result}!` } };
      },
    };

    const pipeline: Pipeline = {
      name: "test-pipeline",
      startTopic: "pipeline.start",
      seedFn: (id, input) => ({ id, input }),
      steps: [
        { node: step1Node, inputTopic: "pipeline.start", outputTopic: "step1.done" },
        { node: step2Node, inputTopic: "step1.done", outputTopic: "pipeline.done" },
      ],
    };

    const runner = new PipelineRunner(pipeline, bus, store);
    await runner.start();

    const jobId = await runner.submitJob("hello");
    await tick();
    await tick(); // allow second step to complete

    // Verify the pipeline completed by checking the job record directly
    const record = store.get(jobId) as Record<string, unknown> | null;
    expect(record?.step1Result).toBe("HELLO");
    expect(record?.step2Result).toBe("HELLO!");

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("uses pipeline config when provided", async () => {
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
        maxRetries: 5,
        retryBaseMs: 100,
        outputDir: "./custom-output",
        pipelineTimeoutMs: 60_000,
      },
      steps: [{ node, inputTopic: "cfg.start", outputTopic: "cfg.done" }],
    };

    const runner = new PipelineRunner(pipeline, bus, store);
    await runner.start();

    // No assertions needed — just verify no crash with custom config
    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("uses default config when not provided", async () => {
    const bus = createBus();
    const store = createStore();

    const node: Node = {
      name: "defaultConfigNode",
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

    // No assertions needed — just verify no crash with missing config
    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });
});
