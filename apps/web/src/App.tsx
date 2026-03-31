import { useCallback, useEffect, useRef, useState } from 'react'
import { apiHeaders, apiUrl, SSE_ACCESS_TOKEN } from './api-config.js'

type SessionRow = { session_id: string; title: string; created_at: string; sandbox_id: string }
type MessageRow = { message_id: string; role: string; content: string; created_at: string }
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
type ThemeMode = 'dark' | 'light'
type McpServer = {
  id: string
  name: string
  url: string
  created_at: string
  opencode_status?: string
  transport?: 'remote' | 'stdio'
  command?: string
  args?: string[]
  env?: Record<string, string>
}
type McpMode = 'remote' | 'stdio' | 'json'
type SettingsTab = 'skills' | 'mcp'

const MESSAGE_WINDOW_STEP = 120
const SESSION_CACHE_MAX = 20

async function parseApiError(r: Response): Promise<string> {
  try {
    const j = (await r.json()) as { message?: string; code?: string }
    return j.message ?? j.code ?? `${r.status} ${r.statusText}`
  } catch {
    return `${r.status} ${r.statusText}`
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = window.localStorage.getItem('at-theme')
      return saved === 'light' ? 'light' : 'dark'
    } catch {
      return 'dark'
    }
  })
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageRow[]>([])
  const [visibleMsgCount, setVisibleMsgCount] = useState(MESSAGE_WINDOW_STEP)
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState('')
  const [aborting, setAborting] = useState(false)
  const [status, setStatus] = useState('')
  const [installed, setInstalled] = useState<InstalledSkill[]>([])
  const [pendingPerm, setPendingPerm] = useState<PendingPerm | null>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const [mcpServers, setMcpServers] = useState<McpServer[]>([])
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpMode, setMcpMode] = useState<McpMode>('remote')
  const [mcpCommand, setMcpCommand] = useState('npx')
  const [mcpArgsText, setMcpArgsText] = useState('["-y", "@amap/amap-maps-mcp-server"]')
  const [mcpEnvText, setMcpEnvText] = useState('{\n  "AMAP_MAPS_API_KEY": "api_key"\n}')
  const [mcpJsonText, setMcpJsonText] = useState('')
  const [mcpBusy, setMcpBusy] = useState(false)
  const esRef = useRef<EventSource | null>(null)
  const sseRetryTimerRef = useRef<number | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const loadSessionAbortRef = useRef<AbortController | null>(null)
  const mktSearchAbortRef = useRef<AbortController | null>(null)
  const sessionMessagesCacheRef = useRef<Map<string, MessageRow[]>>(new Map())

  // Settings modal state
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('skills')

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

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try { window.localStorage.setItem('at-theme', theme) } catch { /* Safari private mode */ }
  }, [theme])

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
    const cached = sessionMessagesCacheRef.current.get(id)
    if (cached) {
      setMessages(cached)
      setVisibleMsgCount(MESSAGE_WINDOW_STEP)
    }

    loadSessionAbortRef.current?.abort()
    const controller = new AbortController()
    loadSessionAbortRef.current = controller

    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${id}`), {
        headers: apiHeaders(),
        signal: controller.signal,
      })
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
      const rows = Array.isArray(j.messages) ? j.messages : []
      sessionMessagesCacheRef.current.set(id, rows)
      setMessages(rows)
      setVisibleMsgCount(MESSAGE_WINDOW_STEP)
      return rows
    } catch (err) {
      if ((err as Error).name === 'AbortError') return null
      setStatus('加载会话失败: 网络错误')
      return null
    }
  }, [])

  const refreshSkills = useCallback(async () => {
    const s = await fetch(apiUrl('/api/v1/skills'), { headers: apiHeaders() })
    if (!s.ok) {
      setInstalled([])
      setStatus(`技能信息加载失败: ${await parseApiError(s)}`)
      return
    }
    const sj = (await s.json()) as { installed: InstalledSkill[] }
    const installedRows = Array.isArray(sj.installed) ? sj.installed : []
    setInstalled(installedRows)
  }, [])

  const refreshMcpServers = useCallback(async () => {
    const r = await fetch(apiUrl('/api/v1/mcp/servers'), { headers: apiHeaders() })
    if (!r.ok) {
      setMcpServers([])
      setStatus(`MCP 列表加载失败: ${await parseApiError(r)}`)
      return
    }
    const j = (await r.json()) as { servers: McpServer[] }
    setMcpServers(Array.isArray(j.servers) ? j.servers : [])
  }, [])

  useEffect(() => {
    void refreshSessions()
    void refreshSkills()
    void refreshMcpServers()
  }, [refreshMcpServers, refreshSessions, refreshSkills])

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
      es.addEventListener('permission.resolved', (ev) => {
        void ev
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

  useEffect(() => {
    if (!activeId) return
    const cache = sessionMessagesCacheRef.current
    cache.delete(activeId)
    cache.set(activeId, messages)
    if (cache.size > SESSION_CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest) cache.delete(oldest)
    }
  }, [activeId, messages])

  async function createSession() {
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
      setMessages([])
      setVisibleMsgCount(MESSAGE_WINDOW_STEP)
      sessionMessagesCacheRef.current.set(j.session_id, [])
      setStatus('已创建会话')
    } catch {
      setStatus('创建会话失败: 网络错误')
    }
  }

  async function selectSession(id: string) {
    setActiveId(id)
    const rows = await loadSession(id)
    if (rows) setStatus('已切换会话')
  }

  async function removeSession(id: string) {
    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${id}`), { method: 'DELETE', headers: apiHeaders() })
      if (!r.ok && r.status !== 204) {
        setStatus(`删除会话失败: ${await parseApiError(r)}`)
        return
      }
    } catch {
      setStatus('删除会话失败: 网络错误')
      return
    }
    sessionMessagesCacheRef.current.delete(id)
    if (activeId === id) {
      setActiveId(null)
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

  async function searchMarketplace() {
    if (!mktQuery.trim() || mktQuery.trim().length < 2) {
      setStatus('搜索关键词至少需要 2 个字符')
      return
    }
    setMktSearching(true)
    setMktResults([])
    mktSearchAbortRef.current?.abort()
    const controller = new AbortController()
    mktSearchAbortRef.current = controller
    try {
      const r = await fetch(apiUrl(`/api/v1/skills/marketplace/search?q=${encodeURIComponent(mktQuery.trim())}`), {
        headers: apiHeaders(),
        signal: controller.signal,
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
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setStatus('搜索请求失败')
      }
    } finally {
      if (mktSearchAbortRef.current === controller) {
        setMktSearching(false)
      }
    }
  }

  useEffect(() => {
    return () => {
      loadSessionAbortRef.current?.abort()
      mktSearchAbortRef.current?.abort()
    }
  }, [])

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

  async function summarizeSession() {
    if (!activeId || actionBusy) return
    setActionBusy(true)
    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${activeId}/summarize`), {
        method: 'POST',
        headers: apiHeaders(),
      })
      if (!r.ok) {
        setStatus(`摘要失败: ${await parseApiError(r)}`)
        return
      }
      setStatus('会话摘要完成，后续上下文已压缩')
      await loadSession(activeId)
    } finally {
      setActionBusy(false)
    }
  }

  async function revertLastTurn() {
    if (!activeId || actionBusy) return
    setActionBusy(true)
    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${activeId}/messages/revert`), {
        method: 'POST',
        headers: apiHeaders(),
      })
      if (!r.ok) {
        setStatus(`回退失败: ${await parseApiError(r)}`)
        return
      }
      await loadSession(activeId)
      setStatus('已回退最近一轮消息')
    } finally {
      setActionBusy(false)
    }
  }

  async function unrevertLastTurn() {
    if (!activeId || actionBusy) return
    setActionBusy(true)
    try {
      const r = await fetch(apiUrl(`/api/v1/sessions/${activeId}/messages/unrevert`), {
        method: 'POST',
        headers: apiHeaders(),
      })
      if (!r.ok) {
        setStatus(`恢复失败: ${await parseApiError(r)}`)
        return
      }
      await loadSession(activeId)
      setStatus('已恢复最近一次回退')
    } finally {
      setActionBusy(false)
    }
  }

  async function addMcpServer() {
    if (mcpBusy) return
    setMcpBusy(true)
    try {
      let body: Record<string, unknown> = {}
      if (mcpMode === 'remote') {
        if (!mcpName.trim() || !mcpUrl.trim()) { setStatus('请填写 MCP 名称和 URL'); return }
        body = { name: mcpName.trim(), url: mcpUrl.trim() }
      } else if (mcpMode === 'stdio') {
        if (!mcpName.trim() || !mcpCommand.trim()) { setStatus('请填写 MCP 名称和命令'); return }
        let args: string[] = []
        let env: Record<string, string> = {}
        try {
          const parsedArgs = JSON.parse(mcpArgsText) as unknown
          if (!Array.isArray(parsedArgs) || parsedArgs.some((x) => typeof x !== 'string')) {
            setStatus('MCP 参数格式错误：args 必须是字符串数组 JSON')
            return
          }
          args = parsedArgs
        } catch {
          setStatus('MCP 参数格式错误：args 必须是 JSON 数组')
          return
        }
        try {
          const parsedEnv = JSON.parse(mcpEnvText) as unknown
          if (!parsedEnv || typeof parsedEnv !== 'object' || Array.isArray(parsedEnv)) {
            setStatus('MCP 环境变量格式错误：env 必须是 JSON 对象')
            return
          }
          const entries = Object.entries(parsedEnv as Record<string, unknown>)
          if (entries.some((entry) => typeof entry[1] !== 'string')) {
            setStatus('MCP 环境变量格式错误：env 的值必须是字符串')
            return
          }
          env = Object.fromEntries(entries as [string, string][])
        } catch {
          setStatus('MCP 环境变量格式错误：env 必须是 JSON 对象')
          return
        }
        body = { name: mcpName.trim(), command: mcpCommand.trim(), args, env }
      } else {
        if (!mcpJsonText.trim()) { setStatus('请填写 MCP JSON 配置'); return }
        try {
          const parsed = JSON.parse(mcpJsonText) as unknown
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            setStatus('MCP JSON 配置格式错误：需要对象')
            return
          }
          body = parsed as Record<string, unknown>
        } catch {
          setStatus('MCP JSON 配置解析失败')
          return
        }
      }
      const r = await fetch(apiUrl('/api/v1/mcp/servers'), {
        method: 'POST',
        headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok) {
        setStatus(`添加 MCP 失败: ${await parseApiError(r)}`)
        return
      }
      setMcpName('')
      setMcpUrl('')
      setMcpJsonText('')
      await refreshMcpServers()
      setStatus('MCP 服务器已添加')
    } finally {
      setMcpBusy(false)
    }
  }

  async function removeMcpServer(id: string) {
    const r = await fetch(apiUrl(`/api/v1/mcp/servers/${id}`), {
      method: 'DELETE',
      headers: apiHeaders(),
    })
    if (!r.ok && r.status !== 204) {
      setStatus(`移除 MCP 失败: ${await parseApiError(r)}`)
      return
    }
    await refreshMcpServers()
    setStatus('MCP 服务器已移除')
  }

  const isInstalled = (slug: string) => installed.some((s) => s.source_ref === slug || s.skill_id === slug)

  const visibleMessages = messages.slice(-visibleMsgCount)
  const hasOlderMessages = messages.length > visibleMessages.length
  const activeSessionTitle = sessions.find((s) => s.session_id === activeId)?.title || '未选择会话'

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
        <div className="at-seg at-seg--theme" role="tablist" aria-label="主题切换">
          <button
            type="button"
            className={`at-seg__btn${theme === 'dark' ? ' at-seg__btn--on' : ''}`}
            onClick={() => setTheme('dark')}
          >
            暗黑
          </button>
          <button
            type="button"
            className={`at-seg__btn${theme === 'light' ? ' at-seg__btn--on' : ''}`}
            onClick={() => setTheme('light')}
          >
            光亮
          </button>
        </div>
        <button
          type="button"
          className="at-btn at-btn--block"
          onClick={() => void createSession()}
        >
          新建会话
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

        <div className="at-sidebar-bottom">
          <hr className="at-hr" />
          <div className="at-sidebar-stats">
            <span className="at-sidebar-stat">
              <span className="at-sidebar-stat__icon">⚙</span>
              技能 {installed.length} · MCP {mcpServers.length}
            </span>
          </div>
          <button
            type="button"
            className="at-btn at-btn--block at-btn--settings"
            onClick={() => setSettingsOpen(true)}
          >
            设置
          </button>
        </div>
      </aside>

      {/* ========== Settings Modal ========== */}
      {settingsOpen && (
        <div className="at-settings-overlay" onClick={() => setSettingsOpen(false)}>
          <div className="at-settings-modal" onClick={(e) => e.stopPropagation()}>
            <div className="at-settings-header">
              <h2 className="at-settings-title">设置</h2>
              <button
                type="button"
                className="at-settings-close"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
              >
                ✕
              </button>
            </div>

            <div className="at-settings-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                className={`at-settings-tab${settingsTab === 'skills' ? ' at-settings-tab--active' : ''}`}
                onClick={() => setSettingsTab('skills')}
              >
                技能管理
                <span className="at-settings-tab__count">{installed.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                className={`at-settings-tab${settingsTab === 'mcp' ? ' at-settings-tab--active' : ''}`}
                onClick={() => setSettingsTab('mcp')}
              >
                MCP 服务
                <span className="at-settings-tab__count">{mcpServers.length}</span>
              </button>
            </div>

            <div className="at-settings-body">
              {/* ---- Skills Tab ---- */}
              {settingsTab === 'skills' && (
                <>
                  <section className="at-settings-section">
                    <h3 className="at-settings-section__title">AI Marketplace</h3>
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
                      <div className="at-settings-mkt-grid">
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
                              {s.description.length > 120 ? s.description.slice(0, 120) + '…' : s.description}
                            </div>
                            <div className="at-mkt-tile__foot">
                              {s.source_repo && <span>{s.source_repo}</span>}
                              {s.total_installs > 0 && <span> · {s.total_installs.toLocaleString()} 安装</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="at-settings-section">
                    <div className="at-settings-section__head">
                      <h3 className="at-settings-section__title">已安装技能</h3>
                      <button type="button" className="at-btn at-btn--sm" onClick={() => void refreshSkills()}>
                        刷新
                      </button>
                    </div>
                    {installed.length === 0 ? (
                      <p className="at-settings-empty">暂无已安装技能，可通过上方市场搜索安装。</p>
                    ) : (
                      <div className="at-settings-skill-list">
                        {installed.map((s) => (
                          <div key={s.skill_id} className="at-settings-skill-card">
                            <div className="at-settings-skill-card__info">
                              <strong>{s.name}</strong>
                              <span className="at-version">v{s.version}</span>
                              <div className="at-settings-skill-card__meta">
                                来源: {s.source_ref} · 安装于 {new Date(s.installed_at).toLocaleDateString()}
                              </div>
                            </div>
                            <button type="button" className="at-btn at-btn--sm" onClick={() => void uninstallSkill(s.skill_id)}>
                              卸载
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {/* ---- MCP Tab ---- */}
              {settingsTab === 'mcp' && (
                <>
                  <section className="at-settings-section">
                    <h3 className="at-settings-section__title">添加 MCP 服务器</h3>
                    <div className="at-seg" role="tablist" aria-label="MCP 添加方式">
                      <button
                        type="button"
                        className={`at-seg__btn${mcpMode === 'remote' ? ' at-seg__btn--on' : ''}`}
                        onClick={() => setMcpMode('remote')}
                      >
                        URL
                      </button>
                      <button
                        type="button"
                        className={`at-seg__btn${mcpMode === 'stdio' ? ' at-seg__btn--on' : ''}`}
                        onClick={() => setMcpMode('stdio')}
                      >
                        命令
                      </button>
                      <button
                        type="button"
                        className={`at-seg__btn${mcpMode === 'json' ? ' at-seg__btn--on' : ''}`}
                        onClick={() => setMcpMode('json')}
                      >
                        JSON
                      </button>
                    </div>
                    <div className="at-col">
                      {mcpMode !== 'json' && (
                        <input
                          className="at-field"
                          placeholder="server 名称（如 amap-maps）"
                          value={mcpName}
                          onChange={(e) => setMcpName(e.target.value)}
                        />
                      )}
                      {mcpMode === 'remote' && (
                        <input
                          className="at-field"
                          placeholder="server URL（http(s)://...）"
                          value={mcpUrl}
                          onChange={(e) => setMcpUrl(e.target.value)}
                        />
                      )}
                      {mcpMode === 'stdio' && (
                        <>
                          <input
                            className="at-field"
                            placeholder="command（如 npx）"
                            value={mcpCommand}
                            onChange={(e) => setMcpCommand(e.target.value)}
                          />
                          <textarea
                            className="at-field at-field--textarea"
                            placeholder='args（JSON 数组，如 ["-y","@amap/amap-maps-mcp-server"]）'
                            value={mcpArgsText}
                            onChange={(e) => setMcpArgsText(e.target.value)}
                          />
                          <textarea
                            className="at-field at-field--textarea"
                            placeholder='env（JSON 对象，如 {"AMAP_MAPS_API_KEY":"xxx"}）'
                            value={mcpEnvText}
                            onChange={(e) => setMcpEnvText(e.target.value)}
                          />
                        </>
                      )}
                      {mcpMode === 'json' && (
                        <textarea
                          className="at-field at-field--textarea"
                          placeholder={'可直接粘贴 mcpServers JSON（支持单 server）'}
                          value={mcpJsonText}
                          onChange={(e) => setMcpJsonText(e.target.value)}
                        />
                      )}
                      <button
                        type="button"
                        className="at-btn at-btn--block"
                        disabled={
                          mcpBusy ||
                          (mcpMode === 'remote' && (!mcpName.trim() || !mcpUrl.trim())) ||
                          (mcpMode === 'stdio' && (!mcpName.trim() || !mcpCommand.trim())) ||
                          (mcpMode === 'json' && !mcpJsonText.trim())
                        }
                        onClick={() => void addMcpServer()}
                      >
                        {mcpBusy ? '提交中…' : '添加 MCP'}
                      </button>
                    </div>
                  </section>

                  <section className="at-settings-section">
                    <div className="at-settings-section__head">
                      <h3 className="at-settings-section__title">已连接服务</h3>
                      <button type="button" className="at-btn at-btn--sm" onClick={() => void refreshMcpServers()}>
                        刷新
                      </button>
                    </div>
                    {mcpServers.length === 0 ? (
                      <p className="at-settings-empty">暂无已连接的 MCP 服务器。</p>
                    ) : (
                      <div className="at-settings-mcp-list">
                        {mcpServers.map((m) => (
                          <div key={m.id} className="at-settings-mcp-card">
                            <div className="at-settings-mcp-card__head">
                              <span className="at-settings-mcp-card__name">
                                {m.name}
                                <span className={`at-status-dot at-status-dot--${m.opencode_status === 'connected' ? 'ok' : 'warn'}`} />
                              </span>
                              <button type="button" className="at-btn at-btn--sm" onClick={() => void removeMcpServer(m.id)}>
                                断开
                              </button>
                            </div>
                            <div className="at-settings-mcp-card__detail">
                              <span className="at-settings-mcp-card__transport">
                                {m.transport === 'stdio' ? '命令' : '远程'}
                              </span>
                              <span className="at-settings-mcp-card__addr">
                                {m.transport === 'stdio'
                                  ? `${m.command || 'command'} ${(m.args || []).join(' ')}`.trim()
                                  : m.url || '—'}
                              </span>
                            </div>
                            {m.transport === 'stdio' && m.env && Object.keys(m.env).length > 0 && (
                              <div className="at-settings-mcp-card__env">
                                环境变量: {Object.keys(m.env).join(', ')}
                              </div>
                            )}
                            <div className="at-settings-mcp-card__time">
                              添加于 {new Date(m.created_at).toLocaleDateString()}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      <main className="at-main">
        <header className="at-main-head">
          <div>
            <p className="at-main-kicker">智能工作台</p>
            <h1 className="at-main-title">{activeSessionTitle}</h1>
          </div>
          <div className="at-status-chip">{status || '系统就绪，开始你的下一步任务。'}</div>
        </header>
        {/* 会话摘要/回退/恢复按钮暂时隐藏
        {activeId && (
          <div className="at-top-actions">
            <button type="button" className="at-btn at-btn--sm" disabled={actionBusy} onClick={() => void summarizeSession()}>
              会话摘要
            </button>
            <button type="button" className="at-btn at-btn--sm" disabled={actionBusy} onClick={() => void revertLastTurn()}>
              回退上一轮
            </button>
            <button type="button" className="at-btn at-btn--sm" disabled={actionBusy} onClick={() => void unrevertLastTurn()}>
              恢复回退
            </button>
          </div>
        )}
        */}
        <div className="at-thread">
          <div className="at-thread-inner">
            {!activeId && (
              <div className="at-thread__empty">
                <p>请选择或创建会话。先创建一个会话，再开始提问、安装技能或配置 MCP。</p>
                <button type="button" className="at-btn" onClick={() => void createSession()}>
                  创建首个会话
                </button>
              </div>
            )}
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
              <div key={m.message_id} className={`at-msg at-msg--${m.role === 'user' ? 'user' : 'assistant'}`}>
                <div className="at-msg__role">{m.role === 'user' ? '你' : '助手'}</div>
                <div className="at-msg__body">{m.content}</div>
              </div>
            ))}
            {streaming && (
              <div className="at-stream">
                <div className="at-msg__role">助手（生成中）</div>
                <div className="at-msg__body">{streaming}</div>
              </div>
            )}
          </div>
        </div>
        <div className="at-composer">
          <div className="at-composer__editor">
            <textarea
              className="at-composer__input"
              placeholder={activeId ? '输入消息，描述你的目标、问题或需要执行的任务…' : '先选择会话'}
              value={draft}
              rows={2}
              disabled={!activeId || !!streaming}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void send())}
            />
            <div className="at-composer__hint">
              <span>Enter 发送 / Shift+Enter 换行</span>
              <span>{draft.length} 字</span>
            </div>
          </div>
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
      </main>
    </div>
  )
}
