// ─────────────────────────────────────────────────────────────────────────────
// RESEARCH AGENT
// Synthesizes retrieved context into a structured research brief.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { formatAssumptions, simulateRetrieval } from "../helpers.js";

interface ResearchBrief {
  keyThemes: string[];
  keyFacts: string[];
  controversies: string[];
  suggestedAngles: string[];
  sources: Array<{ title: string; summary: string }>;
}

export const ResearchAgent: Agent = {
  name: "ResearchAgent",
  inputTopics: ["refined.request"],
  outputTopic: "research.done",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const { topic, rawTopic = topic, audience = "general", depth = "standard", queryRewrite } = typed;
    const mockSources = simulateRetrieval(String(topic));

    const systemPrompt = `You are a research analyst. Synthesize the provided sources into a structured research brief. Return JSON only with this shape:
{
  "keyThemes": string[],
  "keyFacts": string[],
  "controversies": string[],
  "suggestedAngles": string[],
  "sources": { "title": string, "summary": string }[]
}`;

    const userPrompt = `Topic: "${topic}"
Original user input: "${rawTopic}"
Target audience: ${audience}
Research depth: ${depth}
Detected intent: ${(queryRewrite as { intent?: string } | undefined)?.intent || "unknown"}
Context added: ${(queryRewrite as { context_added?: string } | undefined)?.context_added || "none"}
Assumptions: ${formatAssumptions((queryRewrite as { assumptions?: unknown[] } | undefined)?.assumptions)}

Sources retrieved:
${mockSources.map((s, i) => `[${i + 1}] ${s.title}\n${s.excerpt}`).join("\n\n")}

Produce the research brief JSON.`;

    let brief: ResearchBrief;
    try {
      const llm = ctx.llm;
      if (!llm) throw new Error("LLM client not available");
      brief = (await llm.chatJSON(systemPrompt, userPrompt)) as ResearchBrief;
    } catch (err) {
      console.warn(`[ResearchAgent] Research generation failed: ${(err as Error).message}`);
      brief = { keyThemes: [], keyFacts: [], controversies: [], suggestedAngles: [], sources: [] };
    }

    return {
      patch: { research: brief, sources: mockSources },
    };
  },
};
