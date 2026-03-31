import { randomUUID } from 'node:crypto'
import type { McpServerRecord } from './types.js'

export type { McpServerRecord }

/** In-memory MCP server registration per user (M2 mock). */
export class McpRegistry {
  private byUser = new Map<string, McpServerRecord[]>()

  list(userId: string): McpServerRecord[] {
    return [...(this.byUser.get(userId) ?? [])]
  }

  add(
    userId: string,
    name: string,
    config: string | { command: string; args?: string[]; env?: Record<string, string> },
  ): McpServerRecord {
    const isRemote = typeof config === 'string'
    const normalizedArgs = !isRemote && Array.isArray(config.args) ? config.args : []
    const normalizedEnv = !isRemote && config.env ? config.env : {}
    const row: McpServerRecord = {
      id: randomUUID(),
      user_id: userId,
      name: name.trim(),
      url: isRemote ? config.trim() : '',
      transport: isRemote ? 'remote' : 'stdio',
      command: isRemote ? undefined : config.command.trim(),
      args: isRemote ? undefined : normalizedArgs,
      env: isRemote ? undefined : normalizedEnv,
      created_at: new Date().toISOString(),
    }
    const list = [...(this.byUser.get(userId) ?? [])]
    list.push(row)
    this.byUser.set(userId, list)
    return row
  }

  /** OpenCode shadow: stable id === name for disconnect + list merge. */
  upsertShadow(
    userId: string,
    name: string,
    config: string | { command: string; args?: string[]; env?: Record<string, string> },
  ): McpServerRecord {
    const n = name.trim()
    const isRemote = typeof config === 'string'
    const u = isRemote ? config.trim() : ''
    const command = isRemote ? undefined : config.command.trim()
    const args = !isRemote && Array.isArray(config.args) ? config.args : []
    const env = !isRemote && config.env ? config.env : {}
    const list = [...(this.byUser.get(userId) ?? [])]
    const idx = list.findIndex((s) => s.name === n)
    const row: McpServerRecord = {
      id: n,
      user_id: userId,
      name: n,
      url: u,
      transport: isRemote ? 'remote' : 'stdio',
      command,
      args: isRemote ? undefined : args,
      env: isRemote ? undefined : env,
      created_at: idx >= 0 ? list[idx]!.created_at : new Date().toISOString(),
    }
    if (idx >= 0) list[idx] = row
    else list.push(row)
    this.byUser.set(userId, list)
    return row
  }

  remove(userId: string, id: string): boolean {
    const list = [...(this.byUser.get(userId) ?? [])]
    const next = list.filter((s) => s.id !== id && s.name !== id)
    if (next.length === list.length) return false
    this.byUser.set(userId, next)
    return true
  }
}
