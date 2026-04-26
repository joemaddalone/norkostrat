export { type KVStore } from "../types/index.js";
export { MemoryStore } from "./MemoryStore.js";
import { MemoryStore } from "./MemoryStore.js";

/**
 * Create a new in-memory key-value store.
 * Swap to a different implementation (RedisStore, etc.) by changing this factory.
 */
export function createStore(): MemoryStore {
  return new MemoryStore();
}
