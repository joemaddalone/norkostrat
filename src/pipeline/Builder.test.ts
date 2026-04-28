import { describe, expect, it } from "bun:test";
import { createBus } from "../bus/index.js";
import { createStore } from "../store/index.js";
import { PipelineRunner } from "./PipelineRunner.js";
import { pipeline } from "./Builder.js";
import type { Node, Pipeline } from "../types/index.js";

// Yield for setImmediate dispatch
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("PipelineBuilder", () => {
  it("builds a pipeline from fluent steps", () => {
    const nodeA: Node = {
      name: "nodeA",
      async process() { return { patch: {} }; },
    };
    const nodeB: Node = {
      name: "nodeB",
      async process() { return { patch: {} }; },
    };

    const p = pipeline("test")
      .step("a.in", nodeA, "a.out")
      .step("a.out", nodeB, "b.out")
      .build(() => ({}));

    expect(p.name).toBe("test");
    expect(p.startTopic).toBe("a.in");
    expect(p.steps).toHaveLength(2);
    expect(p.steps[0].node).toBe(nodeA);
    expect(p.steps[1].node).toBe(nodeB);
  });

  it("runs a built pipeline end-to-end", async () => {
    const bus = createBus();
    const store = createStore();

    const step1: Node = {
      name: "step1",
      async process(content) {
        const input = (content as any).input as string;
        return { patch: { step1Result: input.toUpperCase() } };
      },
    };

    const step2: Node = {
      name: "step2",
      async process(content) {
        const step1Result = (content as any).step1Result as string;
        return { patch: { step2Result: `${step1Result}!` } };
      },
    };

    const pipelineDef: Pipeline = pipeline("fluent-test")
      .step("pipeline.start", step1, "step1.done")
      .step("step1.done", step2, "pipeline.done")
      .withConfig({ maxRetries: 3 })
      .build((id) => ({ id, input: "hello" }));

    const runner = new PipelineRunner(pipelineDef, bus, store);
    await runner.start();

    const jobId = await runner.submitJob("hello");
    await tick();
    await tick();

    const record = store.get(jobId) as Record<string, unknown> | null;
    expect(record?.step1Result).toBe("HELLO");
    expect(record?.step2Result).toBe("HELLO!");

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("multi-topic node subscribes to all declared topics in built pipeline", async () => {
    const bus = createBus();
    const store = createStore();
    const processed: string[] = [];

    const multiNode: Node = {
      name: "multiNode",
      inputTopics: ["source.a", "source.b"],
      async process() {
        processed.push("done");
        return { patch: {} };
      },
    };

    const pipelineDef: Pipeline = pipeline("multi-test")
      .step("source.a", multiNode, "multi.out")
      .build((id) => ({ id }));

    const runner = new PipelineRunner(pipelineDef, bus, store);
    await runner.start();

    // Publish to both input topics — multiNode listens on both
    store.set("job-1", { id: "job-1" });
    await bus.publish("source.a", { id: "job-1" }, "test");
    await tick();

    store.set("job-2", { id: "job-2" });
    await bus.publish("source.b", { id: "job-2" }, "test");
    await tick();

    expect(processed).toHaveLength(2);

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });
});
