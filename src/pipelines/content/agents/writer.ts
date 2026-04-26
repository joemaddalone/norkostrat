// ─────────────────────────────────────────────────────────────────────────────
// WRITER AGENT
// Generates article draft from plan + context. Handles revision loops.
// Listens on both "plan.ready" and "edit.revision".
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { config } from "../../../config.js";
import { estimateWordCount } from "../helpers.js";

// ── Concurrency Limiter ────────────────────────────────────────────────────

async function limitConcurrent<T>(promises: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: Promise<T>[] = [];
  const executing = new Set<Promise<T>>();

  for (const taskFn of promises) {
    const p = taskFn()
      .then((r) => {
        executing.delete(p);
        return r;
      })
      .catch((err) => {
        executing.delete(p);
        throw err;
      });
    executing.add(p);
    results.push(p);

    if (executing.size >= limit) {
      try {
        await Promise.race(executing);
      } catch {
        /* one task failed — remaining tasks still run */
      }
    }
  }

  return Promise.all(results);
}

// ── Draft Helpers ──────────────────────────────────────────────────────────

interface PlanSection {
  heading?: string;
  goal?: string;
  talkingPoints?: string[];
}

interface Plan {
  title?: string;
  hook?: string;
  sections?: PlanSection[];
  callToAction?: string;
  toneGuidelines?: string;
}

async function draftHook(
  llm: { chat: (sys: string, user: string, opts?: { maxTokens?: number }) => Promise<string> },
  plan: Plan,
  topic: string,
  audience: string,
  contextChunks: string[] | null,
): Promise<string> {
  const hasContext = contextChunks && contextChunks.length > 0;
  const system = hasContext
    ? `You are an expert writer. Write ONLY the opening hook — no heading, no preamble. Expand the hook outline to 3-4 punchy sentences. Voice: ${plan.toneGuidelines || "Informative and clear"}

GROUNDING RULES (MANDATORY):
- Base your hook ONLY on the provided context below.
- Do NOT invent statistics, studies, or expert names not found in the context.
- If the context is thin, write a compelling but non-specific hook.
- Do NOT add unsupported claims.`
    : `You are an expert writer. Write ONLY the opening hook — no heading, no preamble. Use the provided hook outline and expand it to 3-4 punchy sentences. Voice: ${plan.toneGuidelines || "Informative and clear"}`;

  const contextBlock = hasContext
    ? `\n\nContext to draw from:\n${contextChunks.map((c, i) => `[${i + 1}] ${c}`).join("\n\n")}`
    : "";
  const user = `Topic: "${topic}" | Audience: ${audience}\nHook outline: ${plan.hook || ""}${contextBlock}`;
  return llm.chat(system, user, { maxTokens: 1200 });
}

async function draftSection(
  llm: { chat: (sys: string, user: string, opts?: { maxTokens?: number }) => Promise<string> },
  section: PlanSection,
  plan: Plan,
  topic: string,
  audience: string,
  contextChunks: string[] | null,
  keyFacts: string[],
): Promise<string> {
  const hasContext = contextChunks && contextChunks.length > 0;
  let system: string;
  let user: string;

  if (hasContext) {
    system = `You are an expert writer. Write the body of ONE content section. Do NOT include the section heading — just the prose. Aim for 300-500 words. Voice: ${plan.toneGuidelines || "Informative and clear"}

GROUNDING RULES (MANDATORY):
1. Use ONLY information in "Retrieved Context" below.
2. Do NOT invent statistics, percentages, or numerical claims not in the context.
3. Do NOT fabricate expert names, quotes, or attribution.
4. Do NOT add claims that seem plausible but lack context support.
5. If context lacks info, acknowledge uncertainty explicitly.
6. Prefer specific, factual statements extracted directly from the context.`;
    user = `Topic: "${topic}" | Audience: ${audience}
Section heading: "${section.heading || ""}"
Goal: ${section.goal || ""}
Talking points:
${(section.talkingPoints || []).map((p) => `• ${p}`).join("\n")}

Retrieved Context (use ONLY this):
${contextChunks?.map((c, i) => `[${i + 1}] ${c}`).join("\n\n")}`;
  } else {
    system = `You are an expert writer. Write the body of ONE content section. Do NOT include the section heading — just the prose. Aim for 300-500 words. Voice: ${plan.toneGuidelines || "Informative and clear"}

IMPORTANT: No external sources were retrieved. Write based on research facts provided, but avoid inventing specific statistics or quotes.`;
    user = `Topic: "${topic}" | Audience: ${audience}
Section heading: "${section.heading || ""}"
Goal: ${section.goal || ""}
Talking points:
${(section.talkingPoints || []).map((p) => `• ${p}`).join("\n")}

Research facts (fallback):
${keyFacts.slice(0, 5).map((f) => `• ${f}`).join("\n")}`;
  }

  return llm.chat(system, user, { maxTokens: 1500 });
}

// ── Agent ──────────────────────────────────────────────────────────────────

