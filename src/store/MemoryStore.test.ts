/** biome-ignore-all lint/style/noNonNullAssertion: <explanation> */
import { describe, expect, it } from "bun:test";
import { createStore } from "./index.js";

describe("createStore", () => {
  it("sets and gets a record", () => {
    const store = createStore();

    store.set("job-1", { name: "test", value: 42 });
    const record = store.get<{ name: string; value: number }>("job-1");

    expect(record!).toEqual({ name: "test", value: 42 });

    store.disconnect();
  });

  it("returns null for missing records", () => {
    const store = createStore();

    expect(store.get("nonexistent")).toBeNull();

    store.disconnect();
  });

  it("overwrites on set", () => {
    const store = createStore();

    store.set("job-1", { value: 1 });
    store.set("job-1", { value: 2 });

    expect(store.get<{ value: number }>("job-1")!).toEqual({ value: 2 });

    store.disconnect();
  });

  it("updates with shallow merge", () => {
    const store = createStore();

    store.set("job-1", { name: "test", value: 1 });
    store.update("job-1", { value: 2 });

    const record = store.get<{ name: string; value: number; updatedAt: string }>("job-1");
    expect(record!).toHaveProperty("name", "test");
    expect(record!).toHaveProperty("value", 2);
    expect(record!).toHaveProperty("updatedAt");

    store.disconnect();
  });

  it("reads a single field", () => {
    const store = createStore();

    store.set("job-1", { name: "test", value: 42 });
    const name = store.getField<string>("job-1", "name");

    expect(name).toBe("test");
    expect(store.getField<number>("job-1", "value")).toBe(42);

    store.disconnect();
  });

  it("appends to an array field", () => {
    const store = createStore();

    store.set("job-1", { tags: ["a"] });
    store.append("job-1", "tags", ["b", "c"]);

    expect(store.getField<string[]>("job-1", "tags")).toEqual(["a", "b", "c"]);

    store.disconnect();
  });

  it("creates array if field does not exist on append", () => {
    const store = createStore();

    store.set("job-1", { name: "test" });
    store.append("job-1", "tags", ["a", "b"]);

    expect(store.getField<string[]>("job-1", "tags")).toEqual(["a", "b"]);

    store.disconnect();
  });

  it("disconnects (clears all data)", () => {
    const store = createStore();

    store.set("job-1", { name: "test" });
    store.disconnect();

    expect(store.get("job-1")).toBeNull();
  });
});
