import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openDatabase, pruneAuditLog, writeAuditLog, retentionDays, type DB } from './database.js'

function tmpDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-test-'))
  return path.join(dir, 'test.db')
}

describe('database', () => {
  let db: DB
  let dbPath: string

  afterEach(() => {
    try { db?.close() } catch {}
    try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }) } catch {}
    vi.unstubAllEnvs()
  })

  it('opens database and applies migrations', () => {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)

    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all() as { name: string }[]
    const names = tables.map((t) => t.name)

    expect(names).toContain('sessions')
    expect(names).toContain('messages')
    expect(names).toContain('sandbox_bindings')
    expect(names).toContain('mcp_servers')
    expect(names).toContain('audit_log')
    expect(names).toContain('_migrations')
  })

  it('re-opens without re-running migrations', () => {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)
    db.close()

    db = openDatabase(dbPath)
    const count = db.prepare('SELECT COUNT(*) as c FROM _migrations').get() as { c: number }
    expect(count.c).toBeGreaterThan(0)
  })

  it('writeAuditLog inserts a row', () => {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)

    writeAuditLog(db, {
      trace_id: 'tr-1',
      user_id: 'u1',
      action: 'test.action',
      resource_type: 'test',
      resource_id: 'r1',
      detail: 'test detail',
    })

    const rows = db.prepare('SELECT * FROM audit_log').all() as any[]
    expect(rows).toHaveLength(1)
    expect(rows[0].action).toBe('test.action')
    expect(rows[0].trace_id).toBe('tr-1')
  })

  it('pruneAuditLog removes old entries', () => {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)

    const old = new Date(Date.now() - 200 * 86_400_000).toISOString()
    db.prepare(
      'INSERT INTO audit_log (trace_id, user_id, action, created_at) VALUES (?, ?, ?, ?)',
    ).run('old', 'u1', 'old.action', old)

    writeAuditLog(db, { action: 'recent.action' })

    const pruned = pruneAuditLog(db)
    expect(pruned).toBe(1)

    const remaining = db.prepare('SELECT COUNT(*) as c FROM audit_log').get() as { c: number }
    expect(remaining.c).toBe(1)
  })

  it('retentionDays defaults to 90', () => {
    expect(retentionDays()).toBe(90)
  })

  it('retentionDays reads LOG_RETENTION_DAYS', () => {
    vi.stubEnv('LOG_RETENTION_DAYS', '30')
    expect(retentionDays()).toBe(30)
  })
})
