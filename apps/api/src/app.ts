import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { runMockAgentTurn } from './mock-agent.js'
import { runOpencodeAgentTurn, opencodeBackendEnabled } from './opencode-agent.js'
import { readOpencodeConfig, opencodeDeleteSession } from './opencode-client.js'
import type { SkillsService } from './skills-service.js'
import type { McpRegistry } from './mcp-registry.js'
import { resolvePermissionDecision } from './permissions.js'

export type AppVariables = {
  traceId: string
  userId: string
}

const HEARTBEAT_MS = 15_000

export function createApp(store: SessionStore, hub: SessionSseHub, skills: SkillsService, mcp: McpRegistry) {
  const app = new Hono<{ Variables: AppVariables }>()

  app.use(
    '/*',
    cors({
      origin: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-User-Id'],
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
    const auth = c.req.header('Authorization')
    let userId = c.req.header('X-User-Id') ?? undefined
    if (auth?.startsWith('Bearer mock-')) {
      userId = auth.slice('Bearer mock-'.length).trim()
    }
    c.set('userId', userId?.trim() || 'anonymous')
    await next()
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
    const session = store.createSession(userId, title)
    return c.json(
      {
        session_id: session.session_id,
        sandbox_id: session.sandbox_id,
        title: session.title,
        created_at: session.created_at,
        trace_id: c.get('traceId'),
      },
      201,
    )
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

  app.get('/api/v1/sessions/:id', (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')
    const messages = store.getMessages(id).map((m) => ({
      message_id: m.message_id,
      role: m.role,
      content: m.content,
      created_at: m.created_at,
    }))
    return c.json({
      session_id: session.session_id,
      title: session.title,
      sandbox_id: session.sandbox_id,
      created_at: session.created_at,
      messages,
      trace_id: c.get('traceId'),
    })
  })

  app.delete('/api/v1/sessions/:id', (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const cfg = readOpencodeConfig()
    const prev = store.getSession(id, userId)
    if (cfg && prev?.opencode_session_id) {
      void opencodeDeleteSession(cfg, prev.opencode_session_id).catch(() => {})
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

    store.appendMessage(id, 'user', content)

    const oc = opencodeBackendEnabled()
    const agentInput = oc
      ? content.replaceAll('[perm]', '').replace(/\s+/g, ' ').trim() || '…'
      : content

    void (async () => {
      const reply = oc
        ? await runOpencodeAgentTurn(hub, store, id, userId, agentInput, traceId, session.sandbox_id)
        : await runMockAgentTurn(hub, id, content, traceId, session.sandbox_id)
      store.appendMessage(id, 'assistant', reply)
    })()

    return c.json(
      {
        accepted: true,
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
    const ok = resolvePermissionDecision(o.request_id.trim(), o.allow)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'unknown or expired permission request')
    return c.json({
      ok: true,
      trace_id: c.get('traceId'),
      session_id: id,
      sandbox_id: session.sandbox_id,
    })
  })

  app.get('/api/v1/sessions/:id/events', async (c) => {
    const q = c.req.query('user_id')?.trim()
    const userId = q || c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')

    return streamSSE(c, async (stream) => {
      const traceId = c.get('traceId')
      const unsub = hub.subscribe(id, async (payload) => {
        await stream.writeSSE({
          event: payload.event,
          data: JSON.stringify(payload.data),
        })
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

  app.get('/api/v1/me/sandbox', (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    const oc = opencodeBackendEnabled()
    const cfg = readOpencodeConfig()
    return c.json({
      sandbox_id,
      status: oc ? 'opencode' : 'ready',
      base_url: oc && cfg ? cfg.baseUrl : 'mock://sandbox',
      opencode_directory: oc && cfg ? cfg.directory : undefined,
      note: oc
        ? 'OpenCode 代理已启用：需本机运行 headless server（如 opencode serve），并配置模型提供方凭证。'
        : 'M2 mock 沙箱；设置 OPENCODE_BASE_URL 与 OPENCODE_DIRECTORY 可切换真实 OpenCode。',
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/skills/catalog', async (c) => {
    const catalog = await skills.listCatalog()
    return c.json({ catalog, trace_id: c.get('traceId') })
  })

  app.get('/api/v1/skills', (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    return c.json({
      sandbox_id,
      installed: skills.listInstalled(sandbox_id),
      agents_md: skills.agentsMd(sandbox_id),
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.post('/api/v1/skills/install', async (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return err(c, 400, 'INVALID_BODY', 'invalid json')
    }
    const ref = (body as { skill_ref?: unknown }).skill_ref
    if (typeof ref !== 'string' || !ref.trim()) {
      return err(c, 400, 'INVALID_BODY', 'skill_ref required')
    }
    const result = await skills.install(sandbox_id, ref)
    if ('error' in result) return err(c, 400, 'SKILL_INSTALL_FAILED', result.error)
    return c.json({
      skill: result.skill,
      agents_md: result.agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.post('/api/v1/skills/sync', (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    const { count, agents_md } = skills.sync(sandbox_id)
    return c.json({
      synced: count,
      agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.delete('/api/v1/skills/:skillId', (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    const skillId = c.req.param('skillId')
    const { ok, agents_md } = skills.uninstall(sandbox_id, skillId)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'skill not installed')
    return c.json({
      removed: skillId,
      agents_md,
      skill_versions: skills.skillVersions(sandbox_id),
      trace_id: c.get('traceId'),
    })
  })

  app.get('/api/v1/mcp/servers', (c) => {
    const userId = c.get('userId')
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
    const o = body as { name?: unknown; url?: unknown }
    if (typeof o.name !== 'string' || !o.name.trim()) {
      return err(c, 400, 'INVALID_BODY', 'name required')
    }
    if (typeof o.url !== 'string' || !o.url.trim()) {
      return err(c, 400, 'INVALID_BODY', 'url required')
    }
    const row = mcp.add(userId, o.name, o.url)
    return c.json({ server: row, trace_id: c.get('traceId') }, 201)
  })

  app.delete('/api/v1/mcp/servers/:id', (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
    const ok = mcp.remove(userId, id)
    if (!ok) return err(c, 404, 'NOT_FOUND', 'mcp server not found')
    return c.body(null, 204)
  })

  return app
}
