// ─────────────────────────────────────────────────────────────────────────────
// QUERY REWRITER AGENT
// Rewrites messy user queries into concise, search-friendly queries.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import {
  buildFallbackRewrite,
  normalizeRewrite,
} from "../helpers.js";

interface QueryRewrite {
  refined_query: string;
  intent: string;
  context_added: string;
  assumptions: string[];
}

export const QueryRewriterAgent: Agent = {
  name: "QueryRewriterAgent",
  inputTopics: ["content.request"],
  outputTopic: "refined.request",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const rawTopic = String(content.rawTopic ?? content.topic ?? "").trim();
    if (!rawTopic) {
      console.warn(`[QueryRewriterAgent] Empty topic received, using safe fallback rewrite`);
      const fallback = buildFallbackRewrite("the requested topic") as QueryRewrite;
      return {
        patch: {
          rawTopic: content.rawTopic ?? content.topic ?? "",
          topic: fallback.refined_query,
          queryRewrite: fallback,
        },
      };
    }

    const systemPrompt = `You improve messy user queries before research begins.
Return JSON only with this exact shape:
{
  "refined_query": string,
  "intent": string,
  "context_added": string,
  "assumptions": string[]
}

Rules:
- Rewrite the user's query into a CONCISE search-friendly query (MAX 100 characters).
- The refined_query must be a short search phrase suitable for Google/SerpAPI — NOT an essay prompt.
- Keep it under 100 characters. Use keywords, not full sentences.
- Identify likely meaning without inventing facts.
- Add only safe, generic context that helps research framing.
- Keep assumptions minimal and explicit.
- If the input is already clear, lightly polish it instead of over-expanding.`;

    const userPrompt = `Raw user input: "${rawTopic}"
Audience: ${content.audience || "general"}
Desired format: ${content.format || "article"}
Target word count: ${content.wordCount || 1500}

Return the rewritten query object.`;

    let rewrite: QueryRewrite;
    try {
      const llm = ctx.llm;
      if (!llm) throw new Error("LLM client not available");
      rewrite = (await llm.chatJSON(systemPrompt, userPrompt)) as QueryRewrite;
      rewrite = normalizeRewrite(rewrite, rawTopic) as QueryRewrite;
    } catch (err) {
      console.warn(
        `[QueryRewriterAgent] Rewrite generation failed, using fallback: ${(err as Error).message}`,
      );
      rewrite = buildFallbackRewrite(rawTopic) as QueryRewrite;
    }

    console.log(`[QueryRewriterAgent] Raw query: "${rawTopic}"`);
    console.log(`[QueryRewriterAgent] Refined query: "${rewrite.refined_query}"`);
    return {
      patch: { rawTopic, topic: rewrite.refined_query, queryRewrite: rewrite },
    };
  },
};
