// ─────────────────────────────────────────────────────────────────────────────
// RETRIEVER AGENT
// Fetches search results via SerpAPI, filters & scores chunks.
// Falls back to LLM-synthesized context when SerpAPI returns nothing.
// ─────────────────────────────────────────────────────────────────────────────

import type { Agent, AgentContext, AgentResult } from "../../../types/index.js";
import { config } from "../../../config.js";
import { contextFilter, normaliseQuery } from "../helpers.js";

// ── SerpAPI ────────────────────────────────────────────────────────────────

interface SerpAPIResult {
  snippet?: string;
  title?: string;
  source?: string;
}

async function fetchSerpAPI(query: string): Promise<SerpAPIResult[]> {
  const params = new URLSearchParams({
    q: query,
    api_key: config.SERPAPI_KEY,
    num: "5",
    hl: "en",
    gl: "us",
  });

  let res: Response;
  try {
    res = await fetch(`https://serpapi.com/search.json?${params}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new Error(`Network error calling SerpAPI: ${(err as Error).message}`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "(no body)");
    throw new Error(`SerpAPI HTTP ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json() as Record<string, unknown>;
  if (data.error) throw new Error(`SerpAPI error: ${data.error}`);

  const results: SerpAPIResult[] = [];

  // 1. Knowledge Graph
  const kg = data.knowledge_graph as Record<string, unknown> | undefined;
  if (kg) {
    const text = [kg.description, kg.type, kg.title]
      .filter(Boolean)
      .join(" — ");
    if (String(text).length >= 40) {
      results.push({
        snippet: text,
        title: String(kg.title || "Knowledge Graph"),
        source: String(kg.website || "Knowledge Graph"),
      });
    }
  }

  // 2. Answer Box
  const answerBox = data.answer_box as Record<string, unknown> | undefined;
  if (answerBox?.answer) {
    results.push({
      snippet: String(answerBox.answer),
      title: String(answerBox.title || "Answer Box"),
      source: String(answerBox.link || "Google Answer Box"),
    });
  }
  if (answerBox?.snippet) {
    results.push({
      snippet: String(answerBox.snippet),
      title: String(answerBox.title || "Answer Box"),
      source: String(answerBox.link || "Google Answer Box"),
    });
  }

  // 3. Organic Results
  const organicResults = (data.organic_results as Record<string, unknown>[] | undefined) || [];
  for (const r of organicResults) {
    if (r.snippet) {
      results.push({
        snippet: String(r.snippet),
        title: String(r.title || ""),
        source: String(r.link || r.displayed_link || ""),
      });
    }
  }

  // 4. AI Overview
  const aiOverview = data.ai_overview as Record<string, unknown> | undefined;
  if (aiOverview?.overview || aiOverview?.answer) {
    const overviewText = String(aiOverview.overview || aiOverview.answer).trim();
    if (overviewText.length >= 40) {
      results.push({
        snippet: overviewText,
        title: "AI Overview",
        source: "Google AI Overview",
      });
    }
  }

  // 5. Related Searches
  const relatedSearches = data.related_searches as { query?: string }[] | undefined;
  if (results.length === 0 && relatedSearches && relatedSearches.length > 0) {
    const topics = relatedSearches
      .map((r) => String(r.query || "").trim())
      .filter(Boolean)
      .slice(0, 5);
    if (topics.length > 0) {
      results.push({
        snippet: `Related search topics for "${query}": ${topics.join("; ")}`,
        title: "Related Searches",
        source: "Google Related Searches",
      });
    }
  }

  return results;
}

// ── LLM Fallback ───────────────────────────────────────────────────────────

async function llmFallback(ctx: AgentContext, agentName: string, query: string): Promise<{ chunks: string[]; sources: string[] }> {
  const llm = ctx.llm;
  if (!llm) {
    return {
      chunks: [`(Synthesized context – no reliable sources found) The topic "${query}" could not be retrieved or synthesized.`],
      sources: ["(No sources available)"],
    };
  }

  const system = `You are a research assistant. Generate 3-5 concise, factual context paragraphs about the given topic.
Each paragraph should be a distinct, standalone fact or insight.
Mark EVERY paragraph with the prefix: "(Synthesized context – no reliable sources found)"
Return JSON only: { "chunks": string[], "sources": string[] }`;
  const user = `Topic: "${query}"\nGenerate grounded context paragraphs to help write an article. Be factual and specific.`;

  try {
    const result = await llm.chatJSON(system, user);
    const r = result as Record<string, unknown> | undefined;
    const rawChunks = (Array.isArray(r?.chunks) ? r.chunks : []) as unknown[];
    const chunks = rawChunks
      .map((c) => String(c).trim())
      .filter((c) => c.length >= 40);

    if (chunks.length === 0) throw new Error("LLM returned no valid chunks");

    const labelled = chunks.map((c) =>
      c.startsWith("(Synthesized") ? c : `(Synthesized context – no reliable sources found) ${c}`,
    );

    return {
      chunks: labelled,
      sources: ["(Synthesized — no external sources retrieved)"],
    };
  } catch (err) {
    console.warn(`[${agentName}] LLM fallback failed: ${(err as Error).message}`);
    return {
      chunks: [`(Synthesized context – no reliable sources found) The topic "${query}" could not be retrieved or synthesized at this time.`],
      sources: ["(No sources available)"],
    };
  }
}

// ── Cache Helpers ──────────────────────────────────────────────────────────

interface CacheEntry {
  context_chunks: string[];
  sources: string[];
}

async function checkCache(ctx: AgentContext, normalisedQuery: string): Promise<CacheEntry | null> {
  try {
    const data = await ctx.store.get(ctx.jobId);
    const cache = (data?._retriever_cache as Record<string, unknown> | undefined) ?? {};
    const entry = cache[normalisedQuery] as Record<string, unknown> | undefined;
    if (!entry) return null;
    console.log(`[RetrieverAgent] 💾  Cache entry age: ${Math.round((Date.now() - (entry.ts as number)) / 1000)}s`);
    return {
      context_chunks: (entry.context_chunks as string[]) || [],
      sources: (entry.sources as string[]) || [],
    };
  } catch {
    return null;
  }
}

async function writeCache(ctx: AgentContext, normalisedQuery: string, payload: CacheEntry): Promise<void> {
  try {
    const data = (await ctx.store.get(ctx.jobId)) || {};
    const cache = (data._retriever_cache as Record<string, unknown> | undefined) || {};
    cache[normalisedQuery] = { ...payload, ts: Date.now() };
    await ctx.store.update(ctx.jobId, { _retriever_cache: cache });
  } catch (err) {
    console.warn(`[RetrieverAgent] Cache write failed (non-fatal): ${(err as Error).message}`);
  }
}

// ── Agent ──────────────────────────────────────────────────────────────────

export const RetrieverAgent: Agent = {
  name: "RetrieverAgent",
  inputTopics: ["refined.request"],
  outputTopic: "context.ready",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    const typed = content as Record<string, unknown>;
    const { topic, rawTopic = topic, queryRewrite } = typed;
    const refinedQuery = ((queryRewrite as { refined_query?: string } | undefined)?.refined_query) || topic || rawTopic;
    const normalised = normaliseQuery(String(refinedQuery));
    const maxChunks = config.RETRIEVER_MAX_CHUNKS;

    console.log(`[${this.name}] 🔍  query: "${refinedQuery}"`);
    console.log(`[${this.name}]       normalised cache key: "${normalised}"`);

    // Cache check
    const cacheHit = await checkCache(ctx, normalised);
    if (cacheHit) {
      console.log(`[${this.name}] 💾  Cache HIT — skipping SerpAPI call`);
      return {
        patch: {
          context_chunks: cacheHit.context_chunks,
          sources: cacheHit.sources,
          retriever_cache_used: true,
          retriever_query: normalised,
        },
      };
    }

    // SerpAPI retrieval
    let rawResults: SerpAPIResult[] | null = null;
    let serpError: string | undefined;

    if (config.SERPAPI_KEY) {
      try {
        rawResults = await fetchSerpAPI(String(refinedQuery));
        console.log(`[${this.name}] 🌐  SerpAPI returned ${rawResults.length} raw result(s)`);
        if (rawResults.length === 0) {
          const shortQuery = String(refinedQuery)
            .split(/[,.\-–—]/)[0]
            .trim()
            .slice(0, 80);
          console.log(`[${this.name}] ⚠️  No results — retrying with shorter query: "${shortQuery}"`);
          rawResults = await fetchSerpAPI(shortQuery);
          console.log(`[${this.name}] 🌐  Fallback query returned ${rawResults.length} raw result(s)`);
        }
      } catch (err) {
        serpError = (err as Error).message;
        console.warn(`[${this.name}] ⚠️  SerpAPI error: ${serpError}`);
      }
    } else {
      serpError = "SERPAPI_KEY not configured";
      console.warn(`[${this.name}] ⚠️  ${serpError}`);
    }

    let contextChunks: string[];
    let sources: string[];

    if (rawResults && rawResults.length > 0) {
      const filtered = contextFilter(rawResults, String(refinedQuery), maxChunks);
      contextChunks = filtered.chunks;
      sources = filtered.sources;
      console.log(`[${this.name}] ✅  Kept ${contextChunks.length} chunk(s) after filtering`);
    } else {
      console.log(`[${this.name}] 🤖  Using LLM fallback (synthesised context)`);
      const fallback = await llmFallback(ctx, this.name, String(refinedQuery));
      contextChunks = fallback.chunks;
      sources = fallback.sources;
      console.log(`[${this.name}] ✅  Synthesised ${contextChunks.length} context chunk(s)`);
    }

    await writeCache(ctx, normalised, { context_chunks: contextChunks, sources });

    return {
      patch: {
        context_chunks: contextChunks,
        sources,
        retriever_cache_used: false,
        retriever_query: normalised,
      },
    };
  },
};
