export { type EventBus, type EventHandler, type Topic } from "../types/index.js";
export { MemoryBus } from "./MemoryBus.js";
import { MemoryBus } from "./MemoryBus.js";

/**
 * Create a new in-memory event bus.
 * Swap to a different implementation (RedisBus, etc.) by changing this factory.
 */
export function createBus(): MemoryBus {
  return new MemoryBus();
}
