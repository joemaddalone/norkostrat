# Creator Demo — Multi-Pipeline Refactor Plan

## Goal

Extract the single-file, content-creation-specific `creator.mjs` into a **generic, pluggable agent pipeline system** in TypeScript. Any pipeline (content, code generation, review, etc.) can be wired up by defining agents + topic routing — no code changes to the infrastructure layer.

---

## Architecture Target

```
┌─────────────────────────────────────────────────┐
│  Pipeline Definition (declarative data)          │
│  { name, steps[], startTopic, seedFn }           │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  AgentRunner (glue)                              │
│  subscribes → fetches → retries → stores → publishes │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  Agent (plain object, no inheritance)            │
│  { name, inputTopics[], outputTopic, process() } │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  EventBus (generic pub/sub)                      │
│  subscribe, publish, unsubscribe                  │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  KVStore (generic key-value)                     │
│  get, set, update, append                        │
└─────────────────────────────────────────────────┘
```

---

## Phase 0 — Scaffold & Setup ✅ DONE

**Goal:** Create the TypeScript project structure, build tooling, and pass-through config.

| # | Task | Details | Status |
|---|------|---------|--------|
| 0.1 | Create `tsconfig.json` | ES2022, ESM, strict mode, `outDir: "dist"`, `rootDir: "src"` |
| 0.2 | Create `package.json` | Dependencies: `dotenv`, `uuid`. Scripts: `build`, `start`, `dev` |
| 0.3 | Create directory structure | `src/types/`, `src/bus/`, `src/store/`, `src/agent/`, `src/pipeline/`, `src/pipelines/` |
| 0.4 | Port `config.ts` | Frozen config object, typed, loaded from `process.env` |
| 0.5 | Verify build works | `npm run build` compiles, `node dist/index.js` runs (stub) | ✅ |

| 0.6 | Fix TS strict mode errors | `process.env` can be `undefined` — use `?? ""` fallback | ✅ |

**Deliverable:** Empty TS project that compiles and runs. ✅

---

## Phase 1 — Core Types & Infrastructure

**Goal:** Define all shared types, the EventBus interface + MemoryBus, and the KVStore interface + MemoryStore.

| # | Task | Details | Status |
|---|------|---------|--------| — Core Types & Infrastructure

**Goal:** Define all shared types, the EventBus interface + MemoryBus, and the KVStore interface + MemoryStore.

| # | Task | Details |
|---|------|---------|
| 1.1 | Create `src/types/index.ts` | `Topic`, `Envelope<T>`, `AgentResult<T>`, `AgentContext`, `Agent<TIn, TOut>`, `Pipeline` | ✅ |
| 1.2 | Create `src/types/events.ts` | Event topic constants — `content.request`, `refined.request`, `context.ready`, `research.done`, `plan.ready`, `draft.ready`, `edit.revision`, `edit.done`, `seo.done`, `published` | ✅ |
| 1.3 | Create `src/bus/EventBus.ts` | Interface (in types/index.ts) — `subscribe<T>(topic, handler)`, `publish<T>(topic, payload, source)`, `unsubscribe(topic, handler)`, `disconnect()` | ✅ |
| 1.4 | Create `src/bus/MemoryBus.ts` | EventEmitter implementation with dedup (5s window), `setImmediate` emission, handler arrays per topic | ✅ |
| 1.5 | Create `src/store/KVStore.ts` | Interface (in types/index.ts) — `get<T>(id)`, `set(id, data)`, `update(id, patch)`, `append(id, field, items)`, `disconnect()` | ✅ |
| 1.6 | Create `src/store/MemoryStore.ts` | Map-based implementation with shallow-merge `update`, auto `updatedAt` timestamp | ✅ |
| 1.7 | Wire up factories | `createBus()` and `createStore()` in `src/bus/index.ts` and `src/store/index.ts` | ✅ |

| 1.8 | Fix factory imports | Re-exports need explicit imports for factory functions | ✅ |

**Deliverable:** Types + MemoryBus + MemoryStore compile and can be imported. ✅

---

## Phase 2 — Agent Contract & Runner

**Goal:** Replace `BaseAgent` with a plain-object Agent interface + an `AgentRunner` that handles lifecycle, retry, store, and publish. — Agent Contract & Runner

**Goal:** Replace `BaseAgent` with a plain-object Agent interface + an `AgentRunner` that handles lifecycle, retry, store, and publish.

| # | Task | Details |
|---|------|---------|
| 2.1 | Define `Agent<TIn, TOut>` interface | `name`, `inputTopics[]`, `outputTopic`, `process(input, ctx)` returning `AgentResult<TOut>` | ✅ |
| 2.2 | Define `AgentContext` | `store`, `bus`, `jobId`, `incomingTopic`, `attempt` | ✅ |
| 2.3 | Define `AgentResult<T>` | `{ patch?, publishTo?, data? }` | ✅ |
| 2.4 | Create `src/agent/AgentRunner.ts` | Class that: subscribes to agent's input topics, validates envelopes, fetches from store, calls `agent.process()`, retries with backoff, updates store, publishes to output topic | ✅ |
| 2.5 | Implement retry logic | `MAX_RETRIES` (from config), exponential backoff (`RETRY_BASE_MS * 2^(attempt-1)`) | ✅ |
| 2.6 | Implement result dispatch | `patch ?? result` → store update; `publishTo ?? outputTopic` → bus publish | ✅ |
| 2.7 | Add lifecycle | `runner.start()`, `runner.stop()`, graceful shutdown on SIGINT/SIGTERM | ✅ |
| 2.8 | Keep `extractJSON()` and `sleep()` | Utility functions in `src/utils/` | ✅ |

