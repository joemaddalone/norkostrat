import { describe, expect, it } from "bun:test";
import { createBus } from "./index.js";
import type { Envelope } from "../types/index.js";

// Yield to event loop for setImmediate dispatch
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createBus", () => {
  it("publishes and receives messages on a topic", async () => {
    const bus = createBus();
    const received: Envelope<string>[] = [];

    bus.subscribe<string>("test.topic", (env) => {
      received.push(env);
    });

    await bus.publish("test.topic", "hello", "sender");
    await tick();

    expect(received).toHaveLength(1);
    expect(received[0].topic).toBe("test.topic");
    expect(received[0].payload).toBe("hello");
    expect(received[0].source).toBe("sender");
    expect(received[0].id).toBeDefined();
    expect(received[0].timestamp).toBeDefined();

    bus.disconnect();
  });

  it("delivers to multiple subscribers", async () => {
    const bus = createBus();
    const received1: Envelope<string>[] = [];
    const received2: Envelope<string>[] = [];

    bus.subscribe<string>("multi.topic", (env) => { received1.push(env); });
    bus.subscribe<string>("multi.topic", (env) => { received2.push(env); });

    await bus.publish("multi.topic", "data", "sender");
    await tick();

    expect(received1).toHaveLength(1);
    expect(received2).toHaveLength(1);

    bus.disconnect();
  });

  it("unsubscribes correctly", async () => {
    const bus = createBus();
    const received: Envelope<string>[] = [];
    const handler = (env: Envelope<string>) => { received.push(env); };

    bus.subscribe("unsub.topic", handler);
    await bus.publish("unsub.topic", "before", "sender");
    await tick();
    expect(received).toHaveLength(1);

    bus.unsubscribe("unsub.topic", handler);
    await bus.publish("unsub.topic", "after", "sender");
    await tick();
    expect(received).toHaveLength(1); // unchanged

    bus.disconnect();
  });

  it("deduplicates envelopes within the window", async () => {
    const bus = createBus();
    const received: Envelope<string>[] = [];

    bus.subscribe<string>("dedup.topic", (env) => { received.push(env); });

    const payload = { id: "same-id" };
    await bus.publish("dedup.topic", payload, "sender");
    await tick();
    // Second publish with same envelope ID+topic is deduped
    await bus.publish("dedup.topic", payload, "sender");
    await tick();

    expect(received).toHaveLength(1);

    bus.disconnect();
  });

  it("disconnects cleanly", async () => {
    const bus = createBus();
    await bus.disconnect(); // should not throw
  });
});
