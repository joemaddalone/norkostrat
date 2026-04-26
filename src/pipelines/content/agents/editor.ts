// ─────────────────────────────────────────────────────────────────────────────
// EDITOR AGENT
// Coherence check; sends back revisions or passes through.
// Can return { patch, publishTo: 'edit.revision' } to loop back to Writer.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { config } from "../../../config.js";
import { serializeDraft } from "../helpers.js";

interface EditNote {
  section?: string;
  issue?: string;
  severity?: "minor" | "major";
}

export const EditorAgent: Agent = {
  name: "EditorAgent",
  inputTopics: ["draft.ready"],
  outputTopic: "edit.done",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const draft = typed.draft as Record<string, unknown> | undefined;
    const plan = typed.plan as Record<string, unknown> | undefined;
    const revisionCount = (typed.revisionCount as number) || 0;

    if (!draft || !Array.isArray((draft.sections as unknown[]) || [])) {
      console.warn(`[${this.name}] draft.sections missing — passing through without edit`);
      return {
        patch: {
          draft: draft || { title: String(typed.topic || "Article"), hook: "", sections: [], callToAction: "" },
          editNotes: [],
        },
      };
    }

    const planTyped = plan || { sections: [], toneGuidelines: "Informative and clear." };

    const issues = await coherenceCheck(ctx, this.name, draft, planTyped);

    if (!Array.isArray(issues) || issues.length === 0) {
      return { patch: { draft, editNotes: [] } };
    }

    const hasMajorIssues = issues.some((i) => i.severity === "major");
    const canRevise = revisionCount < config.MAX_REVISIONS;

    if (hasMajorIssues && canRevise) {
      console.log(`[${this.name}] 🔄  Major issues found (revision ${revisionCount + 1}/${config.MAX_REVISIONS}) — requesting rewrite`);
      return { patch: { editNotes: issues }, publishTo: "edit.revision" };
    }

    if (hasMajorIssues && !canRevise) {
      console.log(`[${this.name}] ⚠  Major issues remain but max revisions (${config.MAX_REVISIONS}) reached — proceeding anyway`);
    }

    const revised = await reviseDraft(ctx, this.name, draft, planTyped, issues);
    return { patch: { draft: revised, editNotes: issues } };
  },
};

// ── Coherence Check ────────────────────────────────────────────────────────

async function coherenceCheck(
  ctx: AgentContext,
  agentName: string,
  draft: Record<string, unknown>,
  plan: Record<string, unknown>,
): Promise<EditNote[]> {
  const llm = ctx.llm;
  if (!llm) return [];

  const system = `You are a rigorous editor. Read the draft and the original content plan. Return JSON only — an array of edit notes: { "section": string, "issue": string, "severity": "minor"|"major" }. If no issues, return []. Be brief and precise.`;
  const draftText = serializeDraft(draft);
  const planSections = (plan.sections as { heading?: string; goal?: string }[] | undefined) || [];
  const user = `Content plan goals:\n${planSections.map((s) => `• ${s.heading || ""}: ${s.goal || ""}`).join("\n")}\n\nDraft:\n${draftText}\nIdentify issues with coherence, coverage, or tone. Limit to 5 issues max.`;

  try {
    const result = await llm.chatJSON(system, user, { maxTokens: 1000 });
    const r = result as Record<string, unknown> | unknown[] | undefined;
    if (Array.isArray(r)) return r as EditNote[];
    if (r && typeof r === "object") {
      const arrProp = Object.values(r as Record<string, unknown>).find((v) => Array.isArray(v));
      if (arrProp) return arrProp as EditNote[];
    }
    console.warn(`[${agentName}] _coherenceCheck: LLM returned non-array JSON — treating as no issues`);
    return [];
  } catch {
    return [];
  }
}

// ── Revise Draft ───────────────────────────────────────────────────────────

async function reviseDraft(
  ctx: AgentContext,
  agentName: string,
  draft: Record<string, unknown>,
  plan: Record<string, unknown>,
  issues: EditNote[],
): Promise<Record<string, unknown>> {
  const llm = ctx.llm;
  if (!llm) return draft;

  const system = `You are a senior editor. Revise the article to fix all noted issues and improve flow, transitions, and voice consistency. Return JSON with the same shape as the input draft: { "title": string, "hook": string, "sections": [{ "heading": string, "content": string }], "callToAction": string, "wordCount": number }`;

  const draftSummary = serializeDraft(draft);
  const toneGuidelines = String(plan.toneGuidelines || "Informative and clear.");
  const issuesText = issues.length
    ? issues.map((i) => `[${i.severity}] ${i.section}: ${i.issue}`).join("\n")
    : "No major issues — tighten flow and add transitions only.";

  const user = `Original draft (serialized):\n${draftSummary}\n\nIssues to fix:\n${issuesText}\n\nTone guidelines: ${toneGuidelines}\n\nReturn the revised draft JSON. Keep sections concise (300-500 words each).`;

  try {
    const result = await llm.chatJSON(system, user, { maxTokens: 4000 });
    return (result as Record<string, unknown>) || draft;
  } catch {
    console.warn(`[${agentName}] Draft revision failed — returning original`);
    return draft;
  }
}
