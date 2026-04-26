// ─────────────────────────────────────────────────────────────────────────────
// CONFIG — Centralised settings from environment variables
// ─────────────────────────────────────────────────────────────────────────────

import { config as envConfig } from "dotenv";

try {
  envConfig();
} catch {
  // .env not found — use defaults
}

export const config = Object.freeze({
  LLM_BASE_URL: process.env.LLM_BASE_URL || "http://localhost:8001",
  LLM_MODEL: process.env.LLM_MODEL || "Qwen3.5-35B",
  MAX_RETRIES: parseInt(process.env.MAX_RETRIES ?? "", 10) || 2,
  RETRY_BASE_MS: parseInt(process.env.RETRY_BASE_MS ?? "", 10) || 800,
  MAX_REVISIONS: parseInt(process.env.MAX_REVISIONS ?? "", 10) || 2,
  OUTPUT_DIR: process.env.OUTPUT_DIR || "./output",
  SERPAPI_KEY: process.env.SERPAPI_KEY || "",
  RETRIEVER_MAX_CHUNKS: parseInt(process.env.RETRIEVER_MAX_CHUNKS ?? "", 10) || 5,
  LLM_TIMEOUT_SHORT_MS: 3 * 60 * 1000, // 3 min — short calls
  LLM_TIMEOUT_LONG_MS: 5 * 60 * 1000, // 5 min — long calls
  PIPELINE_TIMEOUT_MS: 20 * 60 * 1000, // 20 min — full pipeline
  MAX_CONCURRENT_DRAFTS: 3,
} as const);
