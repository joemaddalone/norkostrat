// ─────────────────────────────────────────────────────────────────────────────
// OUTPUT AGENT
// Prints the enriched result to stdout and signals completion.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentResult } from "../../../types/index.js";

export const OutputAgent: Agent = {
  name: "OutputAgent",
  inputTopics: ["enrich.formatted"],
  outputTopic: "enrich.done",

  async process(content: Record<string, unknown>): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const formatted = typed.formatted as Record<string, unknown> | undefined;

    console.log(`\n${"─".repeat(60)}`);
    console.log("  ENRICHED OUTPUT");
    console.log("─".repeat(60));
    console.log(JSON.stringify(formatted, null, 2));
    console.log(`${"─".repeat(60)}\n`);

    return {
      patch: {
        completedAt: new Date().toISOString(),
        format: "json",
      },
    };
  },
};
