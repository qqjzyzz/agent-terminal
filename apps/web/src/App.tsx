import { useCallback, useEffect, useRef, useState } from 'react'
import { CopilotChat } from '@copilotkit/react-ui'

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')
const AUTH_MODE = (import.meta.env.VITE_AUTH_MODE?.trim() || 'bearer_env') as 'bearer_env'
const RAW_ACCESS_TOKEN = import.meta.env.VITE_DEV_ACCESS_TOKEN?.trim() || ''
const DEV_USER = import.meta.env.VITE_DEV_USER?.trim() || 'dev-user'

function makeUnsignedDevJwt(sub: string): string {
  const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' }))
  const payload = btoa(JSON.stringify({ sub }))
  const b64url = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  return `${b64url(header)}.${b64url(payload)}.x`
}

const EFFECTIVE_ACCESS_TOKEN = RAW_ACCESS_TOKEN || makeUnsignedDevJwt(DEV_USER)
const SSE_ACCESS_TOKEN = EFFECTIVE_ACCESS_TOKEN.startsWith('Bearer ')
  ? EFFECTIVE_ACCESS_TOKEN.slice('Bearer '.length).trim()
  : EFFECTIVE_ACCESS_TOKEN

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
type MarketplaceResult = {
  slug: string
  owner: string
  name: string
  description: string
  source_repo: string
  total_installs: number
}
type PendingPerm = { request_id: string; tool_name: string; reason: string; session_id: string }

