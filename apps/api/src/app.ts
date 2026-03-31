import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { SessionStore } from './store.js'
import type { SqliteSessionStore } from './sqlite-store.js'
import { SessionSseHub } from './hub.js'
import { runOpencodeAgentTurn, opencodeBackendEnabled } from './opencode-agent.js'
import type { OpencodeSseBridge } from './opencode-sse-bridge.js'
import {
  readOpencodeConfig,
  resolveUserOpencodeConfig,
  opencodeDeleteSession,
  opencodeCreateSession,
  opencodeGlobalHealth,
  opencodePermissionReply,
  opencodeAbortSession,
  opencodeListPendingPermissions,
  opencodeSummarize,
  opencodeRevertMessage,
  opencodeUnrevertMessage,
  type OpencodeClientConfig,
} from './opencode-client.js'
import { opencodeListSessionMessages } from './opencode-messages.js'
import { opencodeMcpAdd, opencodeMcpDisconnect, opencodeMcpListServers } from './opencode-mcp-bridge.js'
import type { SkillsService } from './skills-service.js'
import type { McpRegistry } from './mcp-registry.js'
import type { SqliteMcpRegistry } from './sqlite-mcp-registry.js'
import type { SandboxManager } from './sandbox-binding.js'
import { resolvePermissionDecision } from './permissions.js'
import { authTrustJwtSubFromEnv, resolveUserIdFromRequest, validateServiceToken } from './auth-context.js'
import { writeAuditLog } from './database.js'
import type { DB } from './database.js'

export type AppVariables = {
  traceId: string
  userId: string
  isAdmin: boolean
}

const HEARTBEAT_MS = 15_000

function parseCorsOrigins(): string[] {
  const raw = process.env.CORS_ALLOWED_ORIGINS?.trim()
  if (raw) return raw.split(',').map((s) => s.trim()).filter(Boolean)
  return ['http://localhost:5173', 'http://127.0.0.1:5173']
}

export interface CreateAppOptions {
  selfBaseUrl: string
  corsOrigins?: string[]
}

type TurnSlot = { traceId: string; startedAt: number }

