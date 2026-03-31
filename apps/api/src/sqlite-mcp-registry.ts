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
import type { McpServerRecord } from './types.js'

export type { McpServerRecord }

type DbMcpServerRow = {
  id: string
  user_id: string
  name: string
  url: string
  created_at: string
  transport: 'remote' | 'stdio' | null
  command: string | null
  args_json: string | null
  env_json: string | null
}

function parseJsonObject(value: string | null): Record<string, string> | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    const entries = Object.entries(parsed).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
    return Object.fromEntries(entries)
  } catch (err) {
    console.warn('[mcp-registry] corrupt env_json in DB:', value, err)
    return undefined
  }
}

function parseJsonStringArray(value: string | null): string[] | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value) as unknown[]
    return parsed.filter((x): x is string => typeof x === 'string')
  } catch (err) {
    console.warn('[mcp-registry] corrupt args_json in DB:', value, err)
    return undefined
  }
}

function toRecord(row: DbMcpServerRow): McpServerRecord {
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    url: row.url,
    created_at: row.created_at,
    transport: row.transport ?? 'remote',
    command: row.command ?? undefined,
    args: parseJsonStringArray(row.args_json),
    env: parseJsonObject(row.env_json),
  }
}

export class SqliteMcpRegistry {
  constructor(private db: DB) {}

  list(userId: string): McpServerRecord[] {
    const rows = this.db.prepare(
      'SELECT id, user_id, name, url, created_at, transport, command, args_json, env_json FROM mcp_servers WHERE user_id = ? ORDER BY name',
    ).all(userId) as DbMcpServerRow[]
    return rows.map(toRecord)
  }

  add(
    userId: string,
    name: string,
    config: string | { command: string; args?: string[]; env?: Record<string, string> },
  ): McpServerRecord {
    const id = randomUUID()
    const now = new Date().toISOString()
    const isRemote = typeof config === 'string'
    const url = isRemote ? config.trim() : ''
    const transport = isRemote ? 'remote' : 'stdio'
    const command = isRemote ? null : config.command.trim()
    const argsJson = isRemote ? null : JSON.stringify(Array.isArray(config.args) ? config.args : [])
    const envJson = isRemote ? null : JSON.stringify(config.env ?? {})
    this.db.prepare(
      'INSERT INTO mcp_servers (id, user_id, name, url, transport, command, args_json, env_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, userId, name.trim(), url, transport, command, argsJson, envJson, now, now)

    writeAuditLog(this.db, {
      user_id: userId,
      action: 'mcp.add',
      resource_type: 'mcp_server',
      resource_id: id,
      detail: name.trim(),
    })

    return toRecord({
      id,
      user_id: userId,
      name: name.trim(),
      url,
      transport,
      command,
      args_json: argsJson,
      env_json: envJson,
      created_at: now,
    })
  }

  upsertShadow(
    userId: string,
    name: string,
    config: string | { command: string; args?: string[]; env?: Record<string, string> },
  ): McpServerRecord {
    const n = name.trim()
    const isRemote = typeof config === 'string'
    const u = isRemote ? config.trim() : ''
    const transport = isRemote ? 'remote' : 'stdio'
    const command = isRemote ? null : config.command.trim()
    const argsJson = isRemote ? null : JSON.stringify(Array.isArray(config.args) ? config.args : [])
    const envJson = isRemote ? null : JSON.stringify(config.env ?? {})
    const now = new Date().toISOString()

    const existing = this.db.prepare(
      'SELECT id, created_at FROM mcp_servers WHERE user_id = ? AND name = ?',
    ).get(userId, n) as { id: string; created_at: string } | undefined

    if (existing) {
      this.db.prepare(
        'UPDATE mcp_servers SET url = ?, transport = ?, command = ?, args_json = ?, env_json = ?, updated_at = ? WHERE id = ?',
      ).run(u, transport, command, argsJson, envJson, now, existing.id)
      return toRecord({
        id: n,
        user_id: userId,
        name: n,
        url: u,
        transport,
        command,
        args_json: argsJson,
        env_json: envJson,
        created_at: existing.created_at,
      })
    }

    this.db.prepare(
      'INSERT INTO mcp_servers (id, user_id, name, url, transport, command, args_json, env_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(n, userId, n, u, transport, command, argsJson, envJson, now, now)

    return toRecord({
      id: n,
      user_id: userId,
      name: n,
      url: u,
      transport,
      command,
      args_json: argsJson,
      env_json: envJson,
      created_at: now,
    })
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
    const localByName = new Map(local.filter((s) => s.transport !== 'stdio').map((s) => [s.name, s.url]))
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
    const rows = this.db.prepare(
      'SELECT id, user_id, name, url, created_at, transport, command, args_json, env_json FROM mcp_servers ORDER BY user_id, name',
    ).all() as DbMcpServerRow[]
    return rows.map(toRecord)
  }
}
