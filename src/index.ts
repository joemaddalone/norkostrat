// ─────────────────────────────────────────────────────────────────────────────
// ENTRY POINT — CLI
// Usage:
//   node dist/index.js <topic>                  → content pipeline (default)
//   node dist/index.js --pipeline enrich <text> → enrichment pipeline
// ─────────────────────────────────────────────────────────────────────────────

import { createBus } from "./bus/index.js";
import { createStore } from "./store/index.js";
import { createLLMClient } from "./llm/index.js";
import { PipelineRunner } from "./pipeline/PipelineRunner.js";
import { contentPipeline } from "./pipelines/content/index.js";
import { enrichPipeline } from "./pipelines/enrich/index.js";
import { config } from "./config.js";

console.log("=".repeat(60));
console.log("  Multi-Agent Pipeline System");
console.log(`  LLM : ${config.LLM_MODEL} @ ${config.LLM_BASE_URL}`);
console.log("  Bus : In-Memory (single-process mode)");
console.log("=".repeat(60) + "\n");

// Parse CLI args
const args = process.argv.slice(2);
const pipelineFlagIdx = args.indexOf("--pipeline");
const pipelineName = pipelineFlagIdx !== -1 ? args[pipelineFlagIdx + 1] : "content";
const topicArgs = pipelineFlagIdx !== -1 ? args.slice(pipelineFlagIdx + 2) : args;
const topic = topicArgs.join(" ") || "Hello world — this is a test message.";

// Create shared infrastructure
const bus = createBus();
const store = createStore();
const llm = createLLMClient();

// Select pipeline
const pipelines: Record<string, { pipeline: typeof contentPipeline; label: string }> = {
  content: { pipeline: contentPipeline, label: "Content Creation" },
  enrich: { pipeline: enrichPipeline, label: "Data Enrichment" },
};

const selected = pipelines[pipelineName];
if (!selected) {
  console.error(`Unknown pipeline: "${pipelineName}"`);
  console.error(`Available: ${Object.keys(pipelines).join(", ")}`);
  process.exit(1);
}

console.log(`Pipeline: ${selected.label} ("${pipelineName}")`);
console.log(`Input   : "${topic}"`);
console.log("");

// Create pipeline runner
const runner = new PipelineRunner(selected.pipeline, bus, store, llm);

// Start pipeline
await runner.start();
console.log("✅  Agents ready — submitting job\n");

// Submit job
await runner.submitJob(topic);
