/**
 * SQLite persistence layer (P1 §7 + §8).
 *
 * Uses better-sqlite3 for synchronous, single-process embedded storage.
 * Schema migrations are auto-applied on open.
 * Log retention: configurable via LOG_RETENTION_DAYS (default 90).
 */

import Database from 'better-sqlite3'
import path from 'node:path'
import { mkdirSync } from 'node:fs'

export type DB = InstanceType<typeof Database>

const MIGRATIONS: string[] = [
  /* v1 — sessions & messages */
  `CREATE TABLE IF NOT EXISTS sessions (
    session_id   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    sandbox_id   TEXT NOT NULL,
    title        TEXT NOT NULL DEFAULT '新会话',
    created_at   TEXT NOT NULL,
    deleted      INTEGER NOT NULL DEFAULT 0,
    opencode_session_id TEXT,
    message_source TEXT DEFAULT 'memory',
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, deleted);

  CREATE TABLE IF NOT EXISTS messages (
    message_id  TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content     TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);`,

  /* v2 — sandbox bindings */
  `CREATE TABLE IF NOT EXISTS sandbox_bindings (
    sandbox_id         TEXT PRIMARY KEY,
    user_id            TEXT NOT NULL UNIQUE,
    status             TEXT NOT NULL,
    opencode_base_url  TEXT,
    opencode_directory TEXT,
    created_at         TEXT NOT NULL,
    last_active_at     TEXT NOT NULL,
    error_message      TEXT,
    provider_type      TEXT DEFAULT 'default'
  );
  CREATE INDEX IF NOT EXISTS idx_sb_user ON sandbox_bindings(user_id);`,

  /* v3 — MCP servers */
  `CREATE TABLE IF NOT EXISTS mcp_servers (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    name        TEXT NOT NULL,
    url         TEXT NOT NULL,
    transport   TEXT NOT NULL DEFAULT 'remote',
    command     TEXT,
    args_json   TEXT,
    env_json    TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_user_name ON mcp_servers(user_id, name);`,

  /* v4 — audit log */
  `CREATE TABLE IF NOT EXISTS audit_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    trace_id      TEXT,
    user_id       TEXT,
    action        TEXT NOT NULL,
    resource_type TEXT,
    resource_id   TEXT,
    detail        TEXT,
    created_at    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_user    ON audit_log(user_id, created_at);`,

  /* v5 — schema version tracker */
  `CREATE TABLE IF NOT EXISTS _meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );`,

  /* v6 — MCP stdio config fields (each column added individually) */
  `SELECT 1`, // placeholder — actual column additions handled in applyMigrationV6
]

/**
 * v6 adds columns one-at-a-time using PRAGMA table_info to skip columns that
 * already exist (SQLite lacks IF NOT EXISTS for ADD COLUMN).
 */
function applyMigrationV6(db: DB): void {
  const existing = new Set(
    (db.pragma('table_info(mcp_servers)') as Array<{ name: string }>).map((c) => c.name),
  )
  const columns: Array<{ name: string; ddl: string }> = [
    { name: 'transport', ddl: "ALTER TABLE mcp_servers ADD COLUMN transport TEXT NOT NULL DEFAULT 'remote'" },
    { name: 'command', ddl: 'ALTER TABLE mcp_servers ADD COLUMN command TEXT' },
    { name: 'args_json', ddl: 'ALTER TABLE mcp_servers ADD COLUMN args_json TEXT' },
    { name: 'env_json', ddl: 'ALTER TABLE mcp_servers ADD COLUMN env_json TEXT' },
  ]
  for (const col of columns) {
    if (existing.has(col.name)) continue
    db.exec(col.ddl)
  }
}

export function openDatabase(filepath: string): DB {
  const dir = path.dirname(filepath)
  mkdirSync(dir, { recursive: true })

  const db = new Database(filepath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  applyMigrations(db)
  return db
}

function applyMigrations(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`)

  const applied = new Set(
    db.prepare('SELECT version FROM _migrations').all().map((r: any) => r.version as number),
  )

  const now = new Date().toISOString()
  const insert = db.prepare('INSERT INTO _migrations (version, applied_at) VALUES (?, ?)')

  const V6_INDEX = 5
  for (let i = 0; i < MIGRATIONS.length; i++) {
    if (applied.has(i)) continue
    db.transaction(() => {
      db.exec(MIGRATIONS[i])
      if (i === V6_INDEX) applyMigrationV6(db)
      insert.run(i, now)
    })()
  }
}

export function retentionDays(): number {
  const v = process.env.LOG_RETENTION_DAYS?.trim()
  return v ? Math.max(1, Number(v) || 90) : 90
}

export function pruneAuditLog(db: DB): number {
  const cutoff = new Date(Date.now() - retentionDays() * 86_400_000).toISOString()
  const info = db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(cutoff)
  return info.changes
}

export function writeAuditLog(
  db: DB,
  entry: {
    trace_id?: string
    user_id?: string
    action: string
    resource_type?: string
    resource_id?: string
    detail?: string
  },
): void {
  db.prepare(
    `INSERT INTO audit_log (trace_id, user_id, action, resource_type, resource_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.trace_id ?? null,
    entry.user_id ?? null,
    entry.action,
    entry.resource_type ?? null,
    entry.resource_id ?? null,
    entry.detail ?? null,
    new Date().toISOString(),
  )
}
