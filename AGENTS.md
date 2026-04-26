# Single-File Multi-Agent Content System — Architecture & Implementation Guide

## Overview

This is a single-file (`creator.mjs`), zero-dependency (beyond `dotenv`, `uuid`) implementation of a multi-agent content creation pipeline. All components — message bus, key-value store, base agent, and 8 specialized agents — are inlined into one file.

**No Redis. No Docker. No external message broker.** Just a local llama-server (OpenAI-compatible API) and Node.js.

---

## Pipeline Flow

```
creator.mjs (entry)
    │
    ▼
[QueryRewriterAgent]  content.request  →  refined.request
    │
    ▼
[RetrieverAgent]      refined.request  →  context.ready
    │
    ▼
[ResearchAgent]       refined.request  →  research.done
    │
    ▼
[PlannerAgent]        research.done    →  plan.ready
    │
    ▼
[WriterAgent]         plan.ready       →  draft.ready
        ▲
        │  (feedback loop)
        └── edit.revision ←── [EditorAgent]
    │
    ▼
[EditorAgent]         draft.ready      →  edit.done  (or edit.revision)
    │
    ▼
[SEOAgent]            edit.done        →  seo.done
    │
    ▼
[PublisherAgent]      seo.done         →  published
```

### Agent Responsibilities

| # | Agent | Input Topic | Output Topic | Role |
|---|-------|------------|-------------|------|
| 1 | QueryRewriterAgent | `content.request` | `refined.request` | Rewrites messy user queries into concise, search-friendly queries |
| 2 | RetrieverAgent | `refined.request` | `context.ready` | Fetches search results via SerpAPI, filters & scores chunks |
| 3 | ResearchAgent | `refined.request` | `research.done` | Synthesizes retrieved context into a structured research brief |
| 4 | PlannerAgent | `research.done` | `plan.ready` | Turns research brief into a content plan (title, hook, sections) |
| 5 | WriterAgent | `plan.ready`, `edit.revision` | `draft.ready` | Generates article draft from plan + context; handles revision loops |
| 6 | EditorAgent | `draft.ready` | `edit.done`, `edit.revision` | Coherence check; sends back revisions or passes through |
| 7 | SEOAgent | `edit.done` | `seo.done` | Generates SEO package (keywords, meta title/description, slug) |
| 8 | PublisherAgent | `seo.done` | `published` | Renders final article to file (markdown/HTML/JSON) |

---

## Component Architecture

### 1. Configuration (`config`)

Centralised settings loaded from environment variables with sensible defaults:

```javascript
const config = Object.freeze({
  LLM_BASE_URL:       process.env.LLM_BASE_URL || 'http://localhost:8001',
  LLM_MODEL:          process.env.LLM_MODEL    || 'Qwen3.5-35B',
  MAX_RETRIES:        2,                          // per-call retry attempts
  RETRY_BASE_MS:      800,                        // exponential backoff base
  MAX_REVISIONS:      2,                          // max editor rewrite cycles
  OUTPUT_DIR:         './output',
  SERPAPI_KEY:        process.env.SERPAPI_KEY || '',
  RETRIEVER_MAX_CHUNKS: 5,
  LLM_TIMEOUT_SHORT_MS: 3 * 60 * 1000,   // 3 min — short calls
  LLM_TIMEOUT_LONG_MS:  5 * 60 * 1000,   // 5 min — long calls
  PIPELINE_TIMEOUT_MS:  20 * 60 * 1000,  // 20 min — full pipeline
});
```

### 2. Message Schema

**Envelope** wraps every message:
```javascript
{
  id:        string,         // job UUID
  topic:     string,         // event type (e.g., "content.request")
  source:    string,         // sender agent name
  timestamp: string,         // ISO timestamp
  payload:   object,         // { id, ...agent-specific data }
}
```

**JSON extraction** handles LLMs that wrap JSON in markdown code fences:
```javascript
extractJSON(raw) → object
  1. Try direct JSON.parse
  2. Strip ```json ... ``` fences
  3. Try regex extract of first { } or [ ] block
  4. Throw if nothing works
```

### 3. Memory Bus (`createMemoryBus`)

EventEmitter-based pub/sub — no external broker needed.

**Key features:**
- **Topic-based routing**: Agents subscribe to specific topics
- **Deduplication**: 5-second sliding window prevents duplicate processing
- **Async handlers**: All handlers are `async`, enabling agent work
- **`setImmediate` emission**: Decouples publish from subscribe to avoid sync issues

