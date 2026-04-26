// ─────────────────────────────────────────────────────────────────────────────
// CONTENT CREATION PIPELINE
// Declarative pipeline definition — wires agents to topics.
// ─────────────────────────────────────────────────────────────────────────────

import type { Pipeline } from "../../types/index.js";
import { QueryRewriterAgent } from "./agents/query-rewriter.js";
import { RetrieverAgent } from "./agents/retriever.js";
import { ResearchAgent } from "./agents/research.js";
import { PlannerAgent } from "./agents/planner.js";
import { WriterAgent } from "./agents/writer.js";
import { EditorAgent } from "./agents/editor.js";
import { SEOAgent } from "./agents/seo.js";
import { PublisherAgent } from "./agents/publisher.js";

// Re-export agents for external use
export { QueryRewriterAgent } from "./agents/query-rewriter.js";
export { RetrieverAgent } from "./agents/retriever.js";
export { ResearchAgent } from "./agents/research.js";
export { PlannerAgent } from "./agents/planner.js";
export { WriterAgent } from "./agents/writer.js";
export { EditorAgent } from "./agents/editor.js";
export { SEOAgent } from "./agents/seo.js";
export { PublisherAgent } from "./agents/publisher.js";
export * from "./helpers.js";

/**
 * Content creation pipeline definition.
 * Topic strings are defined inline — pipeline-specific, not global.
 */
export const contentPipeline: Pipeline = {
  name: "content",
  startTopic: "content.request",
  seedFn: (id: string, topic: string) => ({
    id,
    topic,
    rawTopic: topic,
    audience: "professionals",
    format: "article",
    wordCount: 2000,
    outputFormat: "markdown",
    createdAt: new Date().toISOString(),
  }),
  steps: [
    { agent: QueryRewriterAgent, inputTopic: "content.request", outputTopic: "refined.request" },
    { agent: RetrieverAgent, inputTopic: "refined.request", outputTopic: "context.ready" },
    { agent: ResearchAgent, inputTopic: "refined.request", outputTopic: "research.done" },
    { agent: PlannerAgent, inputTopic: "research.done", outputTopic: "plan.ready" },
    { agent: WriterAgent, inputTopic: "plan.ready", outputTopic: "draft.ready" },
    { agent: EditorAgent, inputTopic: "draft.ready", outputTopic: "edit.done" },
    { agent: SEOAgent, inputTopic: "edit.done", outputTopic: "seo.done" },
    { agent: PublisherAgent, inputTopic: "seo.done", outputTopic: "published" },
  ],
};
