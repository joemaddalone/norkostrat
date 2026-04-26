// ─────────────────────────────────────────────────────────────────────────────
// DATA ENRICHMENT PIPELINE
// Takes raw text and enriches it with metadata — no LLM needed.
// Proves the pipeline infrastructure works independently of the LLM layer.
// ─────────────────────────────────────────────────────────────────────────────

import type { Pipeline } from "../../types/index.js";
import { AnalyzerAgent } from "./agents/analyzer.js";
import { FormatterAgent } from "./agents/formatter.js";
import { OutputAgent } from "./agents/output.js";

export { AnalyzerAgent } from "./agents/analyzer.js";
export { FormatterAgent } from "./agents/formatter.js";
export { OutputAgent } from "./agents/output.js";

export const enrichPipeline: Pipeline = {
  name: "enrich",
  startTopic: "enrich.input",
  seedFn: (id: string, rawText: string) => ({
    id,
    rawText,
    createdAt: new Date().toISOString(),
  }),
  steps: [
    { agent: AnalyzerAgent, inputTopic: "enrich.input", outputTopic: "enrich.analyzed" },
    { agent: FormatterAgent, inputTopic: "enrich.analyzed", outputTopic: "enrich.formatted" },
    { agent: OutputAgent, inputTopic: "enrich.formatted", outputTopic: "enrich.done" },
  ],
};
