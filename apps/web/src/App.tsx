import { useCallback, useEffect, useRef, useState } from 'react'
import { CopilotChat } from '@copilotkit/react-ui'
import { useCopilotContext } from '@copilotkit/react-core'
import { apiHeaders, apiUrl, SSE_ACCESS_TOKEN } from './api-config.js'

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
type MessageDoneEvent = { role?: string; content?: string; session_id?: string; trace_id?: string }

const MESSAGE_WINDOW_STEP = 120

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
  const { setThreadId } = useCopilotContext()
  const [chatMode, setChatMode] = useState<ChatMode>('custom')
  const [copilotChatKey, setCopilotChatKey] = useState(() => crypto.randomUUID())
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageRow[]>([])
  const [visibleMsgCount, setVisibleMsgCount] = useState(MESSAGE_WINDOW_STEP)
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

  // Marketplace state
  const [mktQuery, setMktQuery] = useState('')
  const [mktResults, setMktResults] = useState<MarketplaceResult[]>([])
  const [mktSearching, setMktSearching] = useState(false)
  const [mktInstalling, setMktInstalling] = useState<string | null>(null)

  const appendMessage = useCallback((row: MessageRow) => {
    setMessages((prev) => [...prev, row])
  }, [])

  useEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  const refreshSessions = useCallback(async (options?: { silent?: boolean }) => {
    const r = await fetch(apiUrl('/api/v1/sessions'), { headers: apiHeaders() })
    if (!r.ok) {
      if (!options?.silent) {
        setSessions([])
        setStatus(`会话列表加载失败: ${await parseApiError(r)}`)
      }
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
    setVisibleMsgCount(MESSAGE_WINDOW_STEP)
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
    if (chatMode !== 'copilotkit') return
    // CopilotKit may lazily create a session on first turn; poll sidebar list silently.
    const timer = window.setInterval(() => {
      void refreshSessions({ silent: true })
    }, 2500)
    return () => window.clearInterval(timer)
  }, [chatMode, refreshSessions])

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
      es.addEventListener('message.done', (event) => {
        try {
          const data = JSON.parse((event as MessageEvent).data) as MessageDoneEvent
          if (data.session_id && data.session_id !== activeIdRef.current) return
          if (data.content) {
            const now = new Date().toISOString()
            const messageId = data.trace_id ? `asst-${data.trace_id}` : `asst-${crypto.randomUUID()}`
            setMessages((prev) => {
              if (prev.some((m) => m.message_id === messageId)) return prev
              return [
                ...prev,
                {
                  message_id: messageId,
                  role: data.role || 'assistant',
                  content: data.content,
                  created_at: now,
                },
              ]
            })
          } else {
            setStatus('回复完成，但内容为空')
          }
        } catch {
          // Fallback to full reload only if payload is malformed.
          void loadSession(activeId)
        }
        setStreaming('')
      })
      es.addEventListener('session.title_updated', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as { session_id?: string; title?: string }
          if (data.session_id && data.title) {
            setSessions((prev) =>
              prev.map((s) => (s.session_id === data.session_id ? { ...s, title: data.title! } : s)),
            )
          }
        } catch {
          /* ignore */
        }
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

  async function createSession(targetMode: ChatMode = chatMode) {
    try {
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
      if (targetMode === 'copilotkit') {
        setThreadId(j.session_id)
        setCopilotChatKey(j.session_id)
        setStatus('已创建会话')
      } else {
        setMessages([])
        setVisibleMsgCount(MESSAGE_WINDOW_STEP)
        setStatus('已创建会话')
      }
    } catch {
      setStatus('创建会话失败: 网络错误')
    }
  }

  async function selectSession(id: string) {
    setActiveId(id)
    if (chatMode === 'copilotkit') {
      setThreadId(id)
      setCopilotChatKey(id)
      setStatus('已切换会话')
      return
    }
    const rows = await loadSession(id)
    if (rows) setStatus('已切换会话')
  }

  async function removeSession(id: string) {
    await fetch(apiUrl(`/api/v1/sessions/${id}`), { method: 'DELETE', headers: apiHeaders() })
    if (activeId === id) {
      setActiveId(null)
      if (chatMode === 'copilotkit') {
        const freshThreadId = crypto.randomUUID()
        setThreadId(freshThreadId)
        setCopilotChatKey(freshThreadId)
      }
      setMessages([])
      setVisibleMsgCount(MESSAGE_WINDOW_STEP)
    }
    await refreshSessions()
  }

  async function send() {
    if (!activeId || !draft.trim()) return
    const sessionId = activeId
    const text = draft.trim()
    setDraft('')
    setStreaming('')
    const now = new Date().toISOString()
    appendMessage({
      message_id: `user-${crypto.randomUUID()}`,
      role: 'user',
      content: text,
      created_at: now,
    })

    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${sessionId}/messages`), {
        method: 'POST',
        headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text }),
      })
      if (!r.ok) {
        setStatus(`发送失败: ${await parseApiError(r)}`)
        await loadSession(sessionId)
        return
      }
      const j = (await r.json()) as { skill_versions?: Record<string, string> }
      const sv = j.skill_versions && Object.keys(j.skill_versions).length ? JSON.stringify(j.skill_versions) : ''
      setStatus(sv ? `已提交；当前技能版本 ${sv}` : '已提交，等待流式回复…')
    } catch {
      setStatus('发送失败: 网络错误')
      await loadSession(sessionId)
    }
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
      setMktResults([])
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

  function createCopilotConversation() {
    void createSession('copilotkit')
  }

  const isInstalled = (slug: string) => installed.some((s) => s.source_ref === slug || s.skill_id === slug)

  const visibleMessages = messages.slice(-visibleMsgCount)
  const hasOlderMessages = messages.length > visibleMessages.length

  return (
    <div className="at-app">
      {pendingPerm && (
        <div className="at-perm-overlay">
          <div className="at-perm-card">
            <strong>工具权限确认</strong>
            <p>{pendingPerm.reason}</p>
            <p className="at-perm-meta">
              tool: {pendingPerm.tool_name} · id: {pendingPerm.request_id.slice(0, 8)}…
            </p>
            <div className="at-perm-actions">
              <button type="button" className="at-btn at-btn--danger" onClick={() => void resolvePermission(true)}>
                允许
              </button>
              <button type="button" className="at-btn" onClick={() => void resolvePermission(false)}>
                拒绝
              </button>
            </div>
          </div>
        </div>
      )}
      <aside className="at-sidebar">
        <strong className="at-brand">Agent Terminal</strong>
        <span className="at-meta">沙箱: {sandbox || '…'}</span>
        <div className="at-seg">
          <button
            type="button"
            className={`at-seg__btn${chatMode === 'custom' ? ' at-seg__btn--on' : ''}`}
            onClick={() => setChatMode('custom')}
          >
            自研面板
          </button>
          <button
            type="button"
            className={`at-seg__btn${chatMode === 'copilotkit' ? ' at-seg__btn--on' : ''}`}
            onClick={() => setChatMode('copilotkit')}
          >
            CopilotChat
          </button>
        </div>
        <button
          type="button"
          className="at-btn at-btn--block"
          onClick={() => (chatMode === 'copilotkit' ? createCopilotConversation() : void createSession())}
        >
          新建会话
        </button>
        <button type="button" className="at-btn at-btn--block" onClick={() => void refreshSessions()}>
          刷新列表
        </button>
        <strong className="at-section-label">会话历史</strong>
        <ul className="at-session-list">
          {sessions.map((s) => (
            <li
              key={s.session_id}
              className={`at-session-item${s.session_id === activeId ? ' at-session-item--active' : ''}`}
            >
              <button type="button" className="at-session-title" onClick={() => void selectSession(s.session_id)}>
                {s.title}
              </button>
              <button type="button" className="at-btn at-btn--sm at-session-del" onClick={() => void removeSession(s.session_id)}>
                删除
              </button>
            </li>
          ))}
        </ul>

        <hr className="at-hr" />

        {/* ========== AI Marketplace Search ========== */}
        <strong className="at-section-label">AI Marketplace</strong>
        <div className="at-row">
          <input
            className="at-field"
            placeholder="搜索技能…"
            value={mktQuery}
            onChange={(e) => setMktQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void searchMarketplace()}
          />
          <button
            type="button"
            className="at-btn"
            onClick={() => void searchMarketplace()}
            disabled={mktSearching || mktQuery.trim().length < 2}
          >
            {mktSearching ? '…' : '搜索'}
          </button>
        </div>

        {mktResults.length > 0 && (
          <div className="at-mkt-scroll">
            {mktResults.map((s) => (
              <div key={`${s.owner}/${s.slug}`} className="at-mkt-tile">
                <div className="at-mkt-tile__head">
                  <strong className="at-mkt-tile__name">{s.name}</strong>
                  {isInstalled(s.slug) ? (
                    <span className="at-badge">已安装</span>
                  ) : (
                    <button
                      type="button"
                      className="at-btn at-btn--sm"
                      disabled={mktInstalling === s.slug}
                      onClick={() => void installMarketplaceSkill(s)}
                    >
                      {mktInstalling === s.slug ? '安装中…' : '安装'}
                    </button>
                  )}
                </div>
                <div className="at-mkt-tile__desc">
                  {s.description.length > 80 ? s.description.slice(0, 80) + '…' : s.description}
                </div>
                <div className="at-mkt-tile__foot">
                  {s.source_repo && <span>{s.source_repo}</span>}
                  {s.total_installs > 0 && <span> · {s.total_installs.toLocaleString()} 安装</span>}
                </div>
              </div>
            ))}
          </div>
        )}

        <hr className="at-hr" />

        {/* ========== Local Catalog ========== */}
        {catalog.length > 0 && (
          <>
            <strong className="at-section-label">本地目录</strong>
            <div className="at-row">
              <select className="at-select" value={installRef} onChange={(e) => setInstallRef(e.target.value)}>
                {catalog.map((c) => (
                  <option key={c.skill_ref} value={c.skill_ref}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button type="button" className="at-btn" onClick={() => void installLocalSkill()}>
                安装
              </button>
            </div>
          </>
        )}

        <hr className="at-hr" />

        {/* ========== Installed Skills ========== */}
        <div className="at-installed-head">
          <strong className="at-section-label">已安装 ({installed.length})</strong>
          <button type="button" className="at-btn at-btn--sm" onClick={() => void syncSkills()}>
            同步
          </button>
        </div>
        <ul className="at-installed-list">
          {installed.map((s) => (
            <li key={s.skill_id}>
              <span className="at-installed-name">
                {s.name} <span className="at-version">v{s.version}</span>
              </span>
              <button type="button" className="at-btn at-btn--sm" onClick={() => void uninstallSkill(s.skill_id)}>
                卸载
              </button>
            </li>
          ))}
        </ul>
        {agentsPreview && (
          <details className="at-details">
            <summary>AGENTS.md 预览</summary>
            <pre>{agentsPreview}</pre>
          </details>
        )}
      </aside>
      <main className="at-main">
        <header className="at-status">{status}</header>

        {chatMode === 'copilotkit' ? (
          <div className="at-chat-frame">
            <CopilotChat
              key={copilotChatKey}
              labels={{
                title: 'Agent Terminal',
                initial: '你好！我是 Agent Terminal 助手。有什么可以帮你的吗？',
              }}
              className="copilotkit-chat-panel"
            />
          </div>
        ) : (
          <>
            <div className="at-thread">
              {!activeId && <p className="at-thread__empty">请选择或创建会话。当前链路为 OpenCode + 内网受控技能源。</p>}
              {hasOlderMessages && (
                <button
                  type="button"
                  className="at-btn at-btn--sm"
                  onClick={() => setVisibleMsgCount((v) => v + MESSAGE_WINDOW_STEP)}
                >
                  加载更早消息（剩余 {messages.length - visibleMessages.length}）
                </button>
              )}
              {visibleMessages.map((m) => (
                <div key={m.message_id} className="at-msg">
                  <div className="at-msg__role">{m.role}</div>
                  <div className="at-msg__body">{m.content}</div>
                </div>
              ))}
              {streaming && (
                <div className="at-stream">
                  <div className="at-msg__role">assistant (streaming)</div>
                  <div className="at-msg__body">{streaming}</div>
                </div>
              )}
            </div>
            <div className="at-composer">
              <input
                className="at-composer__input"
                placeholder={activeId ? '输入消息…' : '先选择会话'}
                value={draft}
                disabled={!activeId || !!streaming}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())}
              />
              {streaming ? (
                <button
                  type="button"
                  className="at-btn at-btn--danger"
                  disabled={aborting}
                  onClick={() => void abortGeneration()}
                >
                  {aborting ? '停止中…' : '停止'}
                </button>
              ) : (
                <button type="button" className="at-btn" disabled={!activeId} onClick={() => void send()}>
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
