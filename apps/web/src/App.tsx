import { useCallback, useEffect, useRef, useState } from 'react'

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')
const DEV_USER = import.meta.env.VITE_DEV_USER?.trim() || 'dev-user'
const AUTH_MODE = (import.meta.env.VITE_AUTH_MODE?.trim() || 'x_user') as 'x_user' | 'bearer_mock' | 'bearer_env'
/** EventSource cannot send Authorization; align with JWT `sub` when using bearer_env + AUTH_DEV_JWT_SUB. */
const SSE_USER_ID = import.meta.env.VITE_SSE_USER_ID?.trim() || DEV_USER

function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  return API_BASE ? `${API_BASE}${p}` : p
}

type SessionRow = { session_id: string; title: string; created_at: string; sandbox_id: string }
type MessageRow = { message_id: string; role: string; content: string; created_at: string }
type CatalogRow = { skill_ref: string; name: string; description: string }
type InstalledSkill = {
  skill_id: string
  name: string
  source_ref: string
  installed_at: string
  last_synced_at: string
  version: string
}
type McpRow = { id: string; name: string; url: string; created_at: string }
type PendingPerm = { request_id: string; tool_name: string; reason: string; session_id: string }

function apiHeaders(): HeadersInit {
  const h: Record<string, string> = {
    'X-Request-Id': crypto.randomUUID(),
  }
  if (AUTH_MODE === 'bearer_mock') {
    h['Authorization'] = `Bearer mock-${DEV_USER}`
  } else if (AUTH_MODE === 'bearer_env') {
    const tok = import.meta.env.VITE_DEV_ACCESS_TOKEN?.trim()
    if (tok) h['Authorization'] = tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`
  } else {
    h['X-User-Id'] = DEV_USER
  }
  return h
}

export function App() {
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageRow[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState('')
  const [sandbox, setSandbox] = useState('')
  const [status, setStatus] = useState('')
  const [catalog, setCatalog] = useState<CatalogRow[]>([])
  const [installRef, setInstallRef] = useState('')
  const [installed, setInstalled] = useState<InstalledSkill[]>([])
  const [agentsPreview, setAgentsPreview] = useState('')
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpServers, setMcpServers] = useState<McpRow[]>([])
  const [pendingPerm, setPendingPerm] = useState<PendingPerm | null>(null)
  const esRef = useRef<EventSource | null>(null)

  const refreshSessions = useCallback(async () => {
    const r = await fetch(apiUrl('/api/v1/sessions'), { headers: apiHeaders() })
    const j = (await r.json()) as { sessions: SessionRow[] }
    setSessions(j.sessions)
  }, [])

  const loadSession = useCallback(async (id: string): Promise<MessageRow[] | null> => {
    const r = await fetch(apiUrl(`/api/v1/sessions/${id}`), { headers: apiHeaders() })
    if (!r.ok) {
      try {
        const j = (await r.json()) as { message?: string; code?: string }
        setStatus(`加载会话失败 (${r.status}): ${j.message ?? j.code ?? r.statusText}`)
      } catch {
        setStatus(`加载会话失败: HTTP ${r.status}`)
      }
      return null
    }
    const j = (await r.json()) as { messages: MessageRow[] }
    setMessages(j.messages)
    return j.messages
  }, [])

  const refreshSkills = useCallback(async () => {
    const [c, s] = await Promise.all([
      fetch(apiUrl('/api/v1/skills/catalog'), { headers: apiHeaders() }),
      fetch(apiUrl('/api/v1/skills'), { headers: apiHeaders() }),
    ])
    const cj = (await c.json()) as { catalog: CatalogRow[] }
    const sj = (await s.json()) as { installed: InstalledSkill[]; agents_md: string }
    setCatalog(cj.catalog)
    setInstalled(sj.installed)
    setAgentsPreview(sj.agents_md.slice(0, 400) + (sj.agents_md.length > 400 ? '…' : ''))
    setInstallRef((prev) => prev || cj.catalog[0]?.skill_ref || '')
  }, [])

  const refreshMcp = useCallback(async () => {
    const r = await fetch(apiUrl('/api/v1/mcp/servers'), { headers: apiHeaders() })
    const j = (await r.json()) as { servers: McpRow[] }
    setMcpServers(j.servers)
  }, [])

  useEffect(() => {
    void (async () => {
      const r = await fetch(apiUrl('/api/v1/me/sandbox'), { headers: apiHeaders() })
      const j = (await r.json()) as {
        sandbox_id: string
        status: string
        note?: string
        opencode_reachable?: boolean
        opencode_version?: string
      }
      let line = `${j.sandbox_id} (${j.status})`
      if (j.opencode_version) line += ` · OpenCode ${j.opencode_version}`
      if (j.status === 'opencode' && j.opencode_reachable === false) line += ' · 健康检查未通过'
      setSandbox(line)
    })()
    void refreshSessions()
    void refreshSkills()
    void refreshMcp()
  }, [refreshSessions, refreshSkills, refreshMcp])

  useEffect(() => {
    if (!activeId) return
    esRef.current?.close()
    setStreaming('')
    const url = apiUrl(`/api/v1/sessions/${activeId}/events?user_id=${encodeURIComponent(SSE_USER_ID)}`)
    const es = new EventSource(url)
    esRef.current = es

    es.addEventListener('ready', () => setStatus('SSE 已连接'))
    es.addEventListener('heartbeat', () => {
      /* keep-alive; optional: update debug */
    })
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
    es.addEventListener('permission.request', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          request_id: string
          tool_name: string
          reason: string
        }
        setPendingPerm({
          request_id: data.request_id,
          tool_name: data.tool_name,
          reason: data.reason,
          session_id: activeId,
        })
        setStatus('等待工具权限确认')
      } catch {
        /* ignore */
      }
    })
    es.addEventListener('permission.resolved', () => {
      setPendingPerm(null)
      setStatus('权限已处理，继续流式输出…')
    })
    es.addEventListener('agent.error', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { code?: string; message?: string }
        if (data.code === 'PERMISSION_DENIED') setStatus(data.message ?? '权限拒绝')
      } catch {
        /* ignore */
      }
    })
    es.onerror = () => setStatus('SSE 断开，请刷新或重选会话')

    return () => {
      es.close()
      esRef.current = null
    }
  }, [activeId, loadSession])

  async function createSession() {
    const r = await fetch(apiUrl('/api/v1/sessions'), {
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
    await fetch(apiUrl(`/api/v1/sessions/${id}`), { method: 'DELETE', headers: apiHeaders() })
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
    const before = await loadSession(activeId)
    const assistantBefore = (before ?? []).filter((m) => m.role === 'assistant').length

    const r = await fetch(apiUrl(`/api/v1/sessions/${activeId}/messages`), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text }),
    })
    if (!r.ok) {
      setStatus('发送失败')
      return
    }
    const j = (await r.json()) as { skill_versions?: Record<string, string> }
    const sv = j.skill_versions && Object.keys(j.skill_versions).length ? JSON.stringify(j.skill_versions) : ''
    await loadSession(activeId)
    setStatus(sv ? `已提交；当前技能版本 ${sv}` : '已提交，等待流式回复…')

    // 不依赖 SSE：Vite 代理可能缓冲 EventSource，导致收不到 message.done 从而永远不刷新列表
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline) {
      await new Promise((res) => setTimeout(res, 450))
      const msgs = await loadSession(activeId)
      if (!msgs) break
      if (msgs.filter((m) => m.role === 'assistant').length > assistantBefore) {
        setStatus(sv ? `已回复；技能版本 ${sv}` : '已回复')
        break
      }
    }
  }

  async function installSkill() {
    if (!installRef.trim()) return
    const r = await fetch(apiUrl('/api/v1/skills/install'), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: installRef.trim() }),
    })
    if (!r.ok) {
      setStatus('技能安装失败')
      return
    }
    await refreshSkills()
    setStatus('技能已安装（模拟同步到沙箱）')
  }

  async function syncSkills() {
    const r = await fetch(apiUrl('/api/v1/skills/sync'), { method: 'POST', headers: apiHeaders() })
    if (!r.ok) {
      setStatus('同步失败')
      return
    }
    await refreshSkills()
    setStatus('技能已同步（mock 升补丁版本）')
  }

  async function uninstallSkill(id: string) {
    await fetch(apiUrl(`/api/v1/skills/${id}`), { method: 'DELETE', headers: apiHeaders() })
    await refreshSkills()
    setStatus('已卸载技能')
  }

  async function addMcp() {
    if (!mcpName.trim() || !mcpUrl.trim()) return
    const r = await fetch(apiUrl('/api/v1/mcp/servers'), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: mcpName.trim(), url: mcpUrl.trim() }),
    })
    if (!r.ok) {
      setStatus('MCP 登记失败')
      return
    }
    setMcpName('')
    setMcpUrl('')
    await refreshMcp()
    setStatus('MCP 已登记（内存 mock）')
  }

  async function removeMcp(id: string) {
    await fetch(apiUrl(`/api/v1/mcp/servers/${id}`), { method: 'DELETE', headers: apiHeaders() })
    await refreshMcp()
  }

  async function resolvePermission(allow: boolean) {
    if (!pendingPerm) return
    const r = await fetch(apiUrl(`/api/v1/sessions/${pendingPerm.session_id}/permissions/resolve`), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: pendingPerm.request_id, allow }),
    })
    if (!r.ok) setStatus('权限回写失败')
    setPendingPerm(null)
  }

  const panelStyle = { fontSize: 12, display: 'flex', flexDirection: 'column' as const, gap: 6 }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '260px 1fr', minHeight: '100vh', position: 'relative' }}>
      {pendingPerm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
          }}
        >
          <div
            style={{
              background: '#1a1f2e',
              border: '1px solid #2a2f3a',
              borderRadius: 10,
              padding: 20,
              maxWidth: 420,
            }}
          >
            <strong>工具权限确认</strong>
            <p style={{ marginTop: 8, opacity: 0.9 }}>{pendingPerm.reason}</p>
            <p style={{ fontSize: 11, opacity: 0.65 }}>
              tool: {pendingPerm.tool_name} · id: {pendingPerm.request_id.slice(0, 8)}…
            </p>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => void resolvePermission(true)}>
                允许
              </button>
              <button type="button" onClick={() => void resolvePermission(false)}>
                拒绝
              </button>
            </div>
          </div>
        </div>
      )}
      <aside style={{ borderRight: '1px solid #2a2f3a', padding: 12, display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto' }}>
        <strong>Agent Terminal</strong>
        <span style={{ fontSize: 12, opacity: 0.75 }}>沙箱: {sandbox || '…'}</span>
        <button type="button" onClick={() => void createSession()}>
          新建会话
        </button>
        <button type="button" onClick={() => void refreshSessions()}>
          刷新列表
        </button>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, overflow: 'auto', maxHeight: 220 }}>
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

        <hr style={{ border: 'none', borderTop: '1px solid #2a2f3a', margin: '4px 0' }} />
        <strong style={{ fontSize: 13 }}>技能（M2 mock）</strong>
        <div style={panelStyle}>
          <label>
            目录
            <select
              value={installRef}
              onChange={(e) => setInstallRef(e.target.value)}
              style={{ width: '100%', marginTop: 4, background: '#0f1117', color: 'inherit', border: '1px solid #2a2f3a' }}
            >
              {catalog.map((c) => (
                <option key={c.skill_ref} value={c.skill_ref}>
                  {c.name} ({c.skill_ref})
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => void installSkill()}>
            安装
          </button>
          <button type="button" onClick={() => void syncSkills()}>
            同步全部
          </button>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {installed.map((s) => (
              <li key={s.skill_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 4, marginBottom: 4 }}>
                <span>
                  {s.name} v{s.version}
                </span>
                <button type="button" style={{ fontSize: 11 }} onClick={() => void uninstallSkill(s.skill_id)}>
                  卸
                </button>
              </li>
            ))}
          </ul>
          {agentsPreview && (
            <details style={{ opacity: 0.85 }}>
              <summary>AGENTS.md 预览</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10, marginTop: 6 }}>{agentsPreview}</pre>
            </details>
          )}
        </div>

        <hr style={{ border: 'none', borderTop: '1px solid #2a2f3a', margin: '4px 0' }} />
        <strong style={{ fontSize: 13 }}>MCP 登记</strong>
        <div style={panelStyle}>
          <input
            placeholder="名称"
            value={mcpName}
            onChange={(e) => setMcpName(e.target.value)}
            style={{ padding: 6, borderRadius: 4, border: '1px solid #2a2f3a', background: '#0f1117', color: 'inherit' }}
          />
          <input
            placeholder="URL"
            value={mcpUrl}
            onChange={(e) => setMcpUrl(e.target.value)}
            style={{ padding: 6, borderRadius: 4, border: '1px solid #2a2f3a', background: '#0f1117', color: 'inherit' }}
          />
          <button type="button" onClick={() => void addMcp()}>
            添加
          </button>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {mcpServers.map((s) => (
              <li key={s.id} style={{ marginBottom: 4 }}>
                <div>{s.name}</div>
                <div style={{ fontSize: 10, opacity: 0.7 }}>{s.url}</div>
                <button type="button" style={{ fontSize: 11 }} onClick={() => void removeMcp(s.id)}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <main style={{ display: 'flex', flexDirection: 'column', padding: 16, gap: 12 }}>
        <header style={{ fontSize: 14, opacity: 0.85 }}>{status}</header>
        <p style={{ fontSize: 12, opacity: 0.7, margin: 0 }}>
          在消息中加入 <code>[perm]</code> 可触发权限确认弹窗（mock <code>permission.request</code> → POST <code>/permissions/resolve</code>）。
        </p>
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
          {!activeId && <p>请选择或创建会话。后端为 M2 mock，技能源为本地 fixtures，可换 <code>SKILLS_LOCAL_CATALOG</code>。</p>}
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
