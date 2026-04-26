# byop — Multi-Node Pipeline System

A generic, pluggable multi-node pipeline system built on event-driven architecture. Define nodes as plain objects, wire them with topics, and run declarative pipelines. No Redis. No Docker. No external message broker.

BYOP — Bring Your Own Pipeline.

## Getting Started

```bash
npm install byop
```

```typescript
import { PipelineRunner, createBus, createStore, type Pipeline, type Node } from "byop";

// 1. Define your nodes
const uppercaseNode: Node<string, string> = {
  name: "uppercase",
  inputTopics: ["input"],
  outputTopic: "uppercase.done",
  async process(input) {
    return { patch: { result: input.toUpperCase() } };
  },
};

const logNode: Node<Record<string, unknown>, void> = {
  name: "log",
  inputTopics: ["uppercase.done"],
  outputTopic: "pipeline.done",
  async process(content) {
    console.log("Result:", (content as any).result);
    return {};
  },
};

// 2. Define your pipeline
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

```typescript
import { Node, NodeContext, NodeResult } from "byop";

const myNode: Node = {
  name: "myNode",
  inputTopics: ["my.topic.start"],
  outputTopic: "my.topic.done",
  async process(content: Record<string, unknown>, ctx: NodeContext): Promise<NodeResult> {
    const store = ctx.store;  // KV store
    const bus = ctx.bus;      // event bus
    return { patch: { result: "done" } };
  },
};
```

## Node Contract

Every node is a plain object implementing:

```typescript
interface Node {
  name: string;
  inputTopics: string[];
  outputTopic: string;
  process(input, ctx): Promise<NodeResult>;
}

interface NodeContext {
  store: KVStore;
  bus: EventBus;
  jobId: string;
  incomingTopic: string;
  attempt: number;
}

interface NodeResult {
  patch?: Record<string, unknown>;
  publishTo?: string;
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
| `Node` | interface | Node contract (name, inputTopics, outputTopic, process) |
| `NodeContext` | interface | Context passed to node.process() |
| `NodeResult` | interface | Return value from node.process() |
| `config` | object | Fallback defaults |



## License

MIT