| 2.9 | Fix import/export patterns | Re-exports need explicit imports for local usage | ✅ |

**Deliverable:** An agent is just a plain object. The `AgentRunner` handles everything else. No inheritance. ✅

---

## Phase 3 — LLM Chat Layer

**Goal:** Extract LLM communication into a reusable service that agents can call.

| # | Task | Details |
|---|------|---------|
| 3.1 | Create `src/llm/LLMClient.ts` | Interface: `chat()`, `chatJSON()` | ✅ |
| 3.2 | Create `src/llm/OpenAICompatibleClient.ts` | Fetch-based implementation against OpenAI-compatible `/v1/chat/completions` | ✅ |
| 3.3 | Implement retry on `finish_reason: 'length'` | Double `max_tokens` up to 8000 | ✅ |
| 3.4 | Add timeout support | `AbortSignal.timeout()` | ✅ |
| 3.5 | `chatJSON` implementation | Appends strict JSON instruction, calls `chat()`, runs `extractJSON()` | ✅ |
| 3.6 | Create `src/llm/index.ts` | Factory: `createLLMClient()` | ✅ |

**Deliverable:** Agents receive an `LLMClient` via `AgentContext` and can call it without knowing about fetch/headers/timeouts. ✅

---

## Phase 4 — Content Pipeline (Port Existing Agents)

**Goal:** Port all 8 existing agents from `creator.mjs` into the new agent contract. This proves the infrastructure works.

| # | Task | Details |
|---|------|---------|
| 4.1 | Create `src/pipelines/content/index.ts` | Content pipeline definition | ✅ |
| 4.2 | Port `QueryRewriterAgent` | `process()` → `chatJSON()` → `{ queryRewrite, topic }` | ✅ |
| 4.3 | Port `RetrieverAgent` | `process()` → SerpAPI → `contextFilter` → `{ context_chunks, sources }` | ✅ |
| 4.4 | Port `ResearchAgent` | `process()` → `chatJSON()` → `{ research }` | ✅ |
| 4.5 | Port `PlannerAgent` | `process()` → `chatJSON()` → `{ plan }` | ✅ |
| 4.6 | Port `WriterAgent` | `process()` → concurrent `_draftHook` + `_draftSection` → `{ draft }`; handles `edit.revision` via `inputTopics` | ✅ |
| 4.7 | Port `EditorAgent` | `process()` → `_coherenceCheck` → `{ patch, publishTo: 'edit.revision' }` or `{ draft, editNotes }` | ✅ |
| 4.8 | Port `SEOAgent` | `process()` → `chatJSON()` → `{ seo, draft }` | ✅ |
| 4.9 | Port `PublisherAgent` | `process()` → render markdown/html/json → `{ publishedAt, outputPath }` | ✅ |
| 4.10 | Port helper functions | `serializeDraft`, `contextFilter`, `renderMarkdown`, `renderHTML`, `estimateWordCount`, `limitConcurrency`, `normalizeRewrite`, `buildFallbackRewrite`, `simulateRetrieval`, `formatAssumptions` | ✅ |
| 4.11 | Create content pipeline definition | `const contentPipeline: Pipeline = { name: 'content', steps: [...], startTopic: 'content.request', seedFn }` | ✅ |

**Deliverable:** The content pipeline runs end-to-end, identical behavior to the original `creator.mjs`. ✅

---

## Phase 5 — Pipeline Runner & Entry Point

**Goal:** Create the pipeline runner that wires agents to topics and starts the system. Replace `startAgents()` + `submitJob()`.

| # | Task | Details |
|---|------|---------|
| 5.1 | Create `src/pipeline/PipelineRunner.ts` | Class that: takes a `Pipeline` definition, creates `AgentRunner` instances, subscribes each to its step's input topic, manages lifecycle | ✅ |
| 5.2 | Implement `submitJob()` | Creates UUID, seeds store via `pipeline.seedFn`, publishes to `pipeline.startTopic`, waits for `published` topic | ✅ |
| 5.3 | Implement pipeline timeout | `PIPELINE_TIMEOUT_MS` from config, `clearInterval` keepalive, exit code 2 on timeout | ✅ |
| 5.4 | Create CLI entry `src/index.ts` | Parse `argv`, load `.env`, create bus/store/LLMClient, run the selected pipeline | ✅ |
| 5.5 | Support multiple pipelines | CLI flag or env var to select pipeline (`--pipeline content` or similar) | ⬜ |

