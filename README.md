# Multi-Agent Pipeline System

A generic, pluggable multi-agent content system built on event-driven architecture. Any pipeline — content creation, data enrichment, code review — can be wired up by defining agents + topic routing. No Redis. No Docker. No external message broker.

## Architecture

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

## Quick Start

```bash
# Install dependencies
npm install

# Build
npm run build

# Run the content creation pipeline
node dist/index.js "LLM models comparison 2025"

# Run the data enrichment pipeline
node dist/index.js --pipeline enrich "Hello world"
```

## Running

| Command | Description |
|---------|-------------|
| `node dist/index.js "topic"` | Content pipeline (default) |
| `node dist/index.js --pipeline enrich "text"` | Data enrichment pipeline |
| `npm run dev` | Run with tsx (hot reload) |

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_BASE_URL` | `http://localhost:8001` | OpenAI-compatible LLM endpoint |
| `LLM_MODEL` | `Qwen3.5-35B` | Model name |
| `SERPAPI_KEY` | `""` | SerpAPI key for web search |
| `MAX_RETRIES` | `2` | LLM call retries per agent step |
| `MAX_REVISIONS` | `2` | Max editor rewrite cycles |
| `OUTPUT_DIR` | `./output` | Where published articles are saved |

## How It Works

### The Pipeline Flow

Each pipeline is a chain of agents connected by topics. Data flows through the system via an event bus:

```
content.request → QueryRewriterAgent → refined.request
refined.request → RetrieverAgent     → context.ready
refined.request → ResearchAgent      → research.done
research.done   → PlannerAgent       → plan.ready
plan.ready      → WriterAgent        → draft.ready
draft.ready     → EditorAgent        → edit.done (or edit.revision ↺)
edit.done       → SEOAgent           → seo.done
seo.done        → PublisherAgent     → published
```

The EditorAgent ↔ WriterAgent forms a feedback loop (max 2 revisions by default).

### The Enrichment Pipeline (no LLM needed)

```
enrich.input → AnalyzerAgent → enrich.analyzed
enrich.analyzed → FormatterAgent → enrich.formatted
enrich.formatted → OutputAgent → enrich.done
```

## Adding a New Pipeline

Adding a pipeline is adding a file — no infrastructure changes needed.

### 1. Create agents as plain objects

```typescript
// src/pipelines/my-pipeline/agents/step1.ts
import { Agent, AgentContext, AgentResult } from "../../../types/index.js";

export const Step1Agent: Agent = {
  name: "Step1Agent",
  inputTopics: ["my.topic.start"],
  outputTopic: "my.topic.done",

  async process(content: Record<string, unknown>, ctx: AgentContext): Promise<AgentResult> {
    // Access shared infrastructure via ctx
    const llm = ctx.llm;      // optional LLM client
    const store = ctx.store;  // KV store
    const bus = ctx.bus;      // event bus

    // Transform data
    const result = { ... };

    // Return patch to store in the KV store
    return { patch: { step1Result: result } };
  },
};
```

### 2. Define the pipeline

```typescript
// src/pipelines/my-pipeline/index.ts
import { Pipeline } from "../../types/index.js";
import { Step1Agent } from "./agents/step1.js";
import { Step2Agent } from "./agents/step2.js";

export const myPipeline: Pipeline = {
  name: "my-pipeline",
  startTopic: "my.topic.start",
  seedFn: (id: string, rawInput: string) => ({
    id,
    rawInput,
    createdAt: new Date().toISOString(),
  }),
  steps: [
    { agent: Step1Agent, inputTopic: "my.topic.start", outputTopic: "my.topic.done" },
    { agent: Step2Agent, inputTopic: "my.topic.done", outputTopic: "my.topic.final" },
  ],
};
```

### 3. Register in the CLI

```typescript
// src/index.ts
const pipelines = {
  content: { pipeline: contentPipeline, label: "Content Creation" },
  enrich: { pipeline: enrichPipeline, label: "Data Enrichment" },
  "my-pipeline": { pipeline: myPipeline, label: "My Pipeline" },
};
```

### 4. Run it

```bash
node dist/index.js --pipeline my-pipeline "input data"
```

## Adding a New Agent to an Existing Pipeline

1. Create the agent file in `src/pipelines/<pipeline>/agents/`
2. Add it to the `steps` array in the pipeline definition
3. The AgentRunner handles everything else: subscription, retry, store, publish

## Agent Contract

Every agent is a plain object implementing:

```typescript
interface Agent {
  name: string;           // Unique name, used in logging
  inputTopics: string[];  // Topics this agent listens on
  outputTopic: string;    // Default topic to publish results to
  process(input, ctx): Promise<AgentResult>;
}

interface AgentContext {
  store: KVStore;         // Key-value store for shared state
  bus: EventBus;          // Event bus for inter-agent communication
  llm?: LLMClient;        // Optional LLM client
  jobId: string;          // Current job ID
  incomingTopic: string;  // Which topic triggered this call
  attempt: number;        // Retry attempt number
}

interface AgentResult {
  patch?: Record<string, unknown>;  // Data to merge into store
  publishTo?: string;               // Override default output topic
}
```

## Key Design Decisions

| Decision | Rationale |
|----------|-----------|
| Agents are plain objects | No inheritance, easy to test, easy to mock |
| Pipeline is declarative data | Adding a pipeline = adding a file |
| EventBus is pluggable | Swap EventEmitter for Redis/NATS later |
| KVStore is pluggable | Swap Map for Redis/SQLite later |
| LLM is optional | Not all agents need LLM access |
| Retry is in the runner | Agents never handle retries |
| Topics are strings | Convention over enforcement |

## File Structure

```
src/
├── index.ts                  # CLI entry point
├── config.ts                 # Typed config from env vars
├── types/
│   └── index.ts              # All shared types (Topic, Envelope, Agent, etc.)
├── utils/
│   ├── sleep.ts              # Promise-based sleep
│   ├── extractJSON.ts        # LLM JSON extractor
│   └── stripCodeFence.ts     # Code fence stripper
├── bus/
│   ├── EventBus.ts           # EventBus interface
│   ├── MemoryBus.ts          # EventEmitter implementation
│   └── index.ts              # Factory: createBus()
├── store/
│   ├── KVStore.ts            # KVStore interface
│   ├── MemoryStore.ts        # Map-based implementation
│   └── index.ts              # Factory: createStore()
├── agent/
│   ├── Agent.ts              # Agent interface (in types)
│   ├── AgentRunner.ts        # The runner — subscribes, retries, stores, publishes
│   └── index.ts              # Factory: createRunner()
├── llm/
│   ├── LLMClient.ts          # LLMClient interface
│   ├── OpenAICompatibleClient.ts # Fetch-based implementation
│   └── index.ts              # Factory: createLLMClient()
├── pipeline/
│   └── PipelineRunner.ts     # Wires pipelines, manages lifecycle
└── pipelines/
    ├── content/              # Content creation pipeline
    │   ├── index.ts          # Pipeline definition
    │   ├── helpers.ts        # Shared helpers (contextFilter, renderMarkdown, etc.)
    │   └── agents/           # 8 agents
    └── enrich/               # Data enrichment pipeline (no LLM)
        ├── index.ts          # Pipeline definition
        └── agents/           # 3 agents
```

## License

MIT