function parseAdminUsers(): Set<string> {
  const raw = process.env.ADMIN_USER_IDS?.trim()
  if (!raw) return new Set()
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

const TITLE_MAX_LEN = 40

export function generateSessionTitle(userMessage: string, assistantReply: string): string {
  const src = userMessage.trim()
  if (!src) return '新会话'

  // Strip markdown/code fences, excessive whitespace
  const cleaned = src
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]+`/g, '')
    .replace(/\[perm\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return '新会话'

  if (cleaned.length <= TITLE_MAX_LEN) return cleaned

  // Truncate at word/punctuation boundary
  const truncated = cleaned.slice(0, TITLE_MAX_LEN)
  const lastSpace = truncated.lastIndexOf(' ')
  const lastChinese = truncated.search(/[\u4e00-\u9fff][^\u4e00-\u9fff]*$/)
  const breakAt = Math.max(lastSpace, lastChinese)
  const result = breakAt > TITLE_MAX_LEN * 0.4 ? truncated.slice(0, breakAt + 1).trim() : truncated.trim()
  return result + '…'
}

function shouldAutoTitle(title: string): boolean {
  const t = title.trim()
  return t === '新会话' || /^会话\s/.test(t)
}

type McpAddInput =
  | { name: string; mode: 'remote'; url: string }
  | { name: string; mode: 'stdio'; command: string; args: string[]; env: Record<string, string> }

function parseMcpAddInput(body: unknown): McpAddInput | { error: string } {
  const o = body as Record<string, unknown> | null
  if (!o || typeof o !== 'object') return { error: 'invalid json' }

  const fromFlatName = typeof o.name === 'string' ? o.name.trim() : ''
  const fromFlatUrl = typeof o.url === 'string' ? o.url.trim() : ''
  const fromFlatCommand = typeof o.command === 'string' ? o.command.trim() : ''
  const fromFlatArgs = Array.isArray(o.args) ? o.args.filter((x): x is string => typeof x === 'string') : []
  const fromFlatEnvRaw = o.env && typeof o.env === 'object' ? (o.env as Record<string, unknown>) : {}
  const fromFlatEnv = Object.fromEntries(
    Object.entries(fromFlatEnvRaw).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
  )

  let name = fromFlatName
  let url = fromFlatUrl
  let command = fromFlatCommand
  let args = fromFlatArgs
  let env = fromFlatEnv

  if (!name && o.mcpServers && typeof o.mcpServers === 'object') {
    const servers = o.mcpServers as Record<string, unknown>
    const entries = Object.entries(servers)
    if (entries.length !== 1) return { error: 'mcpServers must include exactly one server' }
    const [serverName, serverCfg] = entries[0]!
    if (!serverCfg || typeof serverCfg !== 'object') return { error: 'invalid mcp server config' }
    const cfg = serverCfg as Record<string, unknown>
    name = serverName.trim()
    url = typeof cfg.url === 'string' ? cfg.url.trim() : ''
    command = typeof cfg.command === 'string' ? cfg.command.trim() : ''
    args = Array.isArray(cfg.args) ? cfg.args.filter((x): x is string => typeof x === 'string') : []
    const envRaw = cfg.env && typeof cfg.env === 'object' ? (cfg.env as Record<string, unknown>) : {}
    env = Object.fromEntries(
      Object.entries(envRaw).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
    )
  }

  if (!name) return { error: 'name required' }
  if (url && command) return { error: 'provide either url or command, not both' }
  if (url) return { name, mode: 'remote', url }
  if (command) return { name, mode: 'stdio', command, args, env }
  return { error: 'url or command required' }
}

export function createApp(store: SessionStore | SqliteSessionStore, hub: SessionSseHub, skills: SkillsService, mcp: McpRegistry | SqliteMcpRegistry, sseBridge: OpencodeSseBridge | null = null, opts?: CreateAppOptions, sandboxMgr?: SandboxManager, db?: DB) {
  const app = new Hono<{ Variables: AppVariables }>()
  const inFlightTurns = new Map<string, TurnSlot>()
  const adminUsers = parseAdminUsers()

  /** Resolve a per-user OpenCode config (sandbox binding → directory). */
  function userOpencodeConfig(userId: string): OpencodeClientConfig | null {
    const global = readOpencodeConfig()
    if (!global) return null
    const binding = sandboxMgr?.getBinding(userId) ?? null
    return resolveUserOpencodeConfig(global, binding)
  }

  const corsOrigins = opts?.corsOrigins ?? parseCorsOrigins()
  app.use(
    '/*',
    cors({
      origin: corsOrigins,
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
      exposeHeaders: ['X-Trace-Id'],
    }),
  )

  app.use('/*', async (c, next) => {
    const traceId = c.req.header('X-Request-Id') ?? crypto.randomUUID()
    c.set('traceId', traceId)
    await next()
    c.header('X-Trace-Id', traceId)
  })

  app.use('/*', async (c, next) => {
    if (c.req.path === '/healthz' || c.req.path === '/api/v1/healthz') {
      await next()
      return
    }
    // Service-to-service calls via shared secret bypass JWT.
    const serviceToken = c.req.header('X-Service-Token')
    if (serviceToken && validateServiceToken(serviceToken)) {
      c.set('userId', 'service')
      c.set('isAdmin', false)
      await next()
      return
    }

    const accessToken = c.req.query('access_token')?.trim()
    const authorization = c.req.header('Authorization') ?? (accessToken ? `Bearer ${accessToken}` : undefined)
    const userId = await resolveUserIdFromRequest(authorization, {
      trustJwtSub: authTrustJwtSubFromEnv(),
    })
    if (!userId) {
      c.header('X-Trace-Id', c.get('traceId'))
      return c.json({ code: 'UNAUTHORIZED', message: 'valid bearer jwt required', trace_id: c.get('traceId') }, 401)
    }
    c.set('userId', userId)
    c.set('isAdmin', adminUsers.has(userId))
    await next()
  })

  app.get('/healthz', (c) => {
    return c.json({
      status: 'ok',
      ts: Date.now(),
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/healthz', (c) => {
    return c.json({
      status: 'ok',
      ts: Date.now(),
      trace_id: c.get('traceId'),
    })
  })

  const err = (c: { json: (b: unknown, s: number) => Response; get: (k: 'traceId') => string }, status: number, code: string, message: string) =>
    c.json({ code, message, trace_id: c.get('traceId') }, status)

  app.post('/api/v1/sessions', async (c) => {
    const userId = c.get('userId')
    let title: string | undefined
    try {
      const body = await c.req.json().catch(() => ({}))
      if (body && typeof body.title === 'string') title = body.title
    } catch {
      /* empty body */
    }
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured for M1')
    try {
      const created = await opencodeCreateSession(cfg, title?.trim())
      const session = await store.createOcSession(
        userId,
        title?.trim() || created.title || '新会话',
        created.id,
        created.time?.created,
      )
      return c.json(
        {
          session_id: session.session_id,
          sandbox_id: session.sandbox_id,
          title: session.title,
          created_at: session.created_at,
          trace_id: c.get('traceId'),
          message_source: 'opencode',
        },
        201,
      )
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'OPENCODE_SESSION_FAILED', msg)
    }
  })

  app.get('/api/v1/sessions', (c) => {
    const userId = c.get('userId')
    const list = store.listSessions(userId).map((s) => ({
      session_id: s.session_id,
      title: s.title,
      created_at: s.created_at,
      sandbox_id: s.sandbox_id,
    }))
    return c.json({ sessions: list, trace_id: c.get('traceId') })
  })

  app.get('/api/v1/sessions/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')

    let messages: { message_id: string; role: string; content: string; created_at: string }[]
    if (store.isOpencodeMessages(session)) {
      const cfg = userOpencodeConfig(userId)
      if (!cfg) return err(c, 503, 'OPENCODE_OFF', 'OpenCode not configured')
      try {
        const ocId = session.opencode_session_id || session.session_id
        const limit = Number(c.req.query('limit')) || undefined
        const before = c.req.query('before') || undefined
        messages = await opencodeListSessionMessages(cfg, ocId, { limit, before })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return err(c, 502, 'OPENCODE_MESSAGES_FAILED', msg)
      }
    } else {
      messages = store.getMessages(id).map((m) => ({
        message_id: m.message_id,
        role: m.role,
        content: m.content,
        created_at: m.created_at,
      }))
    }
    return c.json({
      session_id: session.session_id,
      title: session.title,
      sandbox_id: session.sandbox_id,
      created_at: session.created_at,
      messages,
      trace_id: c.get('traceId'),
    })
  })

  app.patch('/api/v1/sessions/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }
    const o = body as { title?: unknown }
    if (typeof o.title !== 'string' || !o.title.trim()) {
      return err(c, 400, 'INVALID_BODY', 'title (non-empty string) required')
    }
    const ok = store.updateSessionTitle(id, userId, o.title.trim())
    if (!ok) return err(c, 404, 'NOT_FOUND', 'session not found')
    hub.publish(id, {
      event: 'session.title_updated',
      data: { session_id: id, title: o.title.trim() },
    })
    return c.json({ session_id: id, title: o.title.trim(), trace_id: c.get('traceId') })
  })

  app.delete('/api/v1/sessions/:id', (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const cfg = userOpencodeConfig(userId)
    const prev = store.getSession(id, userId)
    if (cfg && prev) {
      const ocId = prev.opencode_session_id || prev.session_id
      if (ocId) void opencodeDeleteSession(cfg, ocId).catch(() => {})
    }
    const ok = store.softDeleteSession(id, userId)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'session not found')
    return c.body(null, 204)
  })

  app.post('/api/v1/sessions/:id/messages', async (c) => {
    const userId = c.get('userId')
    const traceId = c.get('traceId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')

    let content: string
    try {
      const body = await c.req.json()
      if (!body || typeof body.content !== 'string' || !body.content.trim()) {
        return err(c, 400, 'INVALID_BODY', 'content required')
      }
      content = body.content.trim()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }

    if (!opencodeBackendEnabled()) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured for M1')
    const agentInput = content.replaceAll('[perm]', '').replace(/\s+/g, ' ').trim() || '…'
    const existing = inFlightTurns.get(id)
    if (existing) {
      return err(c, 409, 'TURN_IN_PROGRESS', 'previous turn is still running for this session')
    }
    inFlightTurns.set(id, { traceId, startedAt: Date.now() })

    const isFirstMessage = shouldAutoTitle(session.title)

    const msgCfg = userOpencodeConfig(userId)
    void (async () => {
      try {
        const reply = await runOpencodeAgentTurn(hub, store, id, userId, agentInput, traceId, session.sandbox_id, sseBridge, msgCfg)
        hub.publish(id, {
          event: 'message.done',
          data: {
            session_id: id,
            sandbox_id: session.sandbox_id,
            trace_id: traceId,
            model_route: msgCfg?.modelRoute ?? 'opencode',
            role: 'assistant',
            content: reply,
          },
        })

        if (isFirstMessage) {
          const autoTitle = generateSessionTitle(content, reply)
          store.updateSessionTitle(id, userId, autoTitle)
          hub.publish(id, {
            event: 'session.title_updated',
            data: { session_id: id, title: autoTitle },
          })
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        hub.publish(id, {
          event: 'agent.error',
          data: {
            session_id: id,
            sandbox_id: session.sandbox_id,
            trace_id: traceId,
            code: 'AGENT_TURN_FAILED',
            message: msg,
          },
        })
        if (db) {
          writeAuditLog(db, {
            trace_id: traceId,
            user_id: userId,
            action: 'agent.turn.failed',
            resource_type: 'session',
            resource_id: id,
            detail: msg,
          })
        }
      } finally {
        const cur = inFlightTurns.get(id)
        if (cur?.traceId === traceId) inFlightTurns.delete(id)
      }
    })()

    return c.json(
      {
        accepted: true,
        processing: 'background',
        concurrency: '1 turn per session',
        trace_id: traceId,
        session_id: id,
        sandbox_id: session.sandbox_id,
        skill_versions: skills.skillVersions(session.sandbox_id),
      },
      202,
    )
  })

  app.post('/api/v1/sessions/:id/permissions/resolve', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }
    const o = body as { request_id?: unknown; allow?: unknown }
    if (typeof o.request_id !== 'string' || !o.request_id.trim()) {
      return err(c, 400, 'INVALID_BODY', 'request_id required')
    }
    if (typeof o.allow !== 'boolean') {
      return err(c, 400, 'INVALID_BODY', 'allow boolean required')
    }
    let ok = resolvePermissionDecision(o.request_id.trim(), o.allow)
    const ocCfg = userOpencodeConfig(userId)
    if (!ok && ocCfg) {
      try {
        await opencodePermissionReply(ocCfg, o.request_id.trim(), o.allow ? 'once' : 'reject')
        ok = true
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return err(c, 502, 'PERMISSION_REPLY_FAILED', msg)
      }
    }
    if (!ok) return err(c, 404, 'NOT_FOUND', 'unknown or expired permission request')
    return c.json({
      ok: true,
      trace_id: c.get('traceId'),
      session_id: id,
      sandbox_id: session.sandbox_id,
    })
  })

  app.post('/api/v1/sessions/:id/abort', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')
    const ocId = session.opencode_session_id || session.session_id
    if (!ocId) return err(c, 409, 'NO_ACTIVE_SESSION', 'no OpenCode session to abort')
    try {
      await opencodeAbortSession(cfg, ocId)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'ABORT_FAILED', msg)
    }
    return c.json({ ok: true, trace_id: c.get('traceId'), session_id: id })
  })

  // ── S1-3: Session summarize (compress long context) ──
  app.post('/api/v1/sessions/:id/summarize', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')
    const ocId = session.opencode_session_id || session.session_id
    try {
      await opencodeSummarize(cfg, ocId)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'SUMMARIZE_FAILED', msg)
    }
    return c.json({ ok: true, session_id: id, trace_id: c.get('traceId') })
  })

  // ── S1-4: Pending permissions list ──
  app.get('/api/v1/sessions/:id/permissions/pending', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')
    try {
      const pending = await opencodeListPendingPermissions(cfg)
      const ocId = session.opencode_session_id || session.session_id
      const filtered = pending.filter((p) => p.sessionID === ocId)
      return c.json({ pending: filtered, session_id: id, trace_id: c.get('traceId') })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'PERMISSIONS_FAILED', msg)
    }
  })

  // ── S1-5: Message revert / unrevert ──
  app.post('/api/v1/sessions/:id/messages/revert', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')
    const ocId = session.opencode_session_id || session.session_id
    try {
      const result = await opencodeRevertMessage(cfg, ocId)
      return c.json({ ok: true, session_id: id, result, trace_id: c.get('traceId') })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'REVERT_FAILED', msg)
    }
  })

  app.post('/api/v1/sessions/:id/messages/unrevert', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')
    const ocId = session.opencode_session_id || session.session_id
    try {
      const result = await opencodeUnrevertMessage(cfg, ocId)
      return c.json({ ok: true, session_id: id, result, trace_id: c.get('traceId') })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'UNREVERT_FAILED', msg)
    }
  })

  app.get('/api/v1/sessions/:id/events', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')

    // Reduce buffering when dev proxy (e.g. Vite) sits in front of SSE.
    c.header('X-Accel-Buffering', 'no')

    return streamSSE(c, async (stream) => {
      const traceId = c.get('traceId')
      const unsub = hub.subscribe(id, async (payload) => {
        try {
          await stream.writeSSE({
            event: payload.event,
            data: JSON.stringify(payload.data),
          })
        } catch (e) {
          console.error('sse write failed', e)
        }
      })

      const hb = setInterval(() => {
        void stream.writeSSE({
          event: 'heartbeat',
          data: JSON.stringify({
            ts: Date.now(),
            trace_id: traceId,
            session_id: id,
            sandbox_id: session.sandbox_id,
          }),
        })
      }, HEARTBEAT_MS)

      await stream.writeSSE({
        event: 'ready',
        data: JSON.stringify({
          session_id: id,
          sandbox_id: session.sandbox_id,
          trace_id: traceId,
          skill_versions: skills.skillVersions(session.sandbox_id),
        }),
      })

      await new Promise<void>((resolve) => {
        c.req.raw.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      clearInterval(hb)
      unsub()
    })
  })

  app.get('/api/v1/me/sandbox', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = await store.sandboxForUser(userId)
    const oc = opencodeBackendEnabled()
    const cfg = userOpencodeConfig(userId)
    if (!oc || !cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured for M1')
    const health = await opencodeGlobalHealth(cfg)
    return c.json({
      sandbox_id,
      status: 'opencode',
      base_url: cfg.baseUrl,
      opencode_directory: cfg.directory,
      opencode_reachable: health !== null,
      opencode_version: health?.version,
      note: health
        ? 'OpenCode 已连通（/global/health）；请确认模型凭证与会话链路。'
        : '已配置 OPENCODE_* 但无法访问 /global/health：请检查服务是否启动、地址与 Basic Auth。',
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/me/sandbox/status', async (c) => {
    const userId = c.get('userId')
    if (!sandboxMgr) return err(c, 503, 'NO_SANDBOX_MGR', 'sandbox manager not configured')
    const status = sandboxMgr.getStatus(userId)
    const binding = sandboxMgr.getBinding(userId)
    return c.json({
      ...status,
      opencode_base_url: binding?.opencode_base_url ?? null,
      opencode_directory: binding?.opencode_directory ?? null,
      last_active_at: binding?.last_active_at ?? null,
      error_message: binding?.error_message ?? null,
      trace_id: c.get('traceId'),
    })
  })

  app.post('/api/v1/me/sandbox/hibernate', async (c) => {
    const userId = c.get('userId')
    if (!sandboxMgr) return err(c, 503, 'NO_SANDBOX_MGR', 'sandbox manager not configured')
    const ok = await sandboxMgr.hibernate(userId)
    if (!ok) return err(c, 409, 'NOT_ACTIVE', 'sandbox is not in active state')
    return c.json({ ok: true, status: 'hibernated', trace_id: c.get('traceId') })
  })

  app.post('/api/v1/me/sandbox/recycle', async (c) => {
    const userId = c.get('userId')
    if (!sandboxMgr) return err(c, 503, 'NO_SANDBOX_MGR', 'sandbox manager not configured')
    const ok = await sandboxMgr.recycle(userId)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'no sandbox binding found')
    return c.json({ ok: true, status: 'recycled', trace_id: c.get('traceId') })
  })

  app.post('/api/v1/me/sandbox/wake', async (c) => {
    const userId = c.get('userId')
    if (!sandboxMgr) return err(c, 503, 'NO_SANDBOX_MGR', 'sandbox manager not configured')
    try {
      const binding = await sandboxMgr.waitForReady(userId)
      return c.json({
        sandbox_id: binding.sandbox_id,
        status: binding.status,
        opencode_directory: binding.opencode_directory,
        trace_id: c.get('traceId'),
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 504, 'SANDBOX_TIMEOUT', msg)
    }
  })

  app.get('/api/v1/skills/catalog', async (c) => {
    const catalog = await skills.listCatalog()
    return c.json({ catalog, trace_id: c.get('traceId') })
  })

  app.get('/api/v1/skills/marketplace/search', async (c) => {
    const q = c.req.query('q')?.trim()
    if (!q || q.length < 2) return err(c, 400, 'INVALID_QUERY', 'q must be >= 2 chars')
    const limit = Math.min(Number(c.req.query('limit')) || 10, 10)
    const outcome = await skills.searchMarketplace(q, limit)
    return c.json({
      results: outcome.results,
      query: q,
      marketplace: outcome.meta,
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/skills', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = await store.sandboxForUser(userId)
    const installed = await skills.listInstalled(sandbox_id)
    return c.json({
      sandbox_id,
      installed,
      agents_md: skills.agentsMd(sandbox_id),
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.post('/api/v1/skills/install', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = await store.sandboxForUser(userId)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }
    const b = body as { skill_ref?: unknown; source?: unknown; owner?: unknown; source_repo?: unknown }
    const ref = b.skill_ref
    if (typeof ref !== 'string' || !ref.trim()) {
      return err(c, 400, 'INVALID_BODY', 'skill_ref required')
    }
    const source = (typeof b.source === 'string' ? b.source : 'local') as 'local' | 'marketplace'
    const owner = typeof b.owner === 'string' ? b.owner : undefined
    const sourceRepo = typeof b.source_repo === 'string' ? b.source_repo : undefined
    const result = await skills.install(sandbox_id, ref, { source, owner, source_repo: sourceRepo })
    if ('error' in result) return err(c, 400, 'SKILL_INSTALL_FAILED', result.error)
    return c.json({
      skill: result.skill,
      agents_md: result.agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.post('/api/v1/skills/sync', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = await store.sandboxForUser(userId)
    const { count, agents_md } = await skills.sync(sandbox_id)
    return c.json({
      synced: count,
      agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.delete('/api/v1/skills/:skillId', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = await store.sandboxForUser(userId)
    const skillId = c.req.param('skillId')
    const { ok, agents_md } = await skills.uninstall(sandbox_id, skillId)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'skill not installed')
    return c.json({
      removed: skillId,
      agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/mcp/servers', async (c) => {
    const userId = c.get('userId')
    const cfg = userOpencodeConfig(userId)
    if (cfg) {
      try {
        const fromConfig = await opencodeMcpListServers(cfg)
        const shadow = mcp.list(userId)
        const byName = new Map<
          string,
          {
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
        >()
        for (const s of shadow) {
          byName.set(s.name, {
            id: s.id,
            name: s.name,
            url: s.url,
            created_at: s.created_at,
            transport: s.transport,
            command: s.command,
            args: s.args,
            env: s.env,
          })
        }
        for (const s of fromConfig) {
          const cur = byName.get(s.name)
          if (cur) {
            cur.opencode_status = s.opencode_status
            if (!cur.url) cur.url = s.url
            if (!cur.transport) cur.transport = s.transport
            if (!cur.command) cur.command = s.command
            if (!cur.args?.length) cur.args = s.args
            if (!cur.env || Object.keys(cur.env).length === 0) cur.env = s.env
          } else {
            byName.set(s.name, s)
          }
        }
        return c.json({ servers: [...byName.values()], trace_id: c.get('traceId') })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return err(c, 502, 'OPENCODE_MCP_FAILED', msg)
      }
    }
    return c.json({ servers: mcp.list(userId), trace_id: c.get('traceId') })
  })

  app.post('/api/v1/mcp/servers', async (c) => {
    const userId = c.get('userId')
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }
    const parsed = parseMcpAddInput(body)
    if ('error' in parsed) return err(c, 400, 'INVALID_BODY', parsed.error)
    const cfg = userOpencodeConfig(userId)
    if (cfg) {
      try {
        const mcpConfig =
          parsed.mode === 'remote'
            ? { type: 'remote' as const, url: parsed.url, oauth: false }
            : { type: 'stdio' as const, command: parsed.command, args: parsed.args, env: parsed.env }
        await opencodeMcpAdd(cfg, parsed.name, mcpConfig)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (msg.includes('FOREIGN KEY') || msg.includes('SQLITE_CONSTRAINT')) {
          console.error(`[mcp] OpenCode DB constraint error adding "${parsed.name}": ${msg}`)
          return err(c, 502, 'OPENCODE_DB_CORRUPT', `OpenCode database integrity error — try restarting the dev environment: ${msg}`)
        }
        return err(c, 502, 'OPENCODE_MCP_ADD_FAILED', msg)
      }
      try {
        const shadowConfig =
          parsed.mode === 'remote'
            ? parsed.url
            : { command: parsed.command, args: parsed.args, env: parsed.env }
        const row = mcp.upsertShadow(userId, parsed.name, shadowConfig)
        return c.json({ server: row, trace_id: c.get('traceId') }, 201)
      } catch (e) {
        console.error(`[mcp] Shadow registry upsert failed for "${parsed.name}":`, e)
        return c.json({
          server: { id: parsed.name, name: parsed.name, url: parsed.mode === 'remote' ? parsed.url : '', created_at: new Date().toISOString() },
          warning: 'MCP registered in OpenCode but local shadow record failed — list may be stale until next sync',
          trace_id: c.get('traceId'),
        }, 201)
      }
    }
    const row =
      parsed.mode === 'remote'
        ? mcp.add(userId, parsed.name, parsed.url)
        : mcp.add(userId, parsed.name, {
            command: parsed.command,
            args: parsed.args,
            env: parsed.env,
          })
    return c.json({ server: row, trace_id: c.get('traceId') }, 201)
  })

  app.delete('/api/v1/mcp/servers/:id', async (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const cfg = userOpencodeConfig(userId)
    if (cfg) {
      try {
        await opencodeMcpDisconnect(cfg, id)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        return err(c, 502, 'OPENCODE_MCP_DISCONNECT_FAILED', msg)
      }
      mcp.remove(userId, id)
      return c.body(null, 204)
    }
    const ok = mcp.remove(userId, id)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'mcp server not found')
    return c.body(null, 204)
  })

  // ── MCP consistency check (P1 §8) ──
  app.get('/api/v1/mcp/consistency', async (c) => {
    const userId = c.get('userId')
    const cfg = userOpencodeConfig(userId)
    if (!cfg) return err(c, 503, 'OPENCODE_REQUIRED', 'OpenCode must be configured')

    const sqliteMcp = mcp as SqliteMcpRegistry | McpRegistry
    if (!('checkConsistency' in sqliteMcp)) {
      return err(c, 503, 'SQLITE_REQUIRED', 'MCP consistency check requires SQLite persistence (set DB_PATH)')
    }

    try {
      const fromConfig = await opencodeMcpListServers(cfg)
      const sandboxServers = fromConfig.map((s) => ({ name: s.name, url: s.url }))
      const result = (sqliteMcp as SqliteMcpRegistry).checkConsistency(userId, sandboxServers)
      return c.json({ ...result, trace_id: c.get('traceId') })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return err(c, 502, 'OPENCODE_MCP_FAILED', msg)
    }
  })

  // ── Admin endpoints (P1 §8 management auth) ──

  const requireAdmin = (c: any): Response | null => {
    if (!c.get('isAdmin')) {
      return c.json({ code: 'FORBIDDEN', message: 'admin access required', trace_id: c.get('traceId') }, 403)
    }
    return null
  }

  app.get('/api/v1/admin/mcp/servers', async (c) => {
    const denied = requireAdmin(c)
    if (denied) return denied

    const sqliteMcp = mcp as SqliteMcpRegistry | McpRegistry
    if ('listAll' in sqliteMcp) {
      return c.json({ servers: (sqliteMcp as SqliteMcpRegistry).listAll(), trace_id: c.get('traceId') })
    }
    return err(c, 503, 'SQLITE_REQUIRED', 'admin MCP listing requires SQLite persistence')
  })

  app.get('/api/v1/admin/sandboxes', async (c) => {
    const denied = requireAdmin(c)
    if (denied) return denied
    if (!sandboxMgr) return err(c, 503, 'NO_SANDBOX_MGR', 'sandbox manager not configured')
    return c.json({ bindings: sandboxMgr.listBindings(), trace_id: c.get('traceId') })
  })

  app.get('/api/v1/admin/audit', async (c) => {
    const denied = requireAdmin(c)
    if (denied) return denied
    if (!db) return err(c, 503, 'SQLITE_REQUIRED', 'audit log requires SQLite persistence')

    const limit = Math.min(Number(c.req.query('limit')) || 100, 1000)
    const offset = Number(c.req.query('offset')) || 0
    const rows = db.prepare(
      'SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ? OFFSET ?',
    ).all(limit, offset)
    return c.json({ entries: rows, limit, offset, trace_id: c.get('traceId') })
  })

  return app
}