**Deliverable:** `node dist/index.js "topic"` runs the content pipeline end-to-end. ✅

---

## Phase 6 — Example: Second Pipeline (Data Enrichment)

**Goal:** Prove the system is generic by adding a second, unrelated pipeline that runs without an LLM.

| # | Task | Details | Status |
|---|------|---------|--------|
| 6.1 | Create `src/pipelines/enrich/index.ts` | Pipeline definition with `enrich.input` → `enrich.analyzed` → `enrich.formatted` → `enrich.done` | ✅ |
| 6.2 | Implement `AnalyzerAgent` | Word count, char count, language guess, sentiment analysis — pure JS, no LLM | ✅ |
| 6.3 | Implement `FormatterAgent` | Structures enriched data into consistent output format | ✅ |
| 6.4 | Implement `OutputAgent` | Prints enriched result to stdout | ✅ |
| 6.5 | Fix PipelineRunner final topic | Use last step's output topic instead of hardcoded `"published"` | ✅ |
| 6.6 | CLI pipeline selection | `--pipeline enrich` flag to switch pipelines | ✅ |

**Deliverable:** Two pipelines run independently. No shared code between them except the infrastructure. ✅

---

## Phase 7 — Documentation

| # | Task | Details | Status |
|---|------|---------|--------|
| 7.1 | README.md | Architecture, how to add a new pipeline, how to add a new agent, quick start | ✅ |

---

## Key Design Principles

1. **Agents are plain objects** — no inheritance, no `super()`, no lifecycle in the agent itself
2. **Topics are strings** — no enum, no validation at runtime. Convention over enforcement.
3. **Store data is untyped** — `Record<string, unknown>`. Agents know their own shape.
4. **Bus is single-process** — `EventEmitter`. Interface designed so a RedisBus could be swapped in later.
5. **Pipelines are data** — `Pipeline` is a plain object. Adding a pipeline is adding a file, not changing infrastructure.
6. **Retry is in the runner** — agents never handle retries. The `AgentRunner` wraps `agent.process()`.
7. **LLM is a dependency** — agents receive `LLMClient` via context. Easy to mock for testing.

---

## Current State vs. Target

| Aspect | Current (`creator.mjs`) | Target (TS refactor) |
|--------|------------------------|---------------------|
| Format | Single `.mjs` file | TypeScript, multi-file |
| Agents | Classes extending `BaseAgent` | Plain objects implementing `Agent` interface |
| Bus | `createMemoryBus()` inline | `EventBus` interface + `MemoryBus` impl |
| Store | `createMemoryStore()` inline | `KVStore` interface + `MemoryStore` impl |
| Pipeline | Hardcoded `for` loop | Declarative `Pipeline` definition |
| LLM chat | `BaseAgent.chat()` method | Separate `LLMClient` service |
| Extensibility | Add class + push to array | Add pipeline file + agents |
| Testing | Hard — all in one file | Easy — agents are pure functions, runners are mockable |

---

## File Structure (Target)

```
src/
├── index.ts                    # CLI entry point
├── config.ts                   # Frozen config from process.env
├── types/
│   ├── index.ts                # Topic, Envelope, Agent, AgentResult, Pipeline, etc.
│   └── events.ts               # Event topic constants
├── utils/
│   ├── index.ts                # Re-export all utilities
│   ├── sleep.ts                # sleep(ms)
│   ├── extractJSON.ts          # extractJSON(raw, agentName)
│   └── stripCodeFence.ts       # stripCodeFence(str)
├── bus/
│   ├── index.ts                # Re-export + createBus()
│   ├── EventBus.ts             # EventBus interface
│   └── MemoryBus.ts            # EventEmitter implementation
├── store/
│   ├── index.ts                # Re-export + createStore()
│   ├── KVStore.ts              # KVStore interface
│   └── MemoryStore.ts          # Map-based implementation
├── agent/
│   ├── index.ts                # Re-export
│   ├── Agent.ts                # Agent interface + AgentResult + AgentContext
│   └── AgentRunner.ts          # The runner — subscribes, retries, stores, publishes
├── llm/
│   ├── index.ts                # Re-export + createLLMClient()
│   ├── LLMClient.ts            # LLMClient interface
│   └── OpenAICompatibleClient.ts # Fetch-based implementation
└── pipelines/
    ├── index.ts                # Re-export all pipelines
    ├── content/
    │   ├── index.ts            # Pipeline definition + re-exports
    │   ├── agents/
    │   │   ├── query-rewriter.ts
    │   │   ├── retriever.ts
    │   │   ├── research.ts
    │   │   ├── planner.ts
    │   │   ├── writer.ts
    │   │   ├── editor.ts
    │   │   ├── seo.ts
    │   │   └── publisher.ts
    │   └── helpers.ts          # serializeDraft, contextFilter, renderMarkdown/HTML, etc.
    └── code-review/
        ├── index.ts            # Pipeline definition + re-exports
        └── agents/
            ├── requirement.ts
            ├── developer.ts
            └── reviewer.ts
```
