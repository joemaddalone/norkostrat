// ─────────────────────────────────────────────────────────────────────────────
// CONTENT PIPELINE HELPERS
// Pure functions used by multiple content agents.
// ─────────────────────────────────────────────────────────────────────────────

// ── Query Rewriter Helpers ──────────────────────────────────────────────────

export function normalizeRewrite(
  rewrite: unknown,
  rawTopic: string,
): {
  refined_query: string;
  intent: string;
  context_added: string;
  assumptions: string[];
} {
  if (!rewrite || typeof rewrite !== "object" || Array.isArray(rewrite)) {
    return buildFallbackRewrite(rawTopic);
  }
  const r = rewrite as Record<string, unknown>;
  const refinedQuery = String(r.refined_query ?? "").trim();
  const intent = String(r.intent ?? "").trim();
  const contextAdded = String(r.context_added ?? "").trim();
  const assumptions = Array.isArray(r.assumptions)
    ? (r.assumptions as unknown[])
        .map((v) => String(v ?? "").trim())
        .filter(Boolean)
        .slice(0, 5)
    : [];
  if (!refinedQuery || !intent || !contextAdded) {
    return buildFallbackRewrite(rawTopic);
  }
  return { refined_query: refinedQuery, intent, context_added: contextAdded, assumptions };
}

export function buildFallbackRewrite(rawTopic: string): {
  refined_query: string;
  intent: string;
  context_added: string;
  assumptions: string[];
} {
  return {
    refined_query: `Explain and analyze "${rawTopic}" clearly, including its main meaning, important context, key developments, challenges, and practical implications.`,
    intent: "informational analysis",
    context_added:
      "expanded the raw input into a clearer research brief without adding specific facts",
    assumptions: [],
  };
}

// ── Serialization ───────────────────────────────────────────────────────────

export function serializeDraft(draft: unknown): string {
  if (!draft) return "(no draft)";
  const d = draft as Record<string, unknown>;
  const lines: string[] = [
    `# ${String(d.title || "Untitled")}`,
    "",
    String(d.hook || ""),
    "",
  ];
  const sections = d.sections as { heading?: string; content?: string }[] | undefined;
  for (const s of sections || []) {
    lines.push(`## ${s.heading || ""}`, s.content || "", "");
  }
  lines.push(String(d.callToAction || ""));
  return lines.join("\n");
}

// ── Word Count ──────────────────────────────────────────────────────────────

export function estimateWordCount(hook: string, sections: string[]): number {
  const all = [hook, ...sections].join(" ");
  return all.split(/\s+/).length;
}

// ── Assumption Formatting ───────────────────────────────────────────────────

export function formatAssumptions(a: unknown): string {
  if (Array.isArray(a) && a.length > 0) {
    return (a as string[]).join(" | ");
  }
  return "none";
}

// ── Context Filtering (SerpAPI result processing) ───────────────────────────

const NOISE_PATTERNS: RegExp[] = [
  /\b(buy now|click here|subscribe|sign up|newsletter|cookie|privacy policy|terms of service)\b/i,
  /\b(best price|discount|limited offer|sale|promo code)\b/i,
  /^\s*[\d]+\s*(results?|items?|products?)\s+found/i,
  /\.\.\.\s*$/,
];
const MIN_CHUNK_LEN = 40;

export interface FilteredResult {
  chunks: string[];
  sources: string[];
}

export function contextFilter(
  rawResults: { snippet?: string; title?: string; source?: string }[],
  query: string,
  maxChunks = 5,
): FilteredResult {
  const queryTokens = tokenise(query);
  const scored = rawResults
    .map((r) => {
      const text = cleanSnippet(r.snippet ?? "");
      if (text.length < MIN_CHUNK_LEN || isNoise(text)) return null;
      const score = relevanceScore(text, queryTokens);
      return { text, source: cleanSource(r.source ?? r.title ?? ""), score };
    })
    .filter(Boolean) as { text: string; source: string; score: number }[];

  scored.sort((a, b) => b.score - a.score);

  const kept: { text: string; source: string }[] = [];
  const keptTokenSets: Set<string>[] = [];

  for (const candidate of scored) {
    const tokens = new Set(tokenise(candidate.text));
    const tooSimilar = keptTokenSets.some(
      (existing) => jaccard(tokens, existing) > 0.6,
    );
    if (!tooSimilar) {
      kept.push(candidate);
      keptTokenSets.push(tokens);
    }
    if (kept.length >= maxChunks) break;
  }

  return {
    chunks: kept.map((k) => k.text),
    sources: [...new Set(kept.map((k) => k.source))].filter(Boolean),
  };
}