```javascript
const bus = createMemoryBus();
await bus.subscribe('topic.name', async (envelope) => { /* handler */ });
await bus.publish('topic.name', { id, ...data }, 'agentName');
```

**How routing works:**
- The first `subscribe(topic, handler)` registers an `emitter.on(topic, ...)` listener
- Subsequent `subscribe(topic, handler)` calls just push to a handler array
- Each emission iterates all handlers for that topic
- Dedup key = `${envelope.id}:${topic}`

### 4. Memory Store (`createMemoryStore`)

Map-based key-value store — no Redis needed.

**Operations:**
- `get(id)` → returns full object or `null`
- `getField(id, field)` → returns single field value
- `set(id, data)` → sets full object
- `update(id, patch)` → shallow merge patch into existing object
- `append(id, field, items)` → appends items to an array field

**Store persistence across agents:**
Each agent's `process(content)` receives the full object from `store.get(id)`. The `store.update()` shallow merge ensures data accumulates:

```
Initial:  { id, topic, rawTopic, audience, format, wordCount }
After QRewriter:  { ..., topic: "refined query", queryRewrite: {...} }
After Retriever:  { ..., context_chunks: [...], sources: [...] }
After Research:   { ..., research: {...}, sources: [...] }
After Planner:    { ..., plan: {...} }
After Writer:     { ..., draft: {...}, revisionCount: 0 }
After Editor:     { ..., draft: {...}, editNotes: [...] }
After SEO:        { ..., seo: {...}, draft: {...} }
```

### 5. Base Agent (`BaseAgent`)

Abstract base class that all agents extend. Provides:

**Lifecycle:**
- `start()` → subscribes to `inputTopic` (and `additionalTopics` if array)
- `stop()` → unsubscribes, removes from active set
- Graceful shutdown on `SIGINT`/`SIGTERM`

**Message handling (`_handleEnvelope`):**
```
1. Validate envelope
2. Fetch content from store
3. Retry loop (MAX_RETRIES):
   a. Call this.process(content, meta)
   b. On success: break
   c. On error: sleep (exponential backoff), retry
4. Determine patch & publish topic:
   - result.patch ?? result  → stored
   - result.publishTo ?? this.outputTopic  → published
5. Update store, publish message, log elapsed time
```

**LLM communication:**
- `chat(systemPrompt, userPrompt, opts)` → raw text response
  - `opts.maxTokens` → sets `max_tokens`
  - `opts.json` → sets `response_format: { type: 'json_object' }`
  - `opts.timeoutMs` → AbortSignal timeout
  - Auto-retry on `finish_reason: 'length'`
- `chatJSON(systemPrompt, userPrompt, opts)` → parsed JSON object
  - Adds strict JSON-only instruction to system prompt
  - Calls `extractJSON()` on the raw response

### 6. The 8 Agents

Each agent extends `BaseAgent` and implements `process(content, meta)`.

**Pattern:**
```javascript
class MyAgent extends BaseAgent {
  inputTopic  = 'input.topic';
  outputTopic = 'output.topic';

  async process(content, meta) {
    // 1. Extract needed fields from content (from store)
    // 2. Build system + user prompts
    // 3. Call this.chat() or this.chatJSON()
    // 4. Return result
    //    - { patch: {...}, publishTo: 'custom.topic' } → partial update + custom topic
    //    - { field1: value1, field2: value2 } → full merge + default topic
  }
}
```

**Feedback loop (Writer ↔ Editor):**
- `WriterAgent` listens on both `plan.ready` and `edit.revision`
- `EditorAgent` can return `{ patch: { editNotes }, publishTo: 'edit.revision' }` to loop back
- `MAX_REVISIONS` limits the loop (default: 2)
- After max revisions, Editor passes through with a warning

---

## Key Design Decisions

### Why a single file?
- **Zero setup**: No Docker, no Redis, no message broker
- **Easy to debug**: All code in one place, easy to add console.log
- **Portable**: Copy one file to any machine with Node.js + llama-server
- **Fast iteration**: Changes are immediately visible

### Why EventEmitter instead of a proper message queue?
- **No external dependencies**: Built into Node.js
- **Synchronous within process**: No network latency
- **Simple pub/sub**: Easy to understand and modify
- **Adequate for single-process**: No need for persistence or distributed routing

