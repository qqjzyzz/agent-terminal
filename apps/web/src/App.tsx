import { useCallback, useEffect, useRef, useState } from 'react'

const USER_HEADER = 'X-User-Id'
const DEV_USER = 'dev-user'

type SessionRow = { session_id: string; title: string; created_at: string; sandbox_id: string }
type MessageRow = { message_id: string; role: string; content: string; created_at: string }

function apiHeaders(): HeadersInit {
  return {
    [USER_HEADER]: DEV_USER,
    'X-Request-Id': crypto.randomUUID(),
  }
}

export function App() {
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageRow[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState('')
  const [sandbox, setSandbox] = useState<string>('')
  const [status, setStatus] = useState('')
  const esRef = useRef<EventSource | null>(null)

  const refreshSessions = useCallback(async () => {
    const r = await fetch('/api/v1/sessions', { headers: apiHeaders() })
    const j = (await r.json()) as { sessions: SessionRow[] }
    setSessions(j.sessions)
  }, [])

  const loadSession = useCallback(async (id: string) => {
    const r = await fetch(`/api/v1/sessions/${id}`, { headers: apiHeaders() })
    if (!r.ok) return
    const j = (await r.json()) as { messages: MessageRow[] }
    setMessages(j.messages)
  }, [])

  useEffect(() => {
    void (async () => {
      const r = await fetch('/api/v1/me/sandbox', { headers: apiHeaders() })
      const j = (await r.json()) as { sandbox_id: string; status: string }
      setSandbox(`${j.sandbox_id} (${j.status})`)
    })()
    void refreshSessions()
  }, [refreshSessions])

  useEffect(() => {
    if (!activeId) return
    esRef.current?.close()
    setStreaming('')
    const url = `/api/v1/sessions/${activeId}/events?user_id=${encodeURIComponent(DEV_USER)}`
    const es = new EventSource(url)
    esRef.current = es

    es.addEventListener('ready', () => setStatus('SSE 已连接'))
    es.addEventListener('message.delta', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { delta?: string }
        if (data.delta) setStreaming((s) => s + data.delta)
      } catch {
        /* ignore */
      }
    })
    es.addEventListener('message.done', () => {
      void loadSession(activeId)
      setStreaming('')
    })
    es.onerror = () => setStatus('SSE 断开，请刷新或重选会话')

    return () => {
      es.close()
      esRef.current = null
    }
  }, [activeId, loadSession])

  async function createSession() {
    const r = await fetch('/api/v1/sessions', {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `会话 ${new Date().toLocaleTimeString()}` }),
    })
    const j = (await r.json()) as { session_id: string }
    await refreshSessions()
    setActiveId(j.session_id)
    setMessages([])
    setStatus('已创建会话')
  }

  async function selectSession(id: string) {
    setActiveId(id)
    await loadSession(id)
    setStatus('已切换会话')
  }

  async function removeSession(id: string) {
    await fetch(`/api/v1/sessions/${id}`, { method: 'DELETE', headers: apiHeaders() })
    if (activeId === id) {
      setActiveId(null)
      setMessages([])
    }
    await refreshSessions()
  }

  async function send() {
    if (!activeId || !draft.trim()) return
    const text = draft.trim()
    setDraft('')
    setStreaming('')
    const r = await fetch(`/api/v1/sessions/${activeId}/messages`, {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text }),
    })
    if (!r.ok) {
      setStatus('发送失败')
      return
    }
    await loadSession(activeId)
    setStatus('已提交，等待流式回复…')
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr', minHeight: '100vh' }}>
      <aside style={{ borderRight: '1px solid #2a2f3a', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong>Agent Terminal</strong>
        <span style={{ fontSize: 12, opacity: 0.75 }}>沙箱: {sandbox || '…'}</span>
        <button type="button" onClick={() => void createSession()}>
          新建会话
        </button>
        <button type="button" onClick={() => void refreshSessions()}>
          刷新列表
        </button>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, overflow: 'auto', flex: 1 }}>
          {sessions.map((s) => (
            <li
              key={s.session_id}
              style={{
                marginBottom: 6,
                padding: 8,
                borderRadius: 6,
                background: s.session_id === activeId ? '#1e2433' : 'transparent',
                border: '1px solid #2a2f3a',
              }}
            >
              <button
                type="button"
                onClick={() => void selectSession(s.session_id)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  background: 'none',
                  border: 'none',
                  color: 'inherit',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {s.title}
              </button>
              <button type="button" onClick={() => void removeSession(s.session_id)} style={{ marginTop: 4, fontSize: 12 }}>
                删除
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <main style={{ display: 'flex', flexDirection: 'column', padding: 16, gap: 12 }}>
        <header style={{ fontSize: 14, opacity: 0.85 }}>{status}</header>
        <div
          style={{
            flex: 1,
            overflow: 'auto',
            border: '1px solid #2a2f3a',
            borderRadius: 8,
            padding: 12,
            background: '#141821',
          }}
        >
          {!activeId && <p>请选择或创建会话。M1 使用 mock 沙箱，未连接 opencode-dev。</p>}
          {messages.map((m) => (
            <div key={m.message_id} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, opacity: 0.6 }}>{m.role}</div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
            </div>
          ))}
          {streaming && (
            <div style={{ marginTop: 8, borderTop: '1px dashed #2a2f3a', paddingTop: 8 }}>
              <div style={{ fontSize: 12, opacity: 0.6 }}>assistant (streaming)</div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{streaming}</div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            style={{ flex: 1, padding: '10px 12px', borderRadius: 6, border: '1px solid #2a2f3a', background: '#0f1117', color: 'inherit' }}
            placeholder={activeId ? '输入消息…' : '先选择会话'}
            value={draft}
            disabled={!activeId}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())}
          />
          <button type="button" disabled={!activeId} onClick={() => void send()}>
            发送
          </button>
        </div>
      </main>
    </div>
  )
}
