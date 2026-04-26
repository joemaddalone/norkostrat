// ─────────────────────────────────────────────────────────────────────────────
// MEMORY BUS — EventEmitter-based pub/sub (no Redis, no broker)
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter } from "node:events";
import type { EventBus, Envelope, EventHandler, Topic } from "../types/index.js";

const DEDUP_WINDOW_MS = 5_000;
const MAX_DEDUP_ENTRIES = 200;

/**
 * In-memory event bus using Node.js EventEmitter.
 * - Topic-based routing with handler arrays
 * - 5-second dedup window per envelope
 * - setImmediate emission to decouple publish from subscribe
 */
export class MemoryBus implements EventBus {
  private emitter = new EventEmitter();
  private dedup = new Map<string, number>();
  private handlers = new Map<Topic, EventHandler[]>();

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  /** Sliding-window dedup — returns true if the key was seen within the window. */
  private seen(key: string): boolean {
    const now = Date.now();
    if ((this.dedup.get(key) ?? 0) > now - DEDUP_WINDOW_MS) return true;
    this.dedup.set(key, now);
    if (this.dedup.size > MAX_DEDUP_ENTRIES)
      for (const [k, ts] of this.dedup)
        if (ts < now - DEDUP_WINDOW_MS) this.dedup.delete(k);
    return false;
  }

  private async dispatch(topic: Topic, msg: Envelope): Promise<void> {
    if (this.seen(`${msg.id}:${topic}`)) return;
    for (const fn of this.handlers.get(topic) ?? []) {
      try {
        await fn(msg);
      } catch (err) {
        console.error(`[bus] Handler error on ${topic}:`, (err as Error).message);
      }
    }
  }

  subscribe<T>(topic: Topic, handler: EventHandler<T>): void {
    if (!this.handlers.has(topic)) {
      this.handlers.set(topic, []);
      this.emitter.on(topic, (msg: Envelope) => this.dispatch(topic, msg));
    }
    this.handlers.get(topic)?.push(handler as EventHandler);
  }

  async publish<T>(topic: Topic, payload: T, source: string): Promise<void> {
    const id = (payload as { id?: string })?.id ?? "unknown";
    const envelope: Envelope<T> = { id, topic, source, timestamp: new Date().toISOString(), payload };
    setImmediate(() => this.emitter.emit(topic, envelope));
    console.log(`[bus] ✉  ${topic}  (job ${id})  from ${source}`);
  }

  unsubscribe<T = unknown>(topic: Topic, handler: EventHandler<T>): void {
    const list = this.handlers.get(topic);
    if (!list) return;
    const next = list.filter(fn => fn !== handler);
    if (next.length === 0) {
      this.emitter.removeAllListeners(topic);
      this.handlers.delete(topic);
    } else {
      this.handlers.set(topic, next);
    }
  }

  async disconnect(): Promise<void> {
    this.emitter.removeAllListeners();
    this.handlers.clear();
  }
}