function apiHeaders(): HeadersInit {
  const h: Record<string, string> = {
    'X-Request-Id': crypto.randomUUID(),
  }
  if (AUTH_MODE === 'bearer_env') {
    const tok = EFFECTIVE_ACCESS_TOKEN
    if (tok) h['Authorization'] = tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`
  }
  return h
}

async function parseApiError(r: Response): Promise<string> {
  try {
    const j = (await r.json()) as { message?: string; code?: string }
    return j.message ?? j.code ?? `${r.status} ${r.statusText}`
  } catch {
    return `${r.status} ${r.statusText}`
  }
}

type ChatMode = 'custom' | 'copilotkit'

export function App() {
  const [chatMode, setChatMode] = useState<ChatMode>('custom')
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageRow[]>([])
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState('')
  const [aborting, setAborting] = useState(false)
  const [sandbox, setSandbox] = useState('')
  const [status, setStatus] = useState('')
  const [catalog, setCatalog] = useState<CatalogRow[]>([])
  const [installRef, setInstallRef] = useState('')
  const [installed, setInstalled] = useState<InstalledSkill[]>([])
  const [agentsPreview, setAgentsPreview] = useState('')
  const [pendingPerm, setPendingPerm] = useState<PendingPerm | null>(null)
  const esRef = useRef<EventSource | null>(null)
  const sseRetryTimerRef = useRef<number | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const sendSeqRef = useRef(0)

  // Marketplace state
  const [mktQuery, setMktQuery] = useState('')
  const [mktResults, setMktResults] = useState<MarketplaceResult[]>([])
  const [mktSearching, setMktSearching] = useState(false)
  const [mktInstalling, setMktInstalling] = useState<string | null>(null)

  useEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  const refreshSessions = useCallback(async () => {
    const r = await fetch(apiUrl('/api/v1/sessions'), { headers: apiHeaders() })
    if (!r.ok) {
      setSessions([])
      setStatus(`会话列表加载失败: ${await parseApiError(r)}`)
      return
    }
    const j = (await r.json()) as { sessions: SessionRow[] }
    setSessions(Array.isArray(j.sessions) ? j.sessions : [])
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
    if (!c.ok || !s.ok) {
      setCatalog([])
      setInstalled([])
      setAgentsPreview('')
      const err = !c.ok ? await parseApiError(c) : await parseApiError(s)
      setStatus(`技能信息加载失败: ${err}`)
      return
    }
    const cj = (await c.json()) as { catalog: CatalogRow[] }
    const sj = (await s.json()) as { installed: InstalledSkill[]; agents_md: string }
    const catalogRows = Array.isArray(cj.catalog) ? cj.catalog : []
    const installedRows = Array.isArray(sj.installed) ? sj.installed : []
    const agentsMd = typeof sj.agents_md === 'string' ? sj.agents_md : ''
    setCatalog(catalogRows)
    setInstalled(installedRows)
    setAgentsPreview(agentsMd.slice(0, 400) + (agentsMd.length > 400 ? '…' : ''))
    setInstallRef((prev) => prev || catalogRows[0]?.skill_ref || '')
  }, [])

  useEffect(() => {
    void (async () => {
      const r = await fetch(apiUrl('/api/v1/me/sandbox'), { headers: apiHeaders() })
      if (!r.ok) {
        setSandbox('未连通')
        setStatus(`沙箱状态获取失败: ${await parseApiError(r)}`)
        return
      }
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
  }, [refreshSessions, refreshSkills])

  useEffect(() => {
    if (!activeId) return
    if (sseRetryTimerRef.current !== null) {
      window.clearTimeout(sseRetryTimerRef.current)
      sseRetryTimerRef.current = null
    }
    esRef.current?.close()
    setStreaming('')
    let disposed = false
    let retryAttempt = 0
    const maxRetries = 6

    const scheduleRetry = (reason: string) => {
      if (disposed) return
      if (retryAttempt >= maxRetries) {
        setStatus('SSE 连接失败：后端暂不可用，请稍后重试')
        return
      }
      const delay = Math.min(5000, 300 * 2 ** retryAttempt)
      retryAttempt += 1
      setStatus(`${reason}（${delay}ms 后重试）`)
      sseRetryTimerRef.current = window.setTimeout(() => {
        void connectSse()
      }, delay)
    }

    const connectSse = async () => {
      if (disposed) return
      try {
        const probe = await fetch(apiUrl('/api/v1/sessions'), { headers: apiHeaders() })
        if (!probe.ok && probe.status >= 500) throw new Error(`probe failed: ${probe.status}`)
      } catch {
        scheduleRetry('API 未就绪')
        return
      }
      if (disposed) return
      if (retryAttempt > 0) {
        setStatus(`SSE 重连中（第 ${retryAttempt} 次）…`)
      }

      const qp = SSE_ACCESS_TOKEN ? `?access_token=${encodeURIComponent(SSE_ACCESS_TOKEN)}` : ''
      const url = apiUrl(`/api/v1/sessions/${activeId}/events${qp}`)
      const es = new EventSource(url)
      esRef.current = es

      es.addEventListener('ready', () => {
        retryAttempt = 0
        setStatus('SSE 已连接')
      })
      es.addEventListener('heartbeat', () => {
        /* keep-alive */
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
      es.onerror = () => {
        es.close()
        if (disposed) return
        scheduleRetry('SSE 断开')
      }
    }

    void connectSse()

    return () => {
      disposed = true
      if (sseRetryTimerRef.current !== null) {
        window.clearTimeout(sseRetryTimerRef.current)
        sseRetryTimerRef.current = null
      }
      esRef.current?.close()
      esRef.current = null
    }
  }, [activeId, loadSession])

  async function createSession() {
    const r = await fetch(apiUrl('/api/v1/sessions'), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `会话 ${new Date().toLocaleTimeString()}` }),
    })
    if (!r.ok) {
      setStatus(`创建会话失败: ${await parseApiError(r)}`)
      return
    }
    const j = (await r.json()) as { session_id: string }
    if (!j.session_id) {
      setStatus('创建会话失败: 响应缺少 session_id')
      return
    }
    await refreshSessions()
    setActiveId(j.session_id)
    setMessages([])
    setStatus('已创建会话')
  }

  async function selectSession(id: string) {
    setActiveId(id)
    const rows = await loadSession(id)
    if (rows) setStatus('已切换会话')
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
    const sessionId = activeId
    const seq = ++sendSeqRef.current
    const text = draft.trim()
    setDraft('')
    setStreaming('')
    const before = await loadSession(sessionId)
    const assistantBefore = (before ?? []).filter((m) => m.role === 'assistant').length

    const r = await fetch(apiUrl(`/api/v1/sessions/${sessionId}/messages`), {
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
    if (activeIdRef.current === sessionId) {
      await loadSession(sessionId)
    }
    setStatus(sv ? `已提交；当前技能版本 ${sv}` : '已提交，等待流式回复…')

    const safetyPollDelay = 60_000
    const timer = setTimeout(async () => {
      if (seq !== sendSeqRef.current) return
      if (activeIdRef.current !== sessionId) return
      const msgs = await loadSession(sessionId)
      if (!msgs) return
      if (msgs.filter((m) => m.role === 'assistant').length > assistantBefore) {
        setStatus(sv ? `已回复；技能版本 ${sv}` : '已回复')
      }
    }, safetyPollDelay)
    sendSeqRef.current === seq || clearTimeout(timer)
  }

  async function abortGeneration() {
    if (!activeId || aborting) return
    setAborting(true)
    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${activeId}/abort`), {
        method: 'POST',
        headers: apiHeaders(),
      })
      if (r.ok) {
        setStatus('已停止生成')
      } else {
        setStatus('停止失败')
      }
    } catch {
      setStatus('停止请求失败')
    } finally {
      setAborting(false)
    }
  }

  async function installLocalSkill() {
    if (!installRef.trim()) return
    const r = await fetch(apiUrl('/api/v1/skills/install'), {
      method: 'POST',
      headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: installRef.trim(), source: 'local' }),
    })
    if (!r.ok) {
      setStatus('技能安装失败')
      return
    }
    await refreshSkills()
    setStatus('技能已安装并同步到沙箱')
  }

  async function searchMarketplace() {
    if (!mktQuery.trim() || mktQuery.trim().length < 2) {
      setStatus('搜索关键词至少需要 2 个字符')
      return
    }
    setMktSearching(true)
    setMktResults([])
    try {
      const r = await fetch(apiUrl(`/api/v1/skills/marketplace/search?q=${encodeURIComponent(mktQuery.trim())}`), {
        headers: apiHeaders(),
      })
      if (!r.ok) {
        setStatus(`搜索失败: ${await parseApiError(r)}`)
        return
      }
      const j = (await r.json()) as {
        results: MarketplaceResult[]
        marketplace?: {
          contacted: boolean
          base_url: string
          requested_url: string
          http_status: number | null
          error: string | null
        }
      }
      setMktResults(Array.isArray(j.results) ? j.results : [])
      const m = j.marketplace
      if (j.results?.length) {
        setStatus(
          m?.contacted
            ? `已连接市场 ${m.base_url || '（Hub）'} · ${j.results.length} 条`
            : `找到 ${j.results.length} 条结果`,
        )
      } else if (m?.error === 'marketplace_not_configured') {
        setStatus('市场未配置：API 未注入 MarketplaceClient（检查进程是否用 index.ts 启动）')
      } else if (m?.error) {
        const http = m.http_status != null ? ` HTTP ${m.http_status}` : ''
        setStatus(`已请求市场但未拿到结果${http}：${m.error}`)
      } else {
        setStatus('市场已返回空列表（无匹配技能）')
      }
    } catch {
      setStatus('搜索请求失败')
    } finally {
      setMktSearching(false)
    }
  }

  async function installMarketplaceSkill(skill: MarketplaceResult) {
    setMktInstalling(skill.slug)
    try {
      const r = await fetch(apiUrl('/api/v1/skills/install'), {
        method: 'POST',
        headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skill_ref: skill.slug,
          source: 'marketplace',
          owner: skill.owner,
          source_repo: skill.source_repo,
        }),
      })
      if (!r.ok) {
        setStatus(`安装 ${skill.name} 失败: ${await parseApiError(r)}`)
        return
      }
      await refreshSkills()
      setStatus(`已从 Marketplace 安装 ${skill.name}`)
    } finally {
      setMktInstalling(null)
    }
  }

  async function syncSkills() {
    const r = await fetch(apiUrl('/api/v1/skills/sync'), { method: 'POST', headers: apiHeaders() })
    if (!r.ok) {
      setStatus('同步失败')
      return
    }
    await refreshSkills()
    setStatus('技能已同步')
  }

  async function uninstallSkill(id: string) {
    await fetch(apiUrl(`/api/v1/skills/${id}`), { method: 'DELETE', headers: apiHeaders() })
    await refreshSkills()
    setStatus('已卸载技能')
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

  const isInstalled = (slug: string) => installed.some((s) => s.source_ref === slug || s.skill_id === slug)

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '300px 1fr', minHeight: '100vh', position: 'relative' }}>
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
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            onClick={() => setChatMode('custom')}
            style={{ flex: 1, opacity: chatMode === 'custom' ? 1 : 0.5, fontWeight: chatMode === 'custom' ? 700 : 400 }}
          >
            自研面板
          </button>
          <button
            type="button"
            onClick={() => setChatMode('copilotkit')}
            style={{ flex: 1, opacity: chatMode === 'copilotkit' ? 1 : 0.5, fontWeight: chatMode === 'copilotkit' ? 700 : 400 }}
          >
            CopilotChat
          </button>
        </div>
        {chatMode === 'custom' && (
          <>
            <button type="button" onClick={() => void createSession()}>
              新建会话
            </button>
            <button type="button" onClick={() => void refreshSessions()}>
              刷新列表
            </button>
          </>
        )}
        {chatMode === 'custom' && (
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
        )}

        <hr style={{ border: 'none', borderTop: '1px solid #2a2f3a', margin: '4px 0' }} />

        {/* ========== AI Marketplace Search ========== */}
        <strong style={{ fontSize: 13 }}>AI Marketplace</strong>
        <div style={{ display: 'flex', gap: 4 }}>
          <input
            style={{
              flex: 1,
              padding: '6px 8px',
              borderRadius: 4,
              border: '1px solid #2a2f3a',
              background: '#0f1117',
              color: 'inherit',
              fontSize: 12,
            }}
            placeholder="搜索技能…"
            value={mktQuery}
            onChange={(e) => setMktQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void searchMarketplace()}
          />
          <button
            type="button"
            onClick={() => void searchMarketplace()}
            disabled={mktSearching || mktQuery.trim().length < 2}
            style={{ fontSize: 12, whiteSpace: 'nowrap' }}
          >
            {mktSearching ? '…' : '搜索'}
          </button>
        </div>

        {mktResults.length > 0 && (
          <div style={{ maxHeight: 280, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {mktResults.map((s) => (
              <div
                key={`${s.owner}/${s.slug}`}
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: '1px solid #2a2f3a',
                  background: '#141821',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 12 }}>{s.name}</strong>
                  {isInstalled(s.slug) ? (
                    <span style={{ fontSize: 10, color: '#4caf50' }}>已安装</span>
                  ) : (
                    <button
                      type="button"
                      disabled={mktInstalling === s.slug}
                      onClick={() => void installMarketplaceSkill(s)}
                      style={{ fontSize: 11, padding: '2px 8px' }}
                    >
                      {mktInstalling === s.slug ? '安装中…' : '安装'}
                    </button>
                  )}
                </div>
                <div style={{ opacity: 0.7, marginTop: 2, lineHeight: 1.4 }}>
                  {s.description.length > 80 ? s.description.slice(0, 80) + '…' : s.description}
                </div>
                <div style={{ opacity: 0.5, marginTop: 2, fontSize: 10 }}>
                  {s.source_repo && <span>{s.source_repo}</span>}
                  {s.total_installs > 0 && <span> · {s.total_installs.toLocaleString()} 安装</span>}
                </div>
              </div>
            ))}
          </div>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid #2a2f3a', margin: '4px 0' }} />

        {/* ========== Local Catalog ========== */}
        {catalog.length > 0 && (
          <>
            <strong style={{ fontSize: 13 }}>本地目录</strong>
            <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', gap: 4 }}>
                <select
                  value={installRef}
                  onChange={(e) => setInstallRef(e.target.value)}
                  style={{ flex: 1, background: '#0f1117', color: 'inherit', border: '1px solid #2a2f3a', fontSize: 12 }}
                >
                  {catalog.map((c) => (
                    <option key={c.skill_ref} value={c.skill_ref}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={() => void installLocalSkill()} style={{ fontSize: 12 }}>
                  安装
                </button>
              </div>
            </div>
          </>
        )}

        <hr style={{ border: 'none', borderTop: '1px solid #2a2f3a', margin: '4px 0' }} />

        {/* ========== Installed Skills ========== */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 13 }}>已安装 ({installed.length})</strong>
          <button type="button" onClick={() => void syncSkills()} style={{ fontSize: 11 }}>
            同步
          </button>
        </div>
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 12 }}>
          {installed.map((s) => (
            <li
              key={s.skill_id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 4,
                marginBottom: 4,
                padding: '4px 0',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.name} <span style={{ opacity: 0.5 }}>v{s.version}</span>
              </span>
              <button type="button" style={{ fontSize: 11, flexShrink: 0 }} onClick={() => void uninstallSkill(s.skill_id)}>
                卸载
              </button>
            </li>
          ))}
        </ul>
        {agentsPreview && (
          <details style={{ opacity: 0.85, fontSize: 12 }}>
            <summary>AGENTS.md 预览</summary>
            <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10, marginTop: 6 }}>{agentsPreview}</pre>
          </details>
        )}
      </aside>
      <main style={{ display: 'flex', flexDirection: 'column', padding: 16, gap: 12 }}>
        <header style={{ fontSize: 14, opacity: 0.85 }}>{status}</header>

        {chatMode === 'copilotkit' ? (
          <div style={{ flex: 1, overflow: 'hidden', borderRadius: 8, border: '1px solid #2a2f3a' }}>
            <CopilotChat
              labels={{
                title: 'Agent Terminal',
                initial: '你好！我是 Agent Terminal 助手。有什么可以帮你的吗？',
              }}
              className="copilotkit-chat-panel"
            />
          </div>
        ) : (
          <>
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
              {!activeId && <p>请选择或创建会话。当前链路为 OpenCode + 内网受控技能源。</p>}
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
                disabled={!activeId || !!streaming}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())}
              />
              {streaming ? (
                <button
                  type="button"
                  disabled={aborting}
                  onClick={() => void abortGeneration()}
                  style={{ background: '#c0392b', color: '#fff', border: 'none', borderRadius: 6, padding: '10px 16px', cursor: aborting ? 'wait' : 'pointer' }}
                >
                  {aborting ? '停止中…' : '停止'}
                </button>
              ) : (
                <button type="button" disabled={!activeId} onClick={() => void send()}>
                  发送
                </button>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
