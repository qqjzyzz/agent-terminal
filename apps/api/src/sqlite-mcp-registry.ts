/**
 * SQLite-backed MCP server registry (P1 §8).
 *
 * Persists MCP server registrations per user. Provides the same API as the
 * in-memory McpRegistry so it can be used as a drop-in replacement.
 * Also adds consistency verification with sandbox-side MCP config.
 */

import { randomUUID } from 'node:crypto'
import type { DB } from './database.js'
import { writeAuditLog } from './database.js'

export interface McpServerRecord {
  id: string
  user_id: string
  name: string
  url: string
  created_at: string
}

export class SqliteMcpRegistry {
  constructor(private db: DB) {}

  list(userId: string): McpServerRecord[] {
    return this.db.prepare(
      'SELECT id, user_id, name, url, created_at FROM mcp_servers WHERE user_id = ? ORDER BY name',
    ).all(userId) as McpServerRecord[]
  }

  add(userId: string, name: string, url: string): McpServerRecord {
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db.prepare(
      'INSERT INTO mcp_servers (id, user_id, name, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, userId, name.trim(), url.trim(), now, now)

    writeAuditLog(this.db, {
      user_id: userId,
      action: 'mcp.add',
      resource_type: 'mcp_server',
      resource_id: id,
      detail: name.trim(),
    })

    return { id, user_id: userId, name: name.trim(), url: url.trim(), created_at: now }
  }

  upsertShadow(userId: string, name: string, url: string): McpServerRecord {
    const n = name.trim()
    const u = url.trim()
    const now = new Date().toISOString()

    const existing = this.db.prepare(
      'SELECT id, created_at FROM mcp_servers WHERE user_id = ? AND name = ?',
    ).get(userId, n) as { id: string; created_at: string } | undefined

    if (existing) {
      this.db.prepare(
        'UPDATE mcp_servers SET url = ?, updated_at = ? WHERE id = ?',
      ).run(u, now, existing.id)
      return { id: n, user_id: userId, name: n, url: u, created_at: existing.created_at }
    }

    this.db.prepare(
      'INSERT INTO mcp_servers (id, user_id, name, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(n, userId, n, u, now, now)

    return { id: n, user_id: userId, name: n, url: u, created_at: now }
  }

  remove(userId: string, id: string): boolean {
    const info = this.db.prepare(
      'DELETE FROM mcp_servers WHERE user_id = ? AND (id = ? OR name = ?)',
    ).run(userId, id, id)

    if (info.changes > 0) {
      writeAuditLog(this.db, {
        user_id: userId,
        action: 'mcp.remove',
        resource_type: 'mcp_server',
        resource_id: id,
      })
    }
    return info.changes > 0
  }

  /**
   * Verify consistency between local MCP registry and sandbox-side config.
   * Returns mismatches that need attention.
   */
  checkConsistency(
    userId: string,
    sandboxServers: { name: string; url: string }[],
  ): { missing_local: string[]; missing_sandbox: string[]; url_mismatch: string[] } {
    const local = this.list(userId)
    const localByName = new Map(local.map((s) => [s.name, s.url]))
    const sandboxByName = new Map(sandboxServers.map((s) => [s.name, s.url]))

    const missing_local: string[] = []
    const missing_sandbox: string[] = []
    const url_mismatch: string[] = []

    for (const [name] of sandboxByName) {
      if (!localByName.has(name)) missing_local.push(name)
    }
    for (const [name] of localByName) {
      if (!sandboxByName.has(name)) missing_sandbox.push(name)
    }
    for (const [name, url] of localByName) {
      const sandboxUrl = sandboxByName.get(name)
      if (sandboxUrl && sandboxUrl !== url) url_mismatch.push(name)
    }

    return { missing_local, missing_sandbox, url_mismatch }
  }

  listAll(): McpServerRecord[] {
    return this.db.prepare(
      'SELECT id, user_id, name, url, created_at FROM mcp_servers ORDER BY user_id, name',
    ).all() as McpServerRecord[]
  }
}
