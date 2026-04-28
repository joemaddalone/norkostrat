// ─────────────────────────────────────────────────────────────────────────────
// SHARED TYPES — Core types used across the pipeline system
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A topic identifier. Convention-based strings like "content.request",
 * "code.review.done", etc. No runtime validation — nodes agree on
 * topic names by convention.
 */
export type Topic = string;

// ─────────────────────────────────────────────────────────────────────────────
// MESSAGE ENVELOPE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Wraps every message passed through the EventBus.
 * Generic payload allows typed data per-topic.
 */
export interface Envelope<T = unknown> {
  id: string;
  topic: Topic;
  source: string;
  timestamp: string;
  payload: T;
}

// ─────────────────────────────────────────────────────────────────────────────
// KEY-VALUE STORE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generic key-value store interface. Implementations can be in-memory,
 * Redis-backed, SQLite, etc. All methods return Promises for
 * interchangeable implementations.
 */
export interface KVStore {
  /** Retrieve a full record by ID, or null if not found */
  get<T = Record<string, unknown>>(id: string): T | null;
  /** Retrieve a single field from a record */
  getField<T = unknown>(id: string, field: string): T | undefined;
  /** Set a full record (replaces existing) */
  set(id: string, data: Record<string, unknown>): void;
  /** Shallow-merge a patch into an existing record */
  update(id: string, patch: Record<string, unknown>): void;
  /** Append items to an array field */
  append(id: string, field: string, items: unknown[]): void;
  /** Cleanup resources */
  disconnect(): void;
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENT BUS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handler function type for event subscribers.
 */
export type EventHandler<T = unknown> = (envelope: Envelope<T>) => Promise<void> | void;

/**
 * Generic event bus interface. Implementations can be in-memory
 * (EventEmitter), Redis pub/sub, NATS, etc.
 */
export interface EventBus {
  /**
   * Subscribe to a topic. The handler receives every envelope published
   * to that topic (after deduplication).
   */
  subscribe<T>(topic: Topic, handler: EventHandler<T>): void;
  /**
   * Publish a payload to a topic. The envelope is auto-wrapped with
   * id, timestamp, and source.
   */
  publish<T>(topic: Topic, payload: T, source: string): Promise<void>;
  /**
   * Unsubscribe a specific handler from a topic.
   */
  unsubscribe<T = unknown>(topic: Topic, handler: EventHandler<T>): void;
  /** Cleanup resources */
  disconnect(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// AGENT CONTRACT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Context passed to every node's process() method.
 * Provides access to shared infrastructure and message metadata.
 */
export interface NodeContext {
  store: KVStore;
  bus: EventBus;
  jobId: string;
  incomingTopic: Topic;
  attempt: number;
  /** The full store record for this job, pre-fetched by the runner. */
  record: Record<string, unknown>;
}

/**
 * Result returned by a node's process() method.
 * - patch: data to merge into the store (optional — if omitted,
 *   the return value itself is used as the patch)
 * - nextTopic: dynamically choose the output topic at runtime (overrides outputTopic)
 * - data: the return value (for internal use, not stored)
 */
export interface NodeResult<T = unknown> {
  patch?: Record<string, unknown>;
  /** Dynamically choose the output topic at runtime. Overrides the step's outputTopic. */
  nextTopic?: Topic;
  data?: T;
}

/**
 * Node interface — plain objects implement this. No inheritance.
 * Nodes are topic-agnostic; the pipeline wires them to topics.
 * TInput: shape of data passed to process() (from store)
 * TOutput: shape of data returned by process()
 */
export interface Node<TInput = unknown, TOutput = unknown> {
  /** Unique node name, used in logging */
  name: string;
  /**
   * Topics this node listens on. When provided, the runner subscribes
   * the same node to all of them (useful for nodes that receive from
   * multiple sources, e.g. a generate node that accepts both
   * "promptZero.done" and "promptWriter.done").
   * Falls back to the step's inputTopic when omitted.
   */
  inputTopics?: Topic[];
  /**
   * Process input data and return a result.
   * @param input - The full store record for this job
   * @param ctx - Node context (store, bus, metadata)
   */
  process(input: TInput, ctx: NodeContext): Promise<NodeResult<TOutput>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// PIPELINE DEFINITION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single step in a pipeline — maps a node to an input/output topic pair.
 */
export interface PipelineStep {
  /** The node instance for this step */
  node: Node;
  /** Topic this step reads from (used as outputTopic fallback for multi-topic nodes) */
  inputTopic: Topic;
  /** Topic this step writes to */
  outputTopic: Topic;
}

/**
 * Seed function — creates the initial store record when a job starts.
 * Receives the job ID and the raw topic string.
 */
export type SeedFn = (id: string, topic: string) => Record<string, unknown>;

/**
 * Pipeline-level configuration. Provided by the pipeline author.
 * The runner falls back to config.ts defaults when not specified.
 */
export interface PipelineConfig {
  /** Max retry attempts per node step */
  maxRetries?: number;
  /** Base delay for exponential backoff (ms) */
  retryBaseMs?: number;
  /** Output directory for published results */
  outputDir?: string;
  /** Pipeline timeout in milliseconds */
  pipelineTimeoutMs?: number;
}

/**
 * Full pipeline definition. Declarative — adding a pipeline means
 * adding a file with this shape, not changing infrastructure code.
 */
export interface Pipeline {
  /** Human-readable pipeline name */
  name: string;
  /** Ordered list of steps */
  steps: PipelineStep[];
  /** Topic where the first job is injected */
  startTopic: Topic;
  /** Function to seed the store with initial data */
  seedFn: SeedFn;
  /** Pipeline-level configuration (optional — falls back to defaults) */
  config?: PipelineConfig;
}
