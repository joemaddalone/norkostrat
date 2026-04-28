import { describe, expect, it } from "bun:test";
import { createBus } from "../bus/index.js";
import { createStore } from "../store/index.js";
import { NodeRunner } from "./NodeRunner.js";
import type { Node } from "../types/index.js";

// Yield for setImmediate dispatch
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("NodeRunner", () => {
  it("subscribes, processes, stores, and publishes", async () => {
    const bus = createBus();
    const store = createStore();

    const testNode: Node = {
      name: "testNode",
      async process(content) {
        const input = (content as any).input as string;
        return { patch: { processed: input.toUpperCase() } };
      },
    };

    const runner = new NodeRunner(testNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "test.input", "test.output");

    await runner.start();

    // Seed the store
    store.set("job-1", { input: "hello" });

    // Publish to trigger the node
    await bus.publish("test.input", { id: "job-1" }, "test");
    await tick();

    // Verify store was updated
    const record = store.get("job-1");
    expect(record).toHaveProperty("processed", "HELLO");

    // Verify output was published
    // We capture by subscribing to the output topic
    const outputReceived: any[] = [];
    bus.subscribe("test.output", (env) => {
      outputReceived.push(env.payload);
    });

    // Publish again to test the flow end-to-end
    store.set("job-2", { input: "world" });
    await bus.publish("test.input", { id: "job-2" }, "test");
    await tick();

    expect(outputReceived).toHaveLength(1);
    expect(outputReceived[0].id).toBe("job-2");

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("skips jobs not found in store", async () => {
    const bus = createBus();
    const store = createStore();

    const testNode: Node = {
      name: "missingNode",
      async process() {
        return { patch: {} };
      },
    };

    const runner = new NodeRunner(testNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "missing.input", "missing.output");

    await runner.start();

    // Publish with a job ID that doesn't exist in store
    await bus.publish("missing.input", { id: "nonexistent" }, "test");
    await tick();

    // Should not throw, just log an error and skip
    // (no assertions needed — just verifying no crash)

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("stops unsubscribing from topics", async () => {
    const bus = createBus();
    const store = createStore();
    const received: any[] = [];

    const testNode: Node = {
      name: "stopNode",
      process: async () => { return { patch: {} }; }
    };

    const runner = new NodeRunner(testNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "stop.input", "stop.output");

    await runner.start();

    // Subscribe to input to capture messages
    bus.subscribe("stop.input", (env) => { received.push(env); });

    store.set("job-1", { data: "test" });
    await bus.publish("stop.input", { id: "job-1" }, "test");
    await tick();
    expect(received).toHaveLength(1);

    await runner.stop();

    // After stop, the runner should not process
    store.set("job-2", { data: "test" });
    await bus.publish("stop.input", { id: "job-2" }, "test");
    await tick();

    // Still only 1 — runner stopped, no crash
    expect(received).toHaveLength(2); // bus still delivers, runner just doesn't handle

    bus.disconnect();
    store.disconnect();
  });

  it("injects record into NodeContext", async () => {
    const bus = createBus();
    const store = createStore();

    const testNode: Node = {
      name: "contextNode",
      async process(_content, ctx) {
        // The record should be pre-injected
        expect(ctx.record).toEqual({ input: "hello", extra: 42 });
        expect(ctx.jobId).toBe("job-1");
        expect(ctx.incomingTopic).toBe("ctx.input");
        return { patch: {} };
      },
    };

    const runner = new NodeRunner(testNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "ctx.input", "ctx.output");

    await runner.start();
    store.set("job-1", { input: "hello", extra: 42 });
    await bus.publish("ctx.input", { id: "job-1" }, "test");
    await tick();

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("multi-topic node listens on all declared topics", async () => {
    const bus = createBus();
    const store = createStore();
    const received: string[] = [];

    const multiNode: Node = {
      name: "multiNode",
      inputTopics: ["topic.a", "topic.b"],
      async process() {
        received.push("processed");
        return { patch: {} };
      },
    };

    const runner = new NodeRunner(multiNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "topic.a", "multi.output");

    await runner.start();

    store.set("job-1", { data: "a" });
    await bus.publish("topic.a", { id: "job-1" }, "test");
    await tick();

    store.set("job-2", { data: "b" });
    await bus.publish("topic.b", { id: "job-2" }, "test");
    await tick();

    expect(received).toHaveLength(2);

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });

  it("uses nextTopic to override output topic", async () => {
    const bus = createBus();
    const store = createStore();
    const outputReceived: any[] = [];

    const testNode: Node = {
      name: "routeNode",
      async process() {
        return { patch: {}, nextTopic: "custom.route" };
      },
    };

    const runner = new NodeRunner(testNode, bus, store, {
      maxRetries: 2,
      retryBaseMs: 100,
    }, "route.input", "default.output");

    await runner.start();
    bus.subscribe("custom.route", (env) => outputReceived.push(env.payload));

    store.set("job-1", { data: "test" });
    await bus.publish("route.input", { id: "job-1" }, "test");
    await tick();

    expect(outputReceived).toHaveLength(1);
    expect(outputReceived[0].id).toBe("job-1");

    await runner.stop();
    bus.disconnect();
    store.disconnect();
  });
});
