import type { DB } from './database.js'
import type { SsePayload } from './hub.js'

export interface SessionEventBus {
  publish(sessionId: string, payload: SsePayload): void
  subscribe(listener: (sessionId: string, payload: SsePayload) => void): () => void
  close(): void
}

/**
 * Optional cross-instance relay for SessionSseHub.
 * Stores short-lived SSE envelopes in SQLite and polls for remote writes.
 *
 * Design goals:
 * - zero extra infrastructure (reuse existing DB_PATH)
 * - preserve in-process fast path
 * - best-effort relay; events are ephemeral
 */
export class SqliteSessionEventBus implements SessionEventBus {
  private readonly instanceId = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`
  private readonly pollMs: number
  private readonly ttlMs: number
  private readonly listeners = new Set<(sessionId: string, payload: SsePayload) => void>()
  private timer: ReturnType<typeof setInterval> | null = null
  private pruneTicker = 0
  private lastSeenId: number

  constructor(private db: DB, opts?: { pollMs?: number; ttlMs?: number }) {
    this.pollMs = Math.max(50, opts?.pollMs ?? 200)
    this.ttlMs = Math.max(5_000, opts?.ttlMs ?? 60_000)
    this.ensureTable()
    this.lastSeenId = this.currentMaxId()
    this.timer = setInterval(() => this.poll(), this.pollMs)
  }

  publish(sessionId: string, payload: SsePayload): void {
    const payloadJson = JSON.stringify(payload)
    const nowMs = Date.now()
    this.db
      .prepare(
        `INSERT INTO sse_bus_events (instance_id, session_id, payload_json, created_at_ms)
         VALUES (?, ?, ?, ?)`,
      )
      .run(this.instanceId, sessionId, payloadJson, nowMs)
  }

  subscribe(listener: (sessionId: string, payload: SsePayload) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.listeners.clear()
  }

  private ensureTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sse_bus_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sse_bus_events_created ON sse_bus_events(created_at_ms);
    `)
  }

  private currentMaxId(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM sse_bus_events').get() as { id?: number }
    return Number(row.id ?? 0)
  }

  private poll(): void {
    const rows = this.db
      .prepare(
        `SELECT id, instance_id, session_id, payload_json
         FROM sse_bus_events
         WHERE id > ?
         ORDER BY id ASC
         LIMIT 500`,
      )
      .all(this.lastSeenId) as Array<{
      id: number
      instance_id: string
      session_id: string
      payload_json: string
    }>

    for (const row of rows) {
      this.lastSeenId = Math.max(this.lastSeenId, row.id)
      if (row.instance_id === this.instanceId) continue
      let payload: SsePayload | null = null
      try {
        payload = JSON.parse(row.payload_json) as SsePayload
      } catch {
        payload = null
      }
      if (!payload) continue
      for (const listener of this.listeners) {
        listener(row.session_id, payload)
      }
    }

    // Prune infrequently to reduce write amplification.
    this.pruneTicker += 1
    if (this.pruneTicker % Math.ceil(10_000 / this.pollMs) === 0) {
      const cutoff = Date.now() - this.ttlMs
      this.db.prepare('DELETE FROM sse_bus_events WHERE created_at_ms < ?').run(cutoff)
    }
  }
}
