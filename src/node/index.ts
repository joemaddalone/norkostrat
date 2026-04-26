import type { Node, EventBus, KVStore } from "../types/index.js";
import { NodeRunner as _NodeRunner } from "./NodeRunner.js";

/**
 * Create a NodeRunner from a node instance.
 * Convenience factory for the common pattern.
 */
export function createRunner(
  node: Node,
  bus: EventBus,
  store: KVStore,
  cfg: { maxRetries: number; retryBaseMs: number },
): _NodeRunner {
  return new _NodeRunner(node, bus, store, cfg);
}

// Re-exports for consumers
export { NodeRunner } from "./NodeRunner.js";
export type { Node, NodeContext, NodeResult } from "../types/index.js";
