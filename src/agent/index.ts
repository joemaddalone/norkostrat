import type { Agent, EventBus, KVStore, LLMClient } from "../types/index.js";
import { AgentRunner as _AgentRunner } from "./AgentRunner.js";

/**
 * Create an AgentRunner from an agent instance.
 * Convenience factory for the common pattern.
 */
export function createRunner(
  agent: Agent,
  bus: EventBus,
  store: KVStore,
  llm?: LLMClient,
): _AgentRunner {
  return new _AgentRunner(agent, bus, store, llm);
}

// Re-exports for consumers
export { AgentRunner } from "./AgentRunner.js";
export { type Agent, type AgentContext, type AgentResult } from "../types/index.js";
