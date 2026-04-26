// ─────────────────────────────────────────────────────────────────────────────
// MEMORY BUS — EventEmitter-based pub/sub (no Redis, no broker)
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter } from "node:events";
import type { EventBus, Envelope, EventHandler, Topic } from "../types/index.js";

const DEDUP_WINDOW_MS = 5_000;
const MAX_DEDUP_ENTRIES = 200;

/**
 * Sliding-window deduplication map.
 * Prevents the same envelope from being processed twice within the window.
 */
function createDedupMap() {
  const map = new Map<string, number>();

  return {
    seen(key: string): boolean {
      const now = Date.now();
      const lastSeen = map.get(key);
      if (lastSeen !== undefined && now - lastSeen < DEDUP_WINDOW_MS) {
        return true;
      }
      map.set(key, now);
      // Prune old entries to prevent unbounded growth
      if (map.size > MAX_DEDUP_ENTRIES) {
        const cutoff = now - DEDUP_WINDOW_MS;
        for (const [k, ts] of map) {
          if (ts < cutoff) map.delete(k);
        }
      }
      return false;
    },
  };
}

/**
 * In-memory event bus using Node.js EventEmitter.
 * - Topic-based routing with handler arrays
 * - 5-second dedup window per envelope
 * - setImmediate emission to decouple publish from subscribe
 */
export class MemoryBus implements EventBus {
  private emitter: EventEmitter;
  private dedup: ReturnType<typeof createDedupMap>;
  private handlers: Map<Topic, EventHandler[]>;

  constructor() {
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(50);
    this.dedup = createDedupMap();
    this.handlers = new Map();
  }

  subscribe<T>(topic: Topic, handler: EventHandler<T>): void {
    if (!this.handlers.has(topic)) {
      this.handlers.set(topic, []);
      // First subscriber for this topic registers the emitter listener
      this.emitter.on(topic, async (msg: Envelope) => {
        const key = `${msg.id}:${topic}`;
        if (this.dedup.seen(key)) return;
        const topicHandlers = this.handlers.get(topic) || [];
        for (const fn of topicHandlers) {
          try {
            await fn(msg);
          } catch (err) {
            console.error(`[bus] Handler error on ${topic}:`, (err as Error).message);
          }
        }
      });
    }
    this.handlers.get(topic)!.push(handler as EventHandler);
  }

  async publish<T>(topic: Topic, payload: T, source: string): Promise<void> {
    const envelope: Envelope<T> = {
      id: (payload as { id?: string })?.id ?? "unknown",
      topic,
      source,
      timestamp: new Date().toISOString(),
      payload,
    };
    // Decouple emission from the call site
    setImmediate(() => this.emitter.emit(topic, envelope));
    console.log(`[bus] ✉  ${topic}  (job ${(payload as { id?: string })?.id})  from ${source}`);
  }

  unsubscribe(topic: Topic, handler: EventHandler): void {
    const list = this.handlers.get(topic);
    if (list) {
      const idx = list.indexOf(handler as EventHandler);
      if (idx !== -1) list.splice(idx, 1);
      // If no handlers left, remove the emitter listener
      if (list.length === 0) {
        this.emitter.removeAllListeners(topic);
        this.handlers.delete(topic);
      }
    }
  }

  async disconnect(): Promise<void> {
    this.emitter.removeAllListeners();
    this.handlers.clear();
  }
}
