// ─────────────────────────────────────────────────────────────────────────────
// FORMATTER AGENT
// Structures the enriched data into a clean, consistent output format.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentResult } from "../../../types/index.js";

export const FormatterAgent: Agent = {
  name: "FormatterAgent",
  inputTopics: ["enrich.analyzed"],
  outputTopic: "enrich.formatted",

  async process(content: Record<string, unknown>): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const analysis = typed.analysis as Record<string, unknown> | undefined;
    const rawText = String(typed.rawText ?? "");

    const formatted = {
      rawText,
      meta: {
        id: String(typed.id || ""),
        processedAt: new Date().toISOString(),
        wordCount: analysis?.wordCount || 0,
        charCount: analysis?.charCount || 0,
        lineCount: analysis?.lineCount || 0,
        sentenceCount: analysis?.sentenceCount || 0,
        language: analysis?.language || "unknown",
        sentiment: analysis?.sentiment || "unknown",
      },
    };

    return { patch: { formatted } };
  },
};
