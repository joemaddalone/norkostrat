// ─────────────────────────────────────────────────────────────────────────────
// SHARED TYPES — Core types used across the pipeline system
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A topic identifier. Convention-based strings like "content.request",
 * "code.review.done", etc. No runtime validation — agents agree on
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
  get<T = Record<string, unknown>>(id: string): Promise<T | null>;
  /** Retrieve a single field from a record */
  getField<T = unknown>(id: string, field: string): Promise<T | undefined>;
  /** Set a full record (replaces existing) */
  set(id: string, data: Record<string, unknown>): Promise<void>;
  /** Shallow-merge a patch into an existing record */
  update(id: string, patch: Record<string, unknown>): Promise<void>;
  /** Append items to an array field */
  append(id: string, field: string, items: unknown[]): Promise<void>;
  /** Cleanup resources */
  disconnect(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENT BUS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handler function type for event subscribers.
 */
export type EventHandler<T = unknown> = (envelope: Envelope<T>) => Promise<void>;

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
  unsubscribe(topic: Topic, handler: EventHandler): void;
  /** Cleanup resources */
  disconnect(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// AGENT CONTRACT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Context passed to every agent's process() method.
 * Provides access to shared infrastructure and message metadata.
 */
export interface AgentContext {
  store: KVStore;
  bus: EventBus;
  llm?: LLMClient; // optional — not all agents need LLM access
  jobId: string;
  incomingTopic: Topic;
  attempt: number;
}

/**
 * Result returned by an agent's process() method.
 * - patch: data to merge into the store (optional — if omitted,
 *   the return value itself is used as the patch)
 * - publishTo: override the default output topic (optional)
 * - data: the return value (for internal use, not stored)
 */
export interface AgentResult<T = unknown> {
  patch?: Record<string, unknown>;
  publishTo?: Topic;
  data?: T;
}

/**
 * Agent interface — plain objects implement this. No inheritance.
 * TInput: shape of data passed to process() (from store)
 * TOutput: shape of data returned by process()
 */
export interface Agent<TInput = unknown, TOutput = unknown> {
  /** Unique agent name, used in logging */
  name: string;
  /** Topics this agent listens on */
  inputTopics: Topic[];
  /** Default topic to publish results to */
  outputTopic: Topic;
  /**
   * Process input data and return a result.
   * @param input - The full store record for this job
   * @param ctx - Agent context (store, bus, metadata)
   */
  process(input: TInput, ctx: AgentContext): Promise<AgentResult<TOutput>>;
}

// ─────────────────────────────────────────────────────────────────────────────
// LLM CLIENT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Options for LLM chat requests.
 */
export interface ChatOptions {
  maxTokens?: number;
  json?: boolean;
  timeoutMs?: number;
}

/**
 * LLM client interface. Agents receive this via AgentContext
 * to make LLM calls without knowing the implementation details.
 */
export interface LLMClient {
  /** Send a chat request, return raw text response */
  chat(systemPrompt: string, userPrompt: string, opts?: ChatOptions): Promise<string>;
  /** Send a chat request, return parsed JSON response */
  chatJSON(systemPrompt: string, userPrompt: string, opts?: ChatOptions): Promise<unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// PIPELINE DEFINITION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A single step in a pipeline — maps an agent to an input/output topic pair.
 */
export interface PipelineStep {
  /** The agent instance for this step */
  agent: Agent;
  /** Topic this step reads from */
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
}
