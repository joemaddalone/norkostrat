# NORKOSTRAT — Node Orchestration Engine

A generic, pluggable multi-node pipeline system built on event-driven architecture. Define nodes as plain objects, wire them with topics, and run declarative pipelines. No Redis. No Docker. No external message broker.

## Getting Started

```bash
npm install norkostrat
```

```typescript
import { PipelineRunner, createBus, createStore, type Pipeline, type Node } from "norkostrat";

// 1. Define your nodes (topic-agnostic — no inputTopics or outputTopic)
const uppercaseNode: Node<string, string> = {
  name: "uppercase",
  async process(input) {
    return { patch: { result: input.toUpperCase() } };
  },
};

const logNode: Node<Record<string, unknown>, void> = {
  name: "log",
  async process(content) {
    console.log("Result:", (content as any).result);
    return {};
  },
};

// 2. Define your pipeline — topics are wired here
const pipeline: Pipeline = {
  name: "example",
  startTopic: "input",
  seedFn: (id, input) => ({ id, input }),
  steps: [
    { node: uppercaseNode, inputTopic: "input", outputTopic: "uppercase.done" },
    { node: logNode, inputTopic: "uppercase.done", outputTopic: "pipeline.done" },
  ],
};

// 3. Run it
const bus = createBus();
const store = createStore();
const runner = new PipelineRunner(pipeline, bus, store);

await runner.start();
await runner.submitJob("hello world");
```

## How It Works

Each pipeline is a chain of nodes connected by topics. Data flows through the system via an event bus:

```
input → uppercaseNode → uppercase.done → logNode → pipeline.done
```

Nodes process data, update the shared store, and publish results to the next topic — forming a directed acyclic graph.

## Adding a Node

Nodes are plain, topic-agnostic objects. The pipeline definition wires them to topics.

```typescript
import { Node, NodeContext, NodeResult } from "norkostrat";

const myNode: Node = {
  name: "myNode",
  async process(content: Record<string, unknown>, ctx: NodeContext): Promise<NodeResult> {
    const store = ctx.store;  // KV store
    const bus = ctx.bus;      // event bus
    const topic = ctx.incomingTopic; // which topic triggered this
    return { patch: { result: "done" } };
  },
};
```

## Node Contract

Nodes are topic-agnostic — they have no knowledge of which topics they're connected to. Wiring is defined entirely in the pipeline:

```typescript
interface Node {
  name: string;
  process(input, ctx): Promise<NodeResult>;
}

interface NodeContext {
  store: KVStore;
  bus: EventBus;
  jobId: string;
  incomingTopic: string;  // the topic that triggered this node
  attempt: number;
}

interface NodeResult {
  patch?: Record<string, unknown>;
  publishTo?: string;     // override the pipeline's outputTopic
}

interface PipelineStep {
  node: Node;
  inputTopic: string;     // topic this step reads from
  outputTopic: string;    // topic this step writes to
}
```

## Configuration

Pipeline config is defined per-pipeline. The runner falls back to `config` defaults when not specified:

```typescript
const pipeline: Pipeline = {
  name: "my-pipeline",
  config: {
    maxRetries: 3,
    retryBaseMs: 500,
    outputDir: "./results",
    pipelineTimeoutMs: 30 * 60 * 1000,
  },
  // ...
};
```

Fallback defaults:

| Property | Default |
|----------|---------|
| `maxRetries` | `2` |
| `retryBaseMs` | `800` |
| `outputDir` | `"./output"` |
| `pipelineTimeoutMs` | `1200000` (20 min) |

## API Reference

| Export | Type | Description |
|--------|------|-------------|
| `createBus()` | function | Create an in-memory event bus |
| `createStore()` | function | Create an in-memory key-value store |
| `PipelineRunner` | class | Wire a pipeline definition to bus/store, manage lifecycle |
| `Pipeline` | interface | Pipeline definition (name, steps, startTopic, seedFn, config) |
| `PipelineConfig` | interface | Pipeline-level settings (maxRetries, retryBaseMs, etc.) |
| `Node` | interface | Node contract (name, process) — topics are defined in the pipeline |
| `NodeContext` | interface | Context passed to node.process() |
| `NodeResult` | interface | Return value from node.process() |
| `config` | object | Fallback defaults |



## License

MIT
