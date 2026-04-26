// ─────────────────────────────────────────────────────────────────────────────
// MEMORY STORE — Map-based key/value store (no Redis)
// ─────────────────────────────────────────────────────────────────────────────

import type { KVStore } from "../types/index.js";

/**
 * In-memory key-value store using a Map.
 * - `update` does a shallow merge and auto-adds `updatedAt`
 * - `append` merges existing array with new items
 * - All operations return Promises for interchangeable implementations
 */
export class MemoryStore implements KVStore {
  private db = new Map<string, Record<string, unknown>>();

  get<T = Record<string, unknown>>(id: string): T | null {
    const record = this.db.get(id);
    return (record ?? null) as T | null;
  }

  getField<T = unknown>(id: string, field: string): T | undefined {
    const record = this.db.get(id);
    return record?.[field] as T | undefined;
  }

  set(id: string, data: Record<string, unknown>): void {
    this.db.set(id, { ...data });
  }

  update(id: string, patch: Record<string, unknown>): void {
    const existing = this.db.get(id) ?? {};
    const merged = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.db.set(id, merged);
  }

  append(id: string, field: string, items: unknown[]): void {
    const existing = this.db.get(id) ?? {};
    const arr = (existing[field] as unknown[] | undefined) ?? [];
    this.update(id, { [field]: [...arr, ...items] });
  }

  disconnect(): void {
    this.db.clear();
  }
}
