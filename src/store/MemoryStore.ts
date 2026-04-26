// ─────────────────────────────────────────────────────────────────────────────
// MEMORY STORE — Map-based key/value store (no Redis)
// ─────────────────────────────────────────────────────────────────────────────

import { KVStore } from "../types/index.js";

/**
 * In-memory key-value store using a Map.
 * - `update` does a shallow merge and auto-adds `updatedAt`
 * - `append` merges existing array with new items
 * - All operations return Promises for interchangeable implementations
 */
export class MemoryStore implements KVStore {
  private db = new Map<string, Record<string, unknown>>();

  get<T = Record<string, unknown>>(id: string): Promise<T | null> {
    const record = this.db.get(id);
    return Promise.resolve((record ?? null) as T | null);
  }

  getField<T = unknown>(id: string, field: string): Promise<T | undefined> {
    const record = this.db.get(id);
    return Promise.resolve(record?.[field] as T | undefined);
  }

  set(id: string, data: Record<string, unknown>): Promise<void> {
    this.db.set(id, { ...data });
    return Promise.resolve();
  }

  async update(id: string, patch: Record<string, unknown>): Promise<void> {
    const existing = this.db.get(id) ?? {};
    const merged = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.db.set(id, merged);
  }

  async append(id: string, field: string, items: unknown[]): Promise<void> {
    const existing = this.db.get(id) ?? {};
    const arr = (existing[field] as unknown[] | undefined) ?? [];
    await this.update(id, { [field]: [...arr, ...items] });
  }

  async disconnect(): Promise<void> {
    this.db.clear();
  }
}
