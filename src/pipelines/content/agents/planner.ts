// ─────────────────────────────────────────────────────────────────────────────
// PLANNER AGENT
// Turns a research brief into a content plan (title, hook, sections).
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";

interface ContentPlan {
  title: string;
  hook: string;
  sections: Array<{
    heading: string;
    goal: string;
    talkingPoints: string[];
  }>;
  callToAction: string;
  toneGuidelines: string;
}

export const PlannerAgent: Agent = {
  name: "PlannerAgent",
  inputTopics: ["research.done"],
  outputTopic: "plan.ready",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const { topic, research, audience = "general", format = "article", wordCount = 2000 } = typed;

    const systemPrompt = `You are a senior content strategist. Turn a research brief into a precise, actionable content plan. Return JSON only with this shape:
{
  "title": string,
  "hook": string,
  "sections": [{ "heading": string, "goal": string, "talkingPoints": string[] }],
  "callToAction": string,
  "toneGuidelines": string
}`;

    const researchTyped = research as Record<string, unknown> | undefined;
    const keyThemes = (Array.isArray(researchTyped?.keyThemes) ? researchTyped.keyThemes : []) as string[];
    const keyFacts = (Array.isArray(researchTyped?.keyFacts) ? researchTyped.keyFacts : []) as string[];
    const suggestedAngles = (Array.isArray(researchTyped?.suggestedAngles) ? researchTyped.suggestedAngles : []) as string[];

    const userPrompt = `Topic: "${topic}"
Audience: ${audience}
Format: ${format}
Target word count: ~${wordCount} words

Research brief:
- Key themes: ${keyThemes.join(", ")}
- Key facts: ${keyFacts.join(" | ")}
- Editorial angles available: ${suggestedAngles.join(", ")}

Produce the content plan JSON.`;

    let plan: ContentPlan;
    try {
      const llm = ctx.llm;
      if (!llm) throw new Error("LLM client not available");
      plan = (await llm.chatJSON(systemPrompt, userPrompt)) as ContentPlan;
    } catch (err) {
      console.warn(`[PlannerAgent] Planning failed: ${(err as Error).message}`);
      plan = {
        title: String(topic),
        hook: `Exploring the key aspects of ${topic}.`,
        sections: [{ heading: "Overview", goal: "Introduce the topic", talkingPoints: [String(topic)] }],
        callToAction: "Learn more and get started today.",
        toneGuidelines: "Informative, clear, and engaging.",
      };
    }

    return { patch: { plan } };
  },
};
