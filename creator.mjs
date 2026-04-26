/**
 * creator.mjs — Single-file, no-Redis version of the Multi-Agent Content System
 *
 * All components are inlined into this one file:
 *   - config        (centralised settings)
 *   - schema        (message envelope, JSON helpers)
 *   - memoryBus     (EventEmitter-based pub/sub)
 *   - memoryStore   (Map-based key/value store)
 *   - BaseAgent     (lifecycle, retry, llama-server chat)
 *   - 8 agents      (QueryRewriter → Retriever → Research → Planner →
 *                     Writer → Editor → SEO → Publisher)
 *   - main entry    (start agents + submit job)
 *
 * Usage:
 *   node creator.mjs <topic>
 *
 * No Redis. No Docker. No external message broker.
 * Just llama-server running locally (OpenAI-compatible API).
 */

// ─────────────────────────────────────────────────────────────────────────────
// 0. LOAD .env FIRST — must happen before config reads process.env
// ─────────────────────────────────────────────────────────────────────────────

import { config as envConfig } from "dotenv";
try {
	envConfig();
} catch {}

// ─────────────────────────────────────────────────────────────────────────────
// 1. CONFIG
// ─────────────────────────────────────────────────────────────────────────────

const config = Object.freeze({
	LLM_BASE_URL: process.env.LLM_BASE_URL || "http://localhost:8001",
	LLM_MODEL: process.env.LLM_MODEL || "Qwen3.5-35B",
	MAX_RETRIES: parseInt(process.env.MAX_RETRIES, 10) || 2,
	RETRY_BASE_MS: parseInt(process.env.RETRY_BASE_MS, 10) || 800,
	MAX_REVISIONS: parseInt(process.env.MAX_REVISIONS, 10) || 2,
	OUTPUT_DIR: process.env.OUTPUT_DIR || "./output",
	SERPAPI_KEY: process.env.SERPAPI_KEY || "",
	RETRIEVER_MAX_CHUNKS: parseInt(process.env.RETRIEVER_MAX_CHUNKS, 10) || 5,
	// Per-call LLM timeout (ms) — 3 min for short calls, 5 min for long calls
	LLM_TIMEOUT_SHORT_MS: 3 * 60 * 1000,
	LLM_TIMEOUT_LONG_MS: 5 * 60 * 1000,
	// Pipeline timeout
	PIPELINE_TIMEOUT_MS: 20 * 60 * 1000, // 20 minutes
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. SCHEMA — message envelope, validation, LLM helpers
// ─────────────────────────────────────────────────────────────────────────────

function createEnvelope(topic, payload, source = "system") {
	return {
		id: payload.id,
		topic,
		source,
		timestamp: new Date().toISOString(),
		payload,
	};
}

function validateEnvelope(msg) {
	if (!msg || typeof msg !== "object")
		return { valid: false, reason: "Message is not an object" };
	if (!msg.payload || typeof msg.payload !== "object")
		return { valid: false, reason: "Missing or invalid payload" };
	if (!msg.payload.id) return { valid: false, reason: "Missing payload.id" };
	return { valid: true };
}

function stripCodeFence(str) {
	return str
		.replace(/^```(?:json)?\n?/m, "")
		.replace(/```\s*$/m, "")
		.trim();
}

function serializeDraft(draft) {
	if (!draft) return "(no draft)";
	const lines = [`# ${draft.title || "Untitled"}`, "", draft.hook || "", ""];
	for (const s of draft.sections || []) {
		lines.push(`## ${s.heading || ""}`, s.content || "", "");
	}
	lines.push(draft.callToAction || "");
	return lines.join("\n");
}

function extractJSON(raw, agentName = "agent") {
	if (!raw || typeof raw !== "string")
		throw new Error(`[${agentName}] LLM returned empty response`);
	try {
		return JSON.parse(raw);
	} catch {}
	const fenceStripped = raw
		.replace(/^```(?:json)?\s*/im, "")
		.replace(/```\s*$/im, "")
		.trim();
	try {
		return JSON.parse(fenceStripped);
	} catch {}
	const objMatch = raw.match(/\{[\s\S]*\}/);
	if (objMatch) {
		try {
			return JSON.parse(objMatch[0]);
		} catch {}
	}
	const arrMatch = raw.match(/\[[\s\S]*\]/);
	if (arrMatch) {
		try {
			return JSON.parse(arrMatch[0]);
		} catch {}
	}
	throw new Error(
		`[${agentName}] Could not extract JSON from LLM response.\nFirst 300 chars: ${raw.slice(0, 300)}`,
	);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. MEMORY BUS — EventEmitter-based pub/sub (no Redis)
// ─────────────────────────────────────────────────────────────────────────────

const DEDUP_WINDOW_MS = 5_000;

function makeDedupMap() {
	const map = new Map();
	return {
		seen(key) {
			const now = Date.now();
			const lastSeen = map.get(key);
			if (lastSeen !== undefined && now - lastSeen < DEDUP_WINDOW_MS)
				return true;
			map.set(key, now);
			if (map.size > 200) {
				const cutoff = now - DEDUP_WINDOW_MS;
				for (const [k, ts] of map) if (ts < cutoff) map.delete(k);
			}
			return false;
		},
	};
}

function createMemoryBus() {
	const emitter = new EventEmitter();
	const dedup = makeDedupMap();
	const handlers = new Map();
	emitter.setMaxListeners(50);

	function subscribe(topic, handler) {
		if (!handlers.has(topic)) {
			handlers.set(topic, []);
			emitter.on(topic, async (msg) => {
				const key = `${msg.id}:${topic}`;
				if (dedup.seen(key)) return;
				for (const fn of handlers.get(topic) || []) {
					try {
						await fn(msg);
					} catch (err) {
						console.error(`[bus:mem] Handler error on ${topic}:`, err.message);
					}
				}
			});
		}
		handlers.get(topic).push(handler);
		return Promise.resolve();
	}

	function publish(topic, payload, source = "system") {
		const envelope = createEnvelope(topic, payload, source);
		setImmediate(() => emitter.emit(topic, envelope));
		console.log(`[bus:mem] ✉  ${topic}  (job ${payload.id})  from ${source}`);
		return Promise.resolve();
	}

	function disconnect() {
		return Promise.resolve();
	}
	return { subscribe, publish, disconnect, mode: "memory" };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. MEMORY STORE — Map-based (no Redis)
// ─────────────────────────────────────────────────────────────────────────────

function createMemoryStore() {
	const db = new Map();

	function get(id) {
		return Promise.resolve(db.get(id) ?? null);
	}
	function getField(id, field) {
		return Promise.resolve(db.get(id)?.[field]);
	}

	function set(id, data) {
		db.set(id, { ...data });
		return Promise.resolve();
	}

	function update(id, patch) {
		const existing = db.get(id) ?? {};
		const merged = {
			...existing,
			...patch,
			updatedAt: new Date().toISOString(),
		};
		db.set(id, merged);
		return Promise.resolve(merged);
	}

	function append(id, field, items) {
		const existing = db.get(id) ?? {};
		const arr = existing[field] ?? [];
		return update(id, { [field]: [...arr, ...items] });
	}

	function disconnect() {
		return Promise.resolve();
	}
	return { get, getField, set, update, append, disconnect, mode: "memory" };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. BASE AGENT
// ─────────────────────────────────────────────────────────────────────────────

const activeAgents = new Set();
let shutdownRegistered = false;

function registerShutdownOnce() {
	if (shutdownRegistered) return;
	shutdownRegistered = true;
	const shutdown = async (sig) => {
		console.log(
			`\n[system] ${sig} received — shutting down ${activeAgents.size} agent(s)…`,
		);
		const teardowns = [...activeAgents].map((agent) => agent.stop());
		await Promise.allSettled(teardowns);
		process.exit(0);
	};
	process.on("SIGINT", () => shutdown("SIGINT"));
	process.on("SIGTERM", () => shutdown("SIGTERM"));
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class BaseAgent {
	constructor({ bus, store, name }) {
		this.bus = bus;
		this.store = store;
		this.name = name;
		this.status = "idle";
		this._running = false;
	}

	async start() {
		if (!this.inputTopic) throw new Error(`${this.name}: inputTopic not set`);
		if (!this.outputTopic) throw new Error(`${this.name}: outputTopic not set`);
		this._running = true;
		activeAgents.add(this);
		registerShutdownOnce();
		await this.bus.subscribe(this.inputTopic, (envelope) =>
			this._handleEnvelope(envelope),
		);
		console.log(`[${this.name}] 🟢  listening on  "${this.inputTopic}"`);
		if (Array.isArray(this.additionalTopics)) {
			for (const topic of this.additionalTopics) {
				await this.bus.subscribe(topic, (envelope) =>
					this._handleEnvelope(envelope),
				);
				console.log(`[${this.name}] 🟢  also listening on  "${topic}"`);
			}
		}
	}

	async stop() {
		console.log(`[${this.name}] 🔴  stopping`);
		this._running = false;
		activeAgents.delete(this);
		await this.bus.disconnect().catch(() => {});
		await this.store.disconnect().catch(() => {});
	}

	async _handleEnvelope(envelope) {
		const check = validateEnvelope(envelope);
		if (!check.valid) {
			console.warn(`[${this.name}] ⚠  Invalid message — ${check.reason}`);
			return;
		}
		const { id } = envelope.payload;
		const incomingTopic = envelope.topic || this.inputTopic;
		console.log(`[${this.name}] 📥  received  "${incomingTopic}"  (job ${id})`);
		const t0 = Date.now();
		this.status = "processing";

		let content = await this.store.get(id);
		if (!content) {
			console.error(
				`[${this.name}] Content ${id} not found in store — skipping`,
			);
			this.status = "idle";
			return;
		}

		let result;
		for (let attempt = 1; attempt <= config.MAX_RETRIES; attempt++) {
			try {
				result = await this.process(content, {
					incomingTopic,
					attempt,
					jobId: id,
				});
				break;
			} catch (err) {
				const isLast = attempt === config.MAX_RETRIES;
				console.error(
					`[${this.name}] process() error (attempt ${attempt}/${config.MAX_RETRIES}): ${err.message}`,
				);
				if (isLast) {
					this.status = "error";
					throw err;
				}
				await sleep(config.RETRY_BASE_MS * 2 ** (attempt - 1));
			}
		}

		const patch = result.patch ?? result;
		const publishTo = result.publishTo ?? this.outputTopic;

		await this.store.update(id, {
			...patch,
			[`${this.name}_completedAt`]: new Date().toISOString(),
		});
		const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
		console.log(
			`[${this.name}] ✅  done in ${elapsed}s — publishing  "${publishTo}"`,
		);
		await this.bus.publish(publishTo, { id }, this.name);
		this.status = "idle";
	}

	async chat(systemPrompt, userPrompt, opts = {}) {
		// llama-server uses the OpenAI-compatible /v1/chat/completions endpoint
		const messages = [
			{ role: "system", content: systemPrompt },
			{ role: "user", content: userPrompt },
		];
		const body = { model: config.LLM_MODEL, messages };
		if (opts.maxTokens) body.max_tokens = opts.maxTokens;
		if (opts.json) {
			body.response_format = { type: "json_object" };
		}

		const timeout = opts.timeoutMs || config.LLM_TIMEOUT_SHORT_MS;

		let res;
		try {
			res = await fetch(`${config.LLM_BASE_URL}/v1/chat/completions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(timeout),
			});
		} catch (err) {
			throw new Error(
				`[${this.name}] llama-server unreachable at ${config.LLM_BASE_URL} — is llama-server running? (${err.message})`,
			);
		}
		if (!res.ok) {
			const body = await res.text().catch(() => "(no body)");
			throw new Error(
				`[${this.name}] llama-server returned HTTP ${res.status}: ${body}`,
			);
		}
		const data = await res.json();
		// OpenAI/llama-server response shape: choices[0].message.content
		if (!data?.choices?.[0]?.message?.content) {
			// Check if the model hit the token limit — retry with higher limit
			const finishReason = data?.choices?.[0]?.finish_reason;
			if (finishReason === "length" && opts.maxTokens) {
				const higherLimit = Math.min(opts.maxTokens * 2, 8000);
				const retryBody = {
					model: config.LLM_MODEL,
					messages,
					max_tokens: higherLimit,
				};
				if (opts.json) retryBody.response_format = { type: "json_object" };
				const retryRes = await fetch(
					`${config.LLM_BASE_URL}/v1/chat/completions`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(retryBody),
						signal: AbortSignal.timeout(timeout),
					},
				);
				if (retryRes.ok) {
					const retryData = await retryRes.json();
					if (retryData?.choices?.[0]?.message?.content) {
						return retryData.choices[0].message.content.trim();
					}
				}
			}
			throw new Error(
				`[${this.name}] llama-server response missing content: ${JSON.stringify(data)}`,
			);
		}
		return data.choices[0].message.content.trim();
	}

	async chatJSON(systemPrompt, userPrompt, opts = {}) {
		const strictSystem =
			systemPrompt +
			"\n\n" +
			"CRITICAL INSTRUCTION: Respond with valid JSON ONLY. " +
			"No explanation, no markdown, no code fences, no prose before or after. " +
			"Your entire response must be a single JSON object starting with { or array starting with [.";
		const raw = await this.chat(strictSystem, userPrompt, {
			json: true,
			...opts,
		});
		return extractJSON(raw, this.name);
	}

	async process(content, meta) {
		throw new Error(`${this.name}: process() not implemented`);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. AGENTS
// ─────────────────────────────────────────────────────────────────────────────

// ── QueryRewriterAgent ──────────────────────────────────────────────────────
class QueryRewriterAgent extends BaseAgent {
	inputTopic = "content.request";
	outputTopic = "refined.request";

	async process(content) {
		const rawTopic = String(content.rawTopic ?? content.topic ?? "").trim();
		if (!rawTopic) {
			console.warn(
				`[${this.name}] Empty topic received, using safe fallback rewrite`,
			);
			const fallback = buildFallbackRewrite("the requested topic");
			return {
				rawTopic: content.rawTopic ?? content.topic ?? "",
				topic: fallback.refined_query,
				queryRewrite: fallback,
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

		let rewrite;
		try {
			rewrite = await this.chatJSON(systemPrompt, userPrompt);
			rewrite = normalizeRewrite(rewrite, rawTopic);
		} catch (err) {
			console.warn(
				`[${this.name}] Rewrite generation failed, using fallback: ${err.message}`,
			);
			rewrite = buildFallbackRewrite(rawTopic);
		}

		console.log(`[${this.name}] Raw query: "${rawTopic}"`);
		console.log(`[${this.name}] Refined query: "${rewrite.refined_query}"`);
		return { rawTopic, topic: rewrite.refined_query, queryRewrite: rewrite };
	}
}

function normalizeRewrite(rewrite, rawTopic) {
	if (!rewrite || typeof rewrite !== "object" || Array.isArray(rewrite))
		return buildFallbackRewrite(rawTopic);
	const refinedQuery = String(rewrite.refined_query ?? "").trim();
	const intent = String(rewrite.intent ?? "").trim();
	const contextAdded = String(rewrite.context_added ?? "").trim();
	const assumptions = Array.isArray(rewrite.assumptions)
		? rewrite.assumptions
				.map((value) => String(value ?? "").trim())
				.filter(Boolean)
				.slice(0, 5)
		: [];
	if (!refinedQuery || !intent || !contextAdded)
		return buildFallbackRewrite(rawTopic);
	return {
		refined_query: refinedQuery,
		intent,
		context_added: contextAdded,
		assumptions,
	};
}

function buildFallbackRewrite(rawTopic) {
	return {
		refined_query: `Explain and analyze "${rawTopic}" clearly, including its main meaning, important context, key developments, challenges, and practical implications.`,
		intent: "informational analysis",
		context_added:
			"expanded the raw input into a clearer research brief without adding specific facts",
		assumptions: [],
	};
}

// ── RetrieverAgent ──────────────────────────────────────────────────────────
class RetrieverAgent extends BaseAgent {
	inputTopic = "refined.request";
	outputTopic = "context.ready";
}

RetrieverAgent.prototype.process = async function (content) {
	const { topic, rawTopic = topic, queryRewrite } = content;
	const refinedQuery = queryRewrite?.refined_query || topic || rawTopic;
	const normalised = normaliseQuery(refinedQuery);
	const maxChunks = config.RETRIEVER_MAX_CHUNKS;

	console.log(`[${this.name}] 🔍  query: "${refinedQuery}"`);
	console.log(`[${this.name}]       normalised cache key: "${normalised}"`);

	// Cache check
	const cacheHit = await this._checkCache(content.id, normalised);
	if (cacheHit) {
		console.log(`[${this.name}] 💾  Cache HIT — skipping SerpAPI call`);
		return {
			context_chunks: cacheHit.context_chunks,
			sources: cacheHit.sources,
			retriever_cache_used: true,
			retriever_query: normalised,
		};
	}

	// SerpAPI retrieval — try main query, then fallback to shorter query if empty
	let rawResults = null,
		serpError = null,
		usedFallbackQuery = false;
	if (config.SERPAPI_KEY) {
		try {
			rawResults = await this._fetchSerpAPI(refinedQuery);
			console.log(
				`[${this.name}] 🌐  SerpAPI returned ${rawResults.length} raw result(s)`,
			);
			// If empty, try a shorter, keyword-only query
			if (rawResults.length === 0) {
				const shortQuery = refinedQuery
					.split(/[,.\-–—]/)[0]
					.trim()
					.slice(0, 80);
				console.log(
					`[${this.name}] ⚠️  No results — retrying with shorter query: "${shortQuery}"`,
				);
				rawResults = await this._fetchSerpAPI(shortQuery);
				usedFallbackQuery = true;
				console.log(
					`[${this.name}] 🌐  Fallback query returned ${rawResults.length} raw result(s)`,
				);
			}
		} catch (err) {
			serpError = err.message;
			console.warn(`[${this.name}] ⚠️  SerpAPI error: ${serpError}`);
		}
	} else {
		serpError = "SERPAPI_KEY not configured";
		console.warn(`[${this.name}] ⚠️  ${serpError}`);
	}

	let context_chunks,
		sources,
		cache_used = false;
	if (rawResults && rawResults.length > 0) {
		const filtered = contextFilter(rawResults, refinedQuery, maxChunks);
		context_chunks = filtered.chunks;
		sources = filtered.sources;
		console.log(
			`[${this.name}] ✅  Kept ${context_chunks.length} chunk(s) after filtering`,
		);
	} else {
		console.log(`[${this.name}] 🤖  Using LLM fallback (synthesised context)`);
		const fallback = await this._llmFallback(refinedQuery);
		context_chunks = fallback.chunks;
		sources = fallback.sources;
		console.log(
			`[${this.name}] ✅  Synthesised ${context_chunks.length} context chunk(s)`,
		);
	}

	await this._writeCache(content.id, normalised, { context_chunks, sources });
	return {
		context_chunks,
		sources,
		retriever_cache_used: cache_used,
		retriever_query: normalised,
	};
};

RetrieverAgent.prototype._fetchSerpAPI = async (query) => {
	const params = new URLSearchParams({
		q: query,
		api_key: config.SERPAPI_KEY,
		num: "5",
		hl: "en",
		gl: "us",
	});
	let res;
	try {
		res = await fetch(`https://serpapi.com/search.json?${params}`, {
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(15_000),
		});
	} catch (err) {
		throw new Error(`Network error calling SerpAPI: ${err.message}`);
	}
	if (!res.ok) {
		const body = await res.text().catch(() => "(no body)");
		throw new Error(`SerpAPI HTTP ${res.status}: ${body.slice(0, 200)}`);
	}
	const data = await res.json();
	if (data.error) throw new Error(`SerpAPI error: ${data.error}`);

	const results = [];

	// 1. Knowledge Graph
	if (data.knowledge_graph) {
		const kg = data.knowledge_graph;
		const text = [kg.description, kg.type, kg.title]
			.filter(Boolean)
			.join(" — ");
		if (text.length >= 40)
			results.push({
				snippet: text,
				title: kg.title || "Knowledge Graph",
				source: kg.website || "Knowledge Graph",
			});
	}

	// 2. Answer Box
	if (data.answer_box?.answer)
		results.push({
			snippet: data.answer_box.answer,
			title: data.answer_box.title || "Answer Box",
			source: data.answer_box.link || "Google Answer Box",
		});
	if (data.answer_box?.snippet)
		results.push({
			snippet: data.answer_box.snippet,
			title: data.answer_box.title || "Answer Box",
			source: data.answer_box.link || "Google Answer Box",
		});

	// 3. Organic Results
	for (const r of data.organic_results || []) {
		if (r.snippet)
			results.push({
				snippet: r.snippet,
				title: r.title || "",
				source: r.link || r.displayed_link || "",
			});
	}

	// 4. AI Overview (Google's generative AI answer) — fallback when organic is empty
	if (data.ai_overview?.overview || data.ai_overview?.answer) {
		const overviewText = String(
			data.ai_overview.overview || data.ai_overview.answer,
		).trim();
		if (overviewText.length >= 40) {
			results.push({
				snippet: overviewText,
				title: "AI Overview",
				source: "Google AI Overview",
			});
		}
	}

	// 5. Related Searches — extract as context when no other results exist
	if (
		results.length === 0 &&
		Array.isArray(data.related_searches) &&
		data.related_searches.length > 0
	) {
		const topics = data.related_searches
			.map((r) => String(r.query || "").trim())
			.filter(Boolean)
			.slice(0, 5);
		if (topics.length > 0) {
			const combined = topics.join("; ");
			results.push({
				snippet: `Related search topics for "${query}": ${combined}`,
				title: "Related Searches",
				source: "Google Related Searches",
			});
		}
	}

	return results;
};

RetrieverAgent.prototype._llmFallback = async function (query) {
	const system = `You are a research assistant. Generate 3-5 concise, factual context paragraphs about the given topic.
Each paragraph should be a distinct, standalone fact or insight.
Mark EVERY paragraph with the prefix: "(Synthesized context – no reliable sources found)"
Return JSON only: { "chunks": string[], "sources": string[] }`;
	const user = `Topic: "${query}"\nGenerate grounded context paragraphs to help write an article. Be factual and specific.`;
	try {
		const result = await this.chatJSON(system, user);
		const chunks = Array.isArray(result.chunks)
			? result.chunks.map((c) => String(c).trim()).filter((c) => c.length >= 40)
			: [];
		if (chunks.length === 0) throw new Error("LLM returned no valid chunks");
		const labelled = chunks.map((c) =>
			c.startsWith("(Synthesized")
				? c
				: `(Synthesized context – no reliable sources found) ${c}`,
		);
		return {
			chunks: labelled,
			sources: ["(Synthesized — no external sources retrieved)"],
		};
	} catch (err) {
		console.warn(`[${this.name}] LLM fallback failed: ${err.message}`);
		return {
			chunks: [
				`(Synthesized context – no reliable sources found) The topic "${query}" could not be retrieved or synthesized at this time.`,
			],
			sources: ["(No sources available)"],
		};
	}
};

RetrieverAgent.prototype._checkCache = async function (jobId, normalisedQuery) {
	try {
		const data = await this.store.get(jobId);
		const cache = data?._retriever_cache;
		if (!cache) return null;
		const entry = cache[normalisedQuery];
		if (!entry) return null;
		console.log(
			`[${this.name}] 💾  Cache entry age: ${Math.round((Date.now() - entry.ts) / 1000)}s`,
		);
		return entry;
	} catch {
		return null;
	}
};

RetrieverAgent.prototype._writeCache = async function (
	jobId,
	normalisedQuery,
	payload,
) {
	try {
		const data = (await this.store.get(jobId)) || {};
		const cache = data._retriever_cache || {};
		cache[normalisedQuery] = { ...payload, ts: Date.now() };
		await this.store.update(jobId, { _retriever_cache: cache });
	} catch (err) {
		console.warn(
			`[${this.name}] Cache write failed (non-fatal): ${err.message}`,
		);
	}
};

// ── ContextFilter helpers (pure functions) ───────────────────────────────────
const NOISE_PATTERNS = [
	/\b(buy now|click here|subscribe|sign up|newsletter|cookie|privacy policy|terms of service)\b/i,
	/\b(best price|discount|limited offer|sale|promo code)\b/i,
	/^\s*[\d]+\s*(results?|items?|products?)\s+found/i,
	/\.\.\.\s*$/,
];
const MIN_CHUNK_LEN = 40;

function contextFilter(rawResults, query, maxChunks = 5) {
	const queryTokens = tokenise(query);
	const scored = rawResults
		.map((r) => {
			const text = cleanSnippet(r.snippet || "");
			if (text.length < MIN_CHUNK_LEN || isNoise(text)) return null;
			const score = relevanceScore(text, queryTokens);
			return { text, source: cleanSource(r.source || r.title || ""), score };
		})
		.filter(Boolean);
	scored.sort((a, b) => b.score - a.score);
	const kept = [],
		keptTokenSets = [];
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

function cleanSnippet(t) {
	return t
		.replace(/\s+/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.trim();
}
function cleanSource(s) {
	try {
		return new URL(s).hostname.replace(/^www\./, "");
	} catch {
		return s.slice(0, 80);
	}
}
function isNoise(t) {
	return NOISE_PATTERNS.some((re) => re.test(t));
}
function tokenise(t) {
	return t
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter((x) => x.length > 2);
}
function relevanceScore(text, queryTokens) {
	if (queryTokens.length === 0) return 0;
	const textTokens = new Set(tokenise(text));
	let hits = 0;
	for (const qt of queryTokens) if (textTokens.has(qt)) hits++;
	return hits / queryTokens.length;
}
function jaccard(setA, setB) {
	if (setA.size === 0 && setB.size === 0) return 1;
	let intersection = 0;
	for (const item of setA) if (setB.has(item)) intersection++;
	return intersection / (setA.size + setB.size - intersection);
}
function normaliseQuery(q) {
	return q
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter((t) => t.length > 1)
		.sort()
		.join(" ")
		.trim();
}

// ── ResearchAgent ───────────────────────────────────────────────────────────
class ResearchAgent extends BaseAgent {
	inputTopic = "refined.request";
	outputTopic = "research.done";

	async process(content) {
		const {
			topic,
			rawTopic = topic,
			audience = "general",
			depth = "standard",
			queryRewrite,
		} = content;
		const mockSources = simulateRetrieval(topic);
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
Detected intent: ${queryRewrite?.intent || "unknown"}
Context added: ${queryRewrite?.context_added || "none"}
Assumptions: ${formatAssumptions(queryRewrite?.assumptions)}

Sources retrieved:
${mockSources.map((s, i) => `[${i + 1}] ${s.title}\n${s.excerpt}`).join("\n\n")}

Produce the research brief JSON.`;
		const brief = await this.chatJSON(systemPrompt, userPrompt);
		return { research: brief, sources: mockSources };
	}
}

function simulateRetrieval(topic) {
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
function formatAssumptions(a) {
	return Array.isArray(a) && a.length > 0 ? a.join(" | ") : "none";
}

// ── PlannerAgent ────────────────────────────────────────────────────────────
class PlannerAgent extends BaseAgent {
	inputTopic = "research.done";
	outputTopic = "plan.ready";

	async process(content) {
		const {
			topic,
			research,
			audience = "general",
			format = "article",
			wordCount = 2000,
		} = content;
		const systemPrompt = `You are a senior content strategist. Turn a research brief into a precise, actionable content plan. Return JSON only with this shape:
{
  "title": string,
  "hook": string,
  "sections": [{ "heading": string, "goal": string, "talkingPoints": string[] }],
  "callToAction": string,
  "toneGuidelines": string
}`;
		const userPrompt = `Topic: "${topic}"
Audience: ${audience}
Format: ${format}
Target word count: ~${wordCount} words

Research brief:
- Key themes: ${research.keyThemes.join(", ")}
- Key facts: ${research.keyFacts.join(" | ")}
- Editorial angles available: ${research.suggestedAngles.join(", ")}

Produce the content plan JSON.`;
		const plan = await this.chatJSON(systemPrompt, userPrompt);
		return { plan };
	}
}

// ── WriterAgent ─────────────────────────────────────────────────────────────
const MAX_CONCURRENT_DRAFTS = 3;

async function limitConcurrency(tasks, limit) {
	const results = [],
		executing = new Set();
	for (const task of tasks) {
		const p = task()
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

class WriterAgent extends BaseAgent {
	inputTopic = "plan.ready";
	outputTopic = "draft.ready";
	additionalTopics = ["edit.revision"];

	async process(content, meta) {
		const { topic, research, audience = "general", editNotes } = content;
		const isRevision = meta.incomingTopic === "edit.revision";

		const contextChunks =
			Array.isArray(content.context_chunks) && content.context_chunks.length > 0
				? content.context_chunks
				: null;
		const contextSources = Array.isArray(content.sources)
			? content.sources
			: [];
		const cacheUsed = content.retriever_cache_used ?? false;

		if (contextChunks) {
			console.log(
				`[WriterAgent] 📎  Using ${contextChunks.length} context chunk(s) for grounded generation${cacheUsed ? " (from cache)" : " (fresh retrieval)"}`,
			);
		} else {
			console.log(
				`[WriterAgent] ⚠️  No context_chunks available — falling back to research.keyFacts`,
			);
		}

		let plan = content.plan;
		if (plan && !plan.sections && plan.plan) plan = plan.plan;
		if (!plan || !Array.isArray(plan.sections) || plan.sections.length === 0) {
			console.warn(
				`[WriterAgent] plan.sections missing — synthesizing fallback sections`,
			);
			plan = {
				title: plan?.title || topic,
				hook: plan?.hook || `Exploring the key aspects of ${topic}.`,
				toneGuidelines:
					plan?.toneGuidelines || "Informative, clear, and engaging.",
				callToAction: plan?.callToAction || "Learn more and get started today.",
				sections: [
					{
						heading: "Overview",
						goal: "Introduce the topic",
						talkingPoints: [topic],
					},
					{
						heading: "Key Developments",
						goal: "Cover recent developments",
						talkingPoints: [topic],
					},
					{
						heading: "Challenges",
						goal: "Discuss challenges",
						talkingPoints: [topic],
					},
					{
						heading: "Future Outlook",
						goal: "Describe future implications",
						talkingPoints: [topic],
					},
				],
			};
		}

		if (isRevision && editNotes?.length)
			return this._reviseFromFeedback(content);

		const tasks = [
			() => this._draftHook(plan, topic, audience, contextChunks),
			...plan.sections.map(
				(section) => () =>
					this._draftSection(
						section,
						plan,
						research,
						topic,
						audience,
						contextChunks,
					),
			),
		];
		const [hook, ...sectionDrafts] = await limitConcurrency(
			tasks,
			MAX_CONCURRENT_DRAFTS,
		);

		return {
			draft: {
				title: plan.title || topic,
				hook,
				sections: plan.sections.map((section, i) => ({
					heading: section.heading,
					content: sectionDrafts[i],
				})),
				callToAction: plan.callToAction || "Learn more and get started today.",
				wordCount: estimateWordCount(hook, sectionDrafts),
				contextSources,
			},
			revisionCount: 0,
		};
	}

	async _reviseFromFeedback(content) {
		const { draft, editNotes, plan, topic, audience = "general" } = content;
		const revisionCount = (content.revisionCount || 0) + 1;
		const flaggedHeadings = new Set(editNotes.map((n) => n.section));
		const revisedSections = await Promise.all(
			draft.sections.map(async (section) => {
				if (!flaggedHeadings.has(section.heading)) return section;
				const relevantNotes = editNotes
					.filter((n) => n.section === section.heading)
					.map((n) => `[${n.severity}] ${n.issue}`)
					.join("\n");
				// Truncate section content to avoid overwhelming the LLM
				const truncatedContent =
					section.content.length > 3000
						? section.content.slice(0, 3000) + "\n...[truncated]"
						: section.content;
				const system = `You are an expert writer revising a section based on editor feedback. Rewrite the section to address ALL noted issues. Keep the same heading. Return ONLY the revised prose — no heading, no preamble. Voice: ${plan.toneGuidelines}`;
				const user = `Topic: "${topic}" | Audience: ${audience}\nSection: "${section.heading}"\nCurrent content (truncated):\n${truncatedContent}\nEditor feedback:\n${relevantNotes}\nRevise the section.`;
				const revised = await this.chat(system, user, { maxTokens: 1500 });
				return { heading: section.heading, content: revised };
			}),
		);
		return {
			draft: {
				...draft,
				sections: revisedSections,
				wordCount: estimateWordCount(
					draft.hook,
					revisedSections.map((s) => s.content),
				),
			},
			revisionCount,
		};
	}

	async _draftHook(plan, topic, audience, contextChunks) {
		const hasContext = contextChunks && contextChunks.length > 0;
		const system = hasContext
			? `You are an expert writer. Write ONLY the opening hook — no heading, no preamble. Expand the hook outline to 3-4 punchy sentences. Voice: ${plan.toneGuidelines}\n\nGROUNDING RULES (MANDATORY):\n- Base your hook ONLY on the provided context below.\n- Do NOT invent statistics, studies, or expert names not found in the context.\n- If the context is thin, write a compelling but non-specific hook.\n- Do NOT add unsupported claims.`
			: `You are an expert writer. Write ONLY the opening hook — no heading, no preamble. Use the provided hook outline and expand it to 3-4 punchy sentences. Voice: ${plan.toneGuidelines}`;
		const contextBlock = hasContext
			? `\n\nContext to draw from:\n${contextChunks.map((c, i) => `[${i + 1}] ${c}`).join("\n\n")}`
			: "";
		const user = `Topic: "${topic}" | Audience: ${audience}\nHook outline: ${plan.hook}${contextBlock}`;
		return this.chat(system, user, { maxTokens: 1200 });
	}

	async _draftSection(section, plan, research, topic, audience, contextChunks) {
		const hasContext = contextChunks && contextChunks.length > 0;
		let system, user;
		if (hasContext) {
			system = `You are an expert writer. Write the body of ONE content section. Do NOT include the section heading — just the prose. Aim for 300-500 words. Voice: ${plan.toneGuidelines}\n\nGROUNDING RULES (MANDATORY):\n1. Use ONLY information in "Retrieved Context" below.\n2. Do NOT invent statistics, percentages, or numerical claims not in the context.\n3. Do NOT fabricate expert names, quotes, or attribution.\n4. Do NOT add claims that seem plausible but lack context support.\n5. If context lacks info, acknowledge uncertainty explicitly.\n6. Prefer specific, factual statements extracted directly from the context.`;
			user = `Topic: "${topic}" | Audience: ${audience}\nSection heading: "${section.heading}"\nGoal: ${section.goal}\nTalking points:\n${section.talkingPoints.map((p) => `• ${p}`).join("\n")}\n\nRetrieved Context (use ONLY this):\n${contextChunks.map((c, i) => `[${i + 1}] ${c}`).join("\n\n")}`;
		} else {
			system = `You are an expert writer. Write the body of ONE content section. Do NOT include the section heading — just the prose. Aim for 300-500 words. Voice: ${plan.toneGuidelines}\n\nIMPORTANT: No external sources were retrieved. Write based on research facts provided, but avoid inventing specific statistics or quotes.`;
			user = `Topic: "${topic}" | Audience: ${audience}\nSection heading: "${section.heading}"\nGoal: ${section.goal}\nTalking points:\n${section.talkingPoints.map((p) => `• ${p}`).join("\n")}\n\nResearch facts (fallback):\n${(
				research?.keyFacts || []
			)
				.slice(0, 5)
				.map((f) => `• ${f}`)
				.join("\n")}`;
		}
		return this.chat(system, user, { maxTokens: 1500 });
	}
}

function estimateWordCount(hook, sections) {
	const all = [hook, ...(Array.isArray(sections) ? sections : [])].join(" ");
	return all.split(/\s+/).length;
}

// ── EditorAgent ─────────────────────────────────────────────────────────────
class EditorAgent extends BaseAgent {
	inputTopic = "draft.ready";
	outputTopic = "edit.done";

	async process(content) {
		let { draft, plan, revisionCount = 0 } = content;
		if (!draft || !Array.isArray(draft.sections)) {
			console.warn(
				`[${this.name}] draft.sections missing — passing through without edit`,
			);
			return {
				draft: draft || {
					title: content.topic || "Article",
					hook: "",
					sections: [],
					callToAction: "",
				},
				editNotes: [],
			};
		}
		if (!plan || !Array.isArray(plan.sections))
			plan = { sections: [], toneGuidelines: "Informative and clear." };

		const issues = await this._coherenceCheck(draft, plan);
		if (!Array.isArray(issues)) {
			console.warn(
				`[${this.name}] _coherenceCheck returned non-array — treating as no issues`,
			);
			return { draft: await this._revise(draft, plan, []), editNotes: [] };
		}

		const hasMajorIssues = issues.some((i) => i.severity === "major");
		const canRevise = revisionCount < config.MAX_REVISIONS;

		if (hasMajorIssues && canRevise) {
			console.log(
				`[${this.name}] 🔄  Major issues found (revision ${revisionCount + 1}/${config.MAX_REVISIONS}) — requesting rewrite`,
			);
			return { patch: { editNotes: issues }, publishTo: "edit.revision" };
		}
		if (hasMajorIssues && !canRevise) {
			console.log(
				`[${this.name}] ⚠  Major issues remain but max revisions (${config.MAX_REVISIONS}) reached — proceeding anyway`,
			);
		}

		const revised = await this._revise(draft, plan, issues);
		return { draft: revised, editNotes: issues };
	}

	async _coherenceCheck(draft, plan) {
		const system = `You are a rigorous editor. Read the draft and the original content plan. Return JSON only — an array of edit notes: { "section": string, "issue": string, "severity": "minor"|"major" }. If no issues, return []. Be brief and precise.`;
		const draftText = serializeDraft(draft);
		const user = `Content plan goals:\n${plan.sections.map((s) => `• ${s.heading}: ${s.goal}`).join("\n")}\n\nDraft:\n${draftText}\nIdentify issues with coherence, coverage, or tone. Limit to 5 issues max.`;
		try {
			const result = await this.chatJSON(system, user, { maxTokens: 1000 });
			if (Array.isArray(result)) return result;
			if (result && typeof result === "object") {
				const arrProp = Object.values(result).find((v) => Array.isArray(v));
				if (arrProp) return arrProp;
			}
			console.warn(
				`[${this.name}] _coherenceCheck: LLM returned non-array JSON — treating as no issues`,
			);
			return [];
		} catch {
			return [];
		}
	}

	async _revise(draft, plan, issues) {
		const system = `You are a senior editor. Revise the article to fix all noted issues and improve flow, transitions, and voice consistency. Return JSON with the same shape as the input draft: { "title": string, "hook": string, "sections": [{ "heading": string, "content": string }], "callToAction": string, "wordCount": number }`;
		// Build a concise user prompt — don't send the full JSON draft, use serialized form
		const draftSummary = serializeDraft(draft);
		const user = `Original draft (serialized):\n${draftSummary}\n\nIssues to fix:\n${issues.length ? issues.map((i) => `[${i.severity}] ${i.section}: ${i.issue}`).join("\n") : "No major issues — tighten flow and add transitions only."}\n\nTone guidelines: ${plan.toneGuidelines}\n\nReturn the revised draft JSON. Keep sections concise (300-500 words each).`;
		return this.chatJSON(system, user, { maxTokens: 4000 });
	}
}

// ── SEOAgent ────────────────────────────────────────────────────────────────
class SEOAgent extends BaseAgent {
	inputTopic = "edit.done";
	outputTopic = "seo.done";

	async process(content) {
		const { draft, topic, research } = content;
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
		const articleText = serializeDraft(draft);
		const user = `Topic: "${topic}"\nKnown themes: ${research?.keyThemes?.join(", ") || "N/A"}\n\nArticle:\n${articleText}\nProduce the SEO package JSON.`;
		const seoPkg = await this.chatJSON(system, user, {
			maxTokens: 1500,
			timeoutMs: config.LLM_TIMEOUT_LONG_MS,
		});
		// Skip keyword injection step to save time — the SEO package is the main deliverable
		const optimizedDraft = draft;
		return { seo: seoPkg, draft: optimizedDraft };
	}
}

// ── PublisherAgent ──────────────────────────────────────────────────────────
class PublisherAgent extends BaseAgent {
	inputTopic = "seo.done";
	outputTopic = "published";

	async process(content) {
		const { draft, seo, topic, outputFormat = "markdown" } = content;
		const fs = (await import("fs/promises")).default;
		const path = (await import("path")).default;

		await fs.mkdir(config.OUTPUT_DIR, { recursive: true });

		// Guard: if SEO step was skipped (no seo object), use defaults
		const seoPkg = seo || {
			primaryKeyword: topic,
			secondaryKeywords: [],
			metaTitle: draft.title || "Untitled",
			metaDescription: "",
			slug: (draft.title || "article")
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/-+$/, ""),
			altTextSuggestions: [],
			internalLinkPlaceholders: [],
		};

		let rendered, filename;
		if (outputFormat === "html") {
			rendered = renderHTML(draft, seoPkg);
			filename = `${seoPkg.slug}.html`;
		} else if (outputFormat === "json") {
			rendered = JSON.stringify({ draft, seo: seoPkg }, null, 2);
			filename = `${seoPkg.slug}.json`;
		} else {
			rendered = renderMarkdown(draft, seoPkg);
			filename = `${seoPkg.slug}.md`;
		}

		const outputPath = path.join(config.OUTPUT_DIR, filename);
		await fs.writeFile(outputPath, rendered, "utf8");

		console.log(`[PublisherAgent] 📄  Saved: ${outputPath}`);
		console.log(`[PublisherAgent] 📊  Word count: ${draft.wordCount}`);
		console.log(
			`[PublisherAgent] 🔑  Primary keyword: "${seoPkg.primaryKeyword}"`,
		);

		return {
			publishedAt: new Date().toISOString(),
			outputPath,
			outputFormat,
			finalWordCount: draft.wordCount,
		};
	}
}

function renderMarkdown(draft, seo) {
	const lines = [
		"---",
		`title: "${seo.metaTitle}"`,
		`description: "${seo.metaDescription}"`,
		`slug: ${seo.slug}`,
		`keywords: [${[seo.primaryKeyword, ...seo.secondaryKeywords].map((k) => `"${k}"`).join(", ")}]`,
		"---",
		"",
		`# ${draft.title}`,
		"",
		draft.hook,
		"",
	];
	for (const s of draft.sections)
		lines.push(`## ${s.heading}`, "", s.content, "");
	lines.push("---", "", draft.callToAction);
	return lines.join("\n");
}

function renderHTML(draft, seo) {
	const sectionsHTML = draft.sections
		.map(
			(s) =>
				`  <section>\n    <h2>${s.heading}</h2>\n    <p>${s.content.replace(/\n/g, "</p><p>")}</p>\n  </section>`,
		)
		.join("\n");
	return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>${seo.metaTitle}</title>
  <meta name="description" content="${seo.metaDescription}"/>
  <meta name="keywords" content="${[seo.primaryKeyword, ...seo.secondaryKeywords].join(", ")}"/>
</head>
<body>
  <article>
    <h1>${draft.title}</h1>
    <p class="hook">${draft.hook}</p>
${sectionsHTML}
    <footer><p>${draft.callToAction}</p></footer>
  </article>
</body>
</html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. MAIN — start agents + submit job
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter } from "events";
import { v4 as uuidv4 } from "uuid";

// Create shared bus and store (memory-only)
const bus = await createMemoryBus();
const store = createMemoryStore();

async function startAgents() {
	const agentDefs = [
		{ Agent: QueryRewriterAgent, name: "QueryRewriterAgent" },
		{ Agent: RetrieverAgent, name: "RetrieverAgent" },
		{ Agent: ResearchAgent, name: "ResearchAgent" },
		{ Agent: PlannerAgent, name: "PlannerAgent" },
		{ Agent: WriterAgent, name: "WriterAgent" },
		{ Agent: EditorAgent, name: "EditorAgent" },
		{ Agent: SEOAgent, name: "SEOAgent" },
		{ Agent: PublisherAgent, name: "PublisherAgent" },
	];

	for (const { Agent, name } of agentDefs) {
		const agent = new Agent({ bus, store, name });
		await agent.start();
	}
}

async function submitJob(topic) {
	const id = uuidv4();

	console.log(`\n${"─".repeat(60)}`);
	console.log(`  Job  →  ${topic}`);
	console.log(`  ID   →  ${id}`);
	console.log(`  LLM  →  ${config.LLM_MODEL} @ ${config.LLM_BASE_URL}`);
	console.log(`${"─".repeat(60)}\n`);

	// Seed into the shared store
	await store.set(id, {
		id,
		topic,
		rawTopic: topic,
		audience: "professionals",
		format: "article",
		wordCount: 2000,
		outputFormat: "markdown",
		createdAt: new Date().toISOString(),
	});
	console.log(`[creator] 📦  store seeded  (job ${id})`);

	const PIPELINE_TIMEOUT_MS = config.PIPELINE_TIMEOUT_MS; // 20 minutes
	const keepAlive = setInterval(() => {}, 5_000);

	const timeoutHandle = setTimeout(() => {
		clearInterval(keepAlive);
		console.error(
			'\n❌  PIPELINE TIMEOUT — no "published" event after 10 minutes.',
		);
		console.error("    Check agent logs above for last successful step.");
		process.exit(2);
	}, PIPELINE_TIMEOUT_MS);
	if (timeoutHandle.unref) timeoutHandle.unref();

	// Listen for the final "published" event
	await bus.subscribe("published", async (envelope) => {
		if (envelope.payload.id !== id) return;
		clearInterval(keepAlive);
		clearTimeout(timeoutHandle);
		console.log(`\n${"=".repeat(60)}`);
		console.log("🎉  PIPELINE COMPLETE!");
		console.log(`    Job ID : ${id}`);
		console.log(`    Topic  : ${topic}`);
		console.log(`    Output : ${config.OUTPUT_DIR}/`);
		console.log(`${"=".repeat(60)}\n`);
		setTimeout(() => process.exit(0), 500);
	});

	// Kick off the pipeline
	await bus.publish("content.request", { id }, "creator");
	console.log(`[creator] 🚀  fired "content.request"  (job ${id})\n`);
}

// ── Entry point ─────────────────────────────────────────────────────────────
const topic = process.argv.slice(2).join(" ") || "AI trends in healthcare 2025";

console.log("=".repeat(60));
console.log("  Multi-Agent Content System  [single-file, no-Redis]");
console.log(`  LLM : ${config.LLM_MODEL} @ ${config.LLM_BASE_URL}`);
console.log("  Bus : In-Memory (single-process mode)");
console.log("=".repeat(60) + "\n");

await startAgents();
console.log("✅  Agents ready — submitting job\n");
await submitJob(topic);
