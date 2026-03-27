import { randomUUID } from 'node:crypto'
import { loadSessionMeta, saveSessionMeta } from './session-persist.js'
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
  /** OpenCode session id (same as session_id when created in OpenCode mode). */
  opencode_session_id?: string
  /** Where message history lives; opencode = load via OpenCode API. */
  message_source?: MessageSource
}

/** In-memory store; optional JSON persistence for session metadata (OpenCode mode). */
export class SessionStore {
  private sessions = new Map<string, Session>()
  private messages = new Map<string, Message[]>()
  private sandboxManager: SandboxManager | null = null

  constructor(private persistPath?: string) {}

  /** Inject sandbox manager for real user-sandbox binding. */
  setSandboxManager(mgr: SandboxManager): void {
    this.sandboxManager = mgr
  }

  async hydrate(): Promise<void> {
    if (!this.persistPath) return
    const rows = await loadSessionMeta(this.persistPath)
    for (const s of rows) {
      this.sessions.set(s.session_id, { ...s })
      if (!this.messages.has(s.session_id)) this.messages.set(s.session_id, [])
    }
  }

  private async persist(): Promise<void> {
    if (!this.persistPath) return
    await saveSessionMeta(this.persistPath, this.sessions.values())
  }

  /** Resolve sandbox for user via SandboxManager (real binding) or fallback. */
  async sandboxForUser(userId: string): Promise<string> {
    if (this.sandboxManager) {
      const binding = await this.sandboxManager.sandboxForUser(userId)
      return binding.sandbox_id
    }
    return `sandbox-${userId}`
  }

  /** Mock agent: random id, messages in memory. */
  async createSession(userId: string, title?: string): Promise<Session> {
    const sandbox_id = await this.sandboxForUser(userId)
    const session: Session = {
      session_id: randomUUID(),
      user_id: userId,
      sandbox_id,
      title: title?.trim() || '新会话',
      created_at: new Date().toISOString(),
      deleted: false,
      message_source: 'memory',
    }
    this.sessions.set(session.session_id, session)
    this.messages.set(session.session_id, [])
    void this.persist()
    return session
  }

  /**
   * OpenCode-backed session.
   * - terminalSessionId: the app-visible id (defaults to OpenCode id)
   * - opencodeId: backing OpenCode session id
   */
  async createOcSession(
    userId: string,
    title: string,
    opencodeId: string,
    createdMs?: number,
    terminalSessionId?: string,
  ): Promise<Session> {
    const sandbox_id = await this.sandboxForUser(userId)
    const sessionId = terminalSessionId?.trim() || opencodeId
    const session: Session = {
      session_id: sessionId,
      user_id: userId,
      sandbox_id,
      title: title?.trim() || '新会话',
      created_at: new Date(createdMs ?? Date.now()).toISOString(),
      deleted: false,
      opencode_session_id: opencodeId,
      message_source: 'opencode',
    }
    this.sessions.set(session.session_id, session)
    this.messages.set(session.session_id, [])
    void this.persist()
    return session
  }

  listSessions(userId: string): Session[] {
    return [...this.sessions.values()].filter((s) => s.user_id === userId && !s.deleted)
  }

  getSession(sessionId: string, userId: string): Session | undefined {
    const s = this.sessions.get(sessionId)
    if (!s || s.deleted || s.user_id !== userId) return undefined
    return s
  }

  isOpencodeMessages(session: Session): boolean {
    return session.message_source === 'opencode'
  }

  softDeleteSession(sessionId: string, userId: string): boolean {
    const s = this.sessions.get(sessionId)
    if (!s || s.user_id !== userId) return false
    s.deleted = true
    void this.persist()
    return true
  }

  updateSessionTitle(sessionId: string, userId: string, title: string): boolean {
    const s = this.sessions.get(sessionId)
    if (!s || s.deleted || s.user_id !== userId) return false
    s.title = title
    void this.persist()
    return true
  }

  setOpencodeSessionId(sessionId: string, userId: string, opencodeSessionId: string): void {
    const s = this.sessions.get(sessionId)
    if (!s || s.deleted || s.user_id !== userId) return
    s.opencode_session_id = opencodeSessionId
    void this.persist()
  }

  appendMessage(sessionId: string, role: MessageRole, content: string): Message {
    const list = this.messages.get(sessionId)
    if (!list) throw new Error('session_not_found')
    const m: Message = {
      message_id: randomUUID(),
      session_id: sessionId,
      role,
      content,
      created_at: new Date().toISOString(),
    }
    list.push(m)
    return m
  }

  getMessages(sessionId: string): Message[] {
    return [...(this.messages.get(sessionId) ?? [])]
  }
}
