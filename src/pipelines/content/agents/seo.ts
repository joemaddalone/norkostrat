// ─────────────────────────────────────────────────────────────────────────────
// SEO AGENT
// Generates SEO package (keywords, meta title/description, slug).
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { config } from "../../../config.js";
import { serializeDraft } from "../helpers.js";

interface SEOPackage {
  primaryKeyword: string;
  secondaryKeywords: string[];
  metaTitle: string;
  metaDescription: string;
  slug: string;
  altTextSuggestions: string[];
  internalLinkPlaceholders: string[];
}

export const SEOAgent: Agent = {
  name: "SEOAgent",
  inputTopics: ["edit.done"],
  outputTopic: "seo.done",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const draft = typed.draft as Record<string, unknown> | undefined;
    const topic = String(typed.topic || "");
    const research = typed.research as Record<string, unknown> | undefined;

    const system = `You are an SEO specialist. Analyze the article and produce an SEO package. Return JSON only:
{
  "primaryKeyword": string,
  "secondaryKeywords": string[],
  "metaTitle": string,
  "metaDescription": string,
  "slug": string,
  "altTextSuggestions": string[],
  "internalLinkPlaceholders": string[]
}`;

    const articleText = draft ? serializeDraft(draft) : "(no draft)";
    const keyThemes = (Array.isArray(research?.keyThemes) ? research.keyThemes : []) as string[];

    const user = `Topic: "${topic}"
Known themes: ${keyThemes.join(", ") || "N/A"}

Article:
${articleText}
Produce the SEO package JSON.`;

    let seoPkg: SEOPackage;
    try {
      const llm = ctx.llm;
      if (!llm) throw new Error("LLM client not available");
      seoPkg = (await llm.chatJSON(system, user, {
        maxTokens: 1500,
        timeoutMs: config.LLM_TIMEOUT_LONG_MS,
      })) as SEOPackage;
    } catch (err) {
      console.warn(`[SEOAgent] SEO generation failed: ${(err as Error).message}`);
      seoPkg = {
        primaryKeyword: topic,
        secondaryKeywords: [],
        metaTitle: String(draft?.title || "Untitled"),
        metaDescription: "",
        slug: String(draft?.title || "article").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, ""),
        altTextSuggestions: [],
        internalLinkPlaceholders: [],
      };
    }

    return { patch: { seo: seoPkg, draft } };
  },
};
