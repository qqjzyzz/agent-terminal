/**
 * SQLite-backed SessionStore (P1 §7).
 *
 * Drop-in replacement for the in-memory SessionStore with full relational
 * persistence for sessions, messages, and sandbox bindings.
 * Retains the same public API so existing app.ts routes need no changes.
 */

import { randomUUID } from 'node:crypto'
import type { DB } from './database.js'
import { writeAuditLog } from './database.js'
import type { SandboxManager } from './sandbox-binding.js'

export type MessageRole = 'user' | 'assistant'

export interface Message {
  message_id: string
  session_id: string
  role: MessageRole
  content: string
  created_at: string
}

export type MessageSource = 'memory' | 'opencode'

export interface Session {
  session_id: string
  user_id: string
  sandbox_id: string
  title: string
  created_at: string
  deleted: boolean
  opencode_session_id?: string
  message_source?: MessageSource
}

export class SqliteSessionStore {
  private sandboxManager: SandboxManager | null = null

  constructor(private db: DB) {}

  setSandboxManager(mgr: SandboxManager): void {
    this.sandboxManager = mgr
  }

  async hydrate(): Promise<void> {
    // SQLite is already persistent; nothing to hydrate.
  }

  async sandboxForUser(userId: string): Promise<string> {
    if (this.sandboxManager) {
      const binding = await this.sandboxManager.sandboxForUser(userId)
      return binding.sandbox_id
    }
    return `sandbox-${userId}`
  }

  async createSession(userId: string, title?: string): Promise<Session> {
    const sandbox_id = await this.sandboxForUser(userId)
    const now = new Date().toISOString()
    const session: Session = {
      session_id: randomUUID(),
      user_id: userId,
      sandbox_id,
      title: title?.trim() || '新会话',
      created_at: now,
      deleted: false,
      message_source: 'memory',
    }
    this.db.prepare(
      `INSERT INTO sessions (session_id, user_id, sandbox_id, title, created_at, deleted, message_source, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(session.session_id, userId, sandbox_id, session.title, now, 'memory', now)

    writeAuditLog(this.db, {
      user_id: userId,
      action: 'session.create',
      resource_type: 'session',
      resource_id: session.session_id,
    })

    return session
  }

  async createOcSession(
    userId: string,
    title: string,
    opencodeId: string,
    createdMs?: number,
    terminalSessionId?: string,
  ): Promise<Session> {
    const sandbox_id = await this.sandboxForUser(userId)
    const now = new Date(createdMs ?? Date.now()).toISOString()
    const updatedAt = new Date().toISOString()
    const sessionId = terminalSessionId?.trim() || opencodeId
    const session: Session = {
      session_id: sessionId,
      user_id: userId,
      sandbox_id,
      title: title?.trim() || '新会话',
      created_at: now,
      deleted: false,
      opencode_session_id: opencodeId,
      message_source: 'opencode',
    }
    this.db.prepare(
      `INSERT OR REPLACE INTO sessions
       (session_id, user_id, sandbox_id, title, created_at, deleted, opencode_session_id, message_source, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(sessionId, userId, sandbox_id, session.title, now, opencodeId, 'opencode', updatedAt)

    writeAuditLog(this.db, {
      user_id: userId,
      action: 'session.create_oc',
      resource_type: 'session',
        resource_id: sessionId,
    })

    return session
  }

  listSessions(userId: string): Session[] {
    const rows = this.db.prepare(
      'SELECT * FROM sessions WHERE user_id = ? AND deleted = 0 ORDER BY created_at DESC',
    ).all(userId) as any[]
    return rows.map(rowToSession)
  }

  getSession(sessionId: string, userId: string): Session | undefined {
    const row = this.db.prepare(
      'SELECT * FROM sessions WHERE session_id = ? AND user_id = ? AND deleted = 0',
    ).get(sessionId, userId) as any
    return row ? rowToSession(row) : undefined
  }

  isOpencodeMessages(session: Session): boolean {
    return session.message_source === 'opencode'
  }

  softDeleteSession(sessionId: string, userId: string): boolean {
    const info = this.db.prepare(
      'UPDATE sessions SET deleted = 1, updated_at = ? WHERE session_id = ? AND user_id = ?',
    ).run(new Date().toISOString(), sessionId, userId)

    if (info.changes > 0) {
      writeAuditLog(this.db, {
        user_id: userId,
        action: 'session.delete',
        resource_type: 'session',
        resource_id: sessionId,
      })
    }
    return info.changes > 0
  }

  updateSessionTitle(sessionId: string, userId: string, title: string): boolean {
    const info = this.db.prepare(
      'UPDATE sessions SET title = ?, updated_at = ? WHERE session_id = ? AND user_id = ? AND deleted = 0',
    ).run(title, new Date().toISOString(), sessionId, userId)
    return info.changes > 0
  }

  setOpencodeSessionId(sessionId: string, userId: string, opencodeSessionId: string): void {
    this.db.prepare(
      'UPDATE sessions SET opencode_session_id = ?, updated_at = ? WHERE session_id = ? AND user_id = ? AND deleted = 0',
    ).run(opencodeSessionId, new Date().toISOString(), sessionId, userId)
  }

  appendMessage(sessionId: string, role: MessageRole, content: string): Message {
    const now = new Date().toISOString()
    const m: Message = {
      message_id: randomUUID(),
      session_id: sessionId,
      role,
      content,
      created_at: now,
    }
    this.db.prepare(
      'INSERT INTO messages (message_id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(m.message_id, sessionId, role, content, now)
    return m
  }

  getMessages(sessionId: string): Message[] {
    const rows = this.db.prepare(
      'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC',
    ).all(sessionId) as any[]
    return rows.map((r) => ({
      message_id: r.message_id,
      session_id: r.session_id,
      role: r.role,
      content: r.content,
      created_at: r.created_at,
    }))
  }
}

function rowToSession(r: any): Session {
  return {
    session_id: r.session_id,
    user_id: r.user_id,
    sandbox_id: r.sandbox_id,
    title: r.title,
    created_at: r.created_at,
    deleted: Boolean(r.deleted),
    opencode_session_id: r.opencode_session_id ?? undefined,
    message_source: r.message_source ?? 'memory',
  }
}