### Why Map-based store instead of Redis?
- **No external dependencies**: Built into Node.js
- **Fast**: In-memory, no network round-trip
- **Sufficient for single-process**: No concurrent access issues
- **Data accumulates naturally**: Each agent adds fields via shallow merge

### Why `setImmediate` for event emission?
- Prevents synchronous recursion issues
- Allows the publish to complete before handlers run
- Avoids "Maximum call stack size exceeded" in edge cases

---

## Tuning Parameters

| Parameter | Default | Description |
|-----------|---------|-------------|
| `MAX_RETRIES` | 2 | LLM call retries per agent step |
| `RETRY_BASE_MS` | 800 | Exponential backoff base (0.8s, 1.6s, 3.2s...) |
| `MAX_REVISIONS` | 2 | Max editor rewrite cycles |
| `RETRIEVER_MAX_CHUNKS` | 5 | Max context chunks from SerpAPI |
| `LLM_TIMEOUT_SHORT_MS` | 180s | Timeout for short LLM calls |
| `LLM_TIMEOUT_LONG_MS` | 300s | Timeout for long LLM calls (SEO) |
| `PIPELINE_TIMEOUT_MS` | 1200s | Total pipeline timeout |
| `MAX_CONCURRENT_DRAFTS` | 3 | Concurrent section drafting |

---

## Common Issues & Fixes

### 1. Pipeline timeout
**Cause**: Total pipeline time exceeds `PIPELINE_TIMEOUT_MS` (10 min default).
**Fix**: Increase to 20 min, reduce per-agent token limits, skip unnecessary LLM calls.

### 2. Editor always finds issues
**Cause**: Editor's coherence check is too strict, or Writer produces inconsistent content.
**Fix**: Relax editor prompts, add more grounding instructions to Writer, increase `MAX_REVISIONS`.

### 3. LLM returns non-JSON
**Cause**: Model ignores JSON instructions.
**Fix**: The `extractJSON()` function handles code fences and regex extraction. If still failing, check model compatibility.

### 4. Writer produces sections with no context
**Cause**: Retriever found no good results, and LLM fallback also failed.
**Fix**: Check SerpAPI key, ensure query is search-friendly, increase `RETRIEVER_MAX_CHUNKS`.

### 5. SEOAgent hangs
**Cause**: SEOAgent calls LLM twice (SEO package + keyword injection), each can take minutes.
**Fix**: Skip keyword injection step, add `maxTokens` and `timeoutMs` to SEOAgent calls.

---

## Extending the System

### Adding a new agent
1. Define class extending `BaseAgent`
2. Set `inputTopic` and `outputTopic`
3. Implement `process(content, meta)`
4. Add to `agentDefs` in `startAgents()`

### Adding a new LLM provider
The `BaseAgent.chat()` method uses `fetch()` against an OpenAI-compatible endpoint. Any provider with that API shape works:
- llama-server (Ollama)
- vLLM
- Text Generation Inference
- Any OpenAI-compatible API (with API key in headers)

### Adding persistence
Replace `createMemoryStore()` with a Redis client or SQLite wrapper. The interface (`get`, `set`, `update`, `append`, `disconnect`) stays the same.

### Adding a different message bus
Replace `createMemoryBus()` with a Redis pub/sub client or NATS. The interface (`subscribe`, `publish`, `disconnect`) stays the same.

---

## File Structure

```
creator.mjs          # Everything in one file (~1000 lines)
├── 0. .env loading
├── 1. config
├── 2. schema (envelope, JSON helpers)
├── 3. memoryBus (EventEmitter pub/sub)
├── 4. memoryStore (Map KV store)
├── 5. BaseAgent (lifecycle, retry, LLM chat)
├── 6. Agents (8 specialized agents)
└── 7. Main (start agents + submit job)
```

## Usage

```bash
# Basic usage
node creator.mjs "Your topic here"

# With environment variables
LLM_BASE_URL=http://localhost:8001 \
LLM_MODEL=Qwen3.5-35B \
SERPAPI_KEY=your_key \
node creator.mjs "Your topic here"
```

## Output

Articles are saved to `./output/` as markdown (default), HTML, or JSON:
```
output/
├── llm-model-formats-comparison.md
├── another-topic.html
└── yet-another.json
```
