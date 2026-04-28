// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC API — Import this from the package
// ─────────────────────────────────────────────────────────────────────────────

// Types
export type {
  Topic,
  Envelope,
  KVStore,
  EventBus,
  EventHandler,
  Node,
  NodeContext,
  NodeResult,
  PipelineStep,
  SeedFn,
  PipelineConfig,
  Pipeline,
} from "../types/index.js";

// Factories
export { createBus } from "../bus/index.js";
export { createStore } from "../store/index.js";

// Runner
export { PipelineRunner } from "../pipeline/PipelineRunner.js";

// Fluent builder
export { pipeline } from "../pipeline/Builder.js";

// Defaults (fallback — override via Pipeline.config)
export { config } from "../config.js";
