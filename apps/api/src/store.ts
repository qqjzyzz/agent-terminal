import { randomUUID } from 'node:crypto'

export type MessageRole = 'user' | 'assistant'

export interface Message {
  message_id: string
  session_id: string
  role: MessageRole
  content: string
  created_at: string
}

export interface Session {
  session_id: string
  user_id: string
  sandbox_id: string
  title: string
  created_at: string
  deleted: boolean
  /** OpenCode headless session id when using OPENCODE_BASE_URL + OPENCODE_DIRECTORY */
  opencode_session_id?: string
}

/** In-memory M1 store. Replace with DB + real sandbox orchestration later. */
export class SessionStore {
  private sessions = new Map<string, Session>()
  private messages = new Map<string, Message[]>()
  private userSandbox = new Map<string, string>()

  sandboxForUser(userId: string): string {
    let id = this.userSandbox.get(userId)
    if (!id) {
      id = `sandbox-${userId}`
      this.userSandbox.set(userId, id)
    }
    return id
  }

  createSession(userId: string, title?: string): Session {
    const sandbox_id = this.sandboxForUser(userId)
    const session: Session = {
      session_id: randomUUID(),
      user_id: userId,
      sandbox_id,
      title: title?.trim() || '新会话',
      created_at: new Date().toISOString(),
      deleted: false,
    }
    this.sessions.set(session.session_id, session)
    this.messages.set(session.session_id, [])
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

  softDeleteSession(sessionId: string, userId: string): boolean {
    const s = this.sessions.get(sessionId)
    if (!s || s.user_id !== userId) return false
    s.deleted = true
    return true
  }

  setOpencodeSessionId(sessionId: string, userId: string, opencodeSessionId: string): void {
    const s = this.sessions.get(sessionId)
    if (!s || s.deleted || s.user_id !== userId) return
    s.opencode_session_id = opencodeSessionId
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
