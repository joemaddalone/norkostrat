// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — Fallback defaults
// Pipeline authors override these via Pipeline.config in their definition.
// ─────────────────────────────────────────────────────────────────────────────

export const config = Object.freeze({
  MAX_RETRIES: 2,
  RETRY_BASE_MS: 800,
  OUTPUT_DIR: "./output",
  PIPELINE_TIMEOUT_MS: 20 * 60 * 1000, // 20 min — full pipeline
} as const);