export const WriterAgent: Agent = {
  name: "WriterAgent",
  inputTopics: ["plan.ready", "edit.revision"],
  outputTopic: "draft.ready",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const { topic, research, audience = "general", editNotes } = typed;
    const isRevision = ctx.incomingTopic === "edit.revision";

    const contextChunks =
      Array.isArray(typed.context_chunks) && typed.context_chunks.length > 0
        ? typed.context_chunks as string[]
        : null;
    const contextSources = Array.isArray(typed.sources) ? typed.sources as string[] : [];

    if (contextChunks) {
      console.log(`[WriterAgent] 📎  Using ${contextChunks.length} context chunk(s) for grounded generation`);
    } else {
      console.log(`[WriterAgent] ⚠️  No context_chunks available — falling back to research.keyFacts`);
    }

    // Extract plan (handle nested plan.plan case)
    let plan = typed.plan as Plan | undefined;
    if (plan && !plan.sections && (plan as Record<string, unknown>).plan) {
      plan = (plan as Record<string, unknown>).plan as Plan;
    }
    if (!plan || !Array.isArray(plan.sections) || plan.sections.length === 0) {
      console.warn(`[WriterAgent] plan.sections missing — synthesizing fallback sections`);
      plan = {
        title: plan?.title || String(topic),
        hook: plan?.hook || `Exploring the key aspects of ${topic}.`,
        toneGuidelines: plan?.toneGuidelines || "Informative, clear, and engaging.",
        callToAction: plan?.callToAction || "Learn more and get started today.",
        sections: [
          { heading: "Overview", goal: "Introduce the topic", talkingPoints: [String(topic)] },
          { heading: "Key Developments", goal: "Cover recent developments", talkingPoints: [String(topic)] },
          { heading: "Challenges", goal: "Discuss challenges", talkingPoints: [String(topic)] },
          { heading: "Future Outlook", goal: "Describe future implications", talkingPoints: [String(topic)] },
        ],
      };
    }

    if (isRevision && Array.isArray(editNotes) && editNotes.length > 0) {
      return reviseFromFeedback(ctx, content, plan);
    }

    const llm = ctx.llm;
    if (!llm) throw new Error("LLM client not available");

    const researchTyped = research as Record<string, unknown> | undefined;
    const keyFacts = (Array.isArray(researchTyped?.keyFacts) ? researchTyped.keyFacts : []) as string[];

    // Build concurrent tasks: hook + all sections
    const tasks: (() => Promise<string>)[] = [
      () => draftHook(llm, plan, String(topic), String(audience), contextChunks),
      ...((plan.sections || []).map(
        (section) => () =>
          draftSection(llm, section, plan, String(topic), String(audience), contextChunks, keyFacts),
      )),
    ];

    const results = await limitConcurrent(tasks, config.MAX_CONCURRENT_DRAFTS);
    const hook = results[0];
    const sectionDrafts = results.slice(1);

    return {
      patch: {
        draft: {
          title: plan.title || String(topic),
          hook,
          sections: (plan.sections || []).map((section, i) => ({
            heading: section.heading,
            content: sectionDrafts[i] || "",
          })),
          callToAction: plan.callToAction || "Learn more and get started today.",
          wordCount: estimateWordCount(hook, sectionDrafts),
          contextSources,
        },
        revisionCount: 0,
      },
    };
  },
};

// ── Revision Logic ─────────────────────────────────────────────────────────

async function reviseFromFeedback(
  ctx: AgentContext,
  content: Record<string, unknown>,
  plan: Plan,
): Promise<AgentResult> {
  const typed = content as Record<string, unknown>;
  const draft = typed.draft as Record<string, unknown> | undefined;
  const editNotes = typed.editNotes as { section?: string; issue?: string; severity?: string }[] | undefined;
  const revisionCount = ((typed.revisionCount as number) || 0) + 1;

  if (!draft || !Array.isArray(draft.sections) || !editNotes) {
    return { patch: { draft, revisionCount } };
  }

  const llm = ctx.llm;
  if (!llm) throw new Error("LLM client not available");

  const flaggedHeadings = new Set(editNotes.map((n) => n.section));
  const sections = draft.sections as { heading?: string; content?: string }[];

  const revisedSections = await Promise.all(
    sections.map(async (section) => {
      if (!flaggedHeadings.has(section.heading)) return section;

      const relevantNotes = editNotes
        .filter((n) => n.section === section.heading)
        .map((n) => `[${n.severity}] ${n.issue}`)
        .join("\n");

      const truncatedContent =
        (section.content || "").length > 3000
          ? (section.content || "").slice(0, 3000) + "\n...[truncated]"
          : section.content || "";

      const system = `You are an expert writer revising a section based on editor feedback. Rewrite the section to address ALL noted issues. Keep the same heading. Return ONLY the revised prose — no heading, no preamble. Voice: ${plan.toneGuidelines || "Informative and clear"}`;
      const user = `Topic: "${String(plan.title || "")}" | Audience: ${typed.audience || "general"}
Section: "${section.heading || ""}"
Current content (truncated):
${truncatedContent}
Editor feedback:
${relevantNotes}
Revise the section.`;

      const revised = await llm.chat(system, user, { maxTokens: 1500 });
      return { heading: section.heading, content: revised };
    }),
  );

  const hook = String(draft.hook || "");
  const revisedContents = revisedSections.map((s) => String(s.content || ""));

  return {
    patch: {
      draft: {
        ...draft,
        sections: revisedSections,
        wordCount: estimateWordCount(hook, revisedContents),
      },
      revisionCount,
    },
  };
}
