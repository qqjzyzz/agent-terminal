import { randomUUID } from 'node:crypto'

export interface McpServerRecord {
  id: string
  user_id: string
  name: string
  url: string
  created_at: string
}

/** In-memory MCP server registration per user (M2 mock). */
export class McpRegistry {
  private byUser = new Map<string, McpServerRecord[]>()

  list(userId: string): McpServerRecord[] {
    return [...(this.byUser.get(userId) ?? [])]
  }

  add(userId: string, name: string, url: string): McpServerRecord {
    const row: McpServerRecord = {
      id: randomUUID(),
      user_id: userId,
      name: name.trim(),
      url: url.trim(),
      created_at: new Date().toISOString(),
    }
    const list = [...(this.byUser.get(userId) ?? [])]
    list.push(row)
    this.byUser.set(userId, list)
    return row
  }

  remove(userId: string, id: string): boolean {
    const list = [...(this.byUser.get(userId) ?? [])]
    const next = list.filter((s) => s.id !== id)
    if (next.length === list.length) return false
    this.byUser.set(userId, next)
    return true
  }
}