function cleanSnippet(t: string): string {
  return t
    .replace(/\s+/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function cleanSource(s: string): string {
  try {
    return new URL(s).hostname.replace(/^www\./, "");
  } catch {
    return s.slice(0, 80);
  }
}

function isNoise(t: string): boolean {
  return NOISE_PATTERNS.some((re) => re.test(t));
}

function tokenise(t: string): string[] {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((x) => x.length > 2);
}

function relevanceScore(text: string, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  const textTokens = new Set(tokenise(text));
  let hits = 0;
  for (const qt of queryTokens) {
    if (textTokens.has(qt)) hits++;
  }
  return hits / queryTokens.length;
}

function jaccard(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  return intersection / (setA.size + setB.size - intersection);
}

export function normaliseQuery(q: string): string {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .sort()
    .join(" ")
    .trim();
}

// ── Simulated Sources (fallback for ResearchAgent) ──────────────────────────

export interface SimulatedSource {
  title: string;
  excerpt: string;
  url: string;
}

export function simulateRetrieval(topic: string): SimulatedSource[] {
  return [
    {
      title: `Latest developments in ${topic}`,
      excerpt: `Recent studies show significant progress in ${topic} with adoption rates growing 40% year-over-year...`,
      url: `https://example.com/article-1`,
    },
    {
      title: `The challenges facing ${topic}`,
      excerpt: `Despite rapid growth, ${topic} faces hurdles around regulation, scalability, and public trust...`,
      url: `https://example.com/article-2`,
    },
    {
      title: `Expert opinions on ${topic}`,
      excerpt: `Industry leaders diverge on the long-term trajectory of ${topic}, with optimists citing...`,
      url: `https://example.com/article-3`,
    },
  ];
}

// ── Rendering ───────────────────────────────────────────────────────────────

export function renderMarkdown(
  draft: { title?: string; hook?: string; sections?: { heading?: string; content?: string }[]; callToAction?: string },
  seo: { metaTitle?: string; metaDescription?: string; slug?: string; primaryKeyword?: string; secondaryKeywords?: string[] },
): string {
  const lines = [
    "---",
    `title: "${seo.metaTitle || ""}"`,
    `description: "${seo.metaDescription || ""}"`,
    `slug: ${seo.slug || ""}`,
    `keywords: [${[seo.primaryKeyword, ...(seo.secondaryKeywords || [])].map((k) => `"${k}"`).join(", ")}]`,
    "---",
    "",
    `# ${draft.title || ""}`,
    "",
    draft.hook || "",
    "",
  ];
  for (const s of draft.sections || []) {
    lines.push(`## ${s.heading || ""}`, "", s.content || "", "");
  }
  lines.push("---", "", draft.callToAction || "");
  return lines.join("\n");
}

export function renderHTML(
  draft: { title?: string; hook?: string; sections?: { heading?: string; content?: string }[]; callToAction?: string },
  seo: { metaTitle?: string; metaDescription?: string; primaryKeyword?: string; secondaryKeywords?: string[] },
): string {
  const sectionsHTML = (draft.sections || [])
    .map(
      (s) =>
        `  <section>\n    <h2>${s.heading || ""}</h2>\n    <p>${(s.content || "").replace(/\n/g, "</p><p>")}</p>\n  </section>`,
    )
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>${seo.metaTitle || ""}</title>
  <meta name="description" content="${seo.metaDescription || ""}"/>
  <meta name="keywords" content="${[seo.primaryKeyword, ...(seo.secondaryKeywords || [])].join(", ")}"/>
</head>
<body>
  <article>
    <h1>${draft.title || ""}</h1>
    <p class="hook">${draft.hook || ""}</p>
${sectionsHTML}
    <footer><p>${draft.callToAction || ""}</p></footer>
  </article>
</body>
</html>`;
}
