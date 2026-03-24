import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { streamSSE } from 'hono/streaming'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { runMockAgentTurn } from './mock-agent.js'

export type AppVariables = {
  traceId: string
  userId: string
}

export function createApp(store: SessionStore, hub: SessionSseHub) {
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
    return c.json({ sessions: list })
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
    })
  })

  app.delete('/api/v1/sessions/:id', (c) => {
    const userId = c.get('userId')
    const id = c.req.param('id')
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

    void (async () => {
      const reply = await runMockAgentTurn(hub, id, content, traceId)
      store.appendMessage(id, 'assistant', reply)
    })()

    return c.json({ accepted: true, trace_id: traceId }, 202)
  })

  app.get('/api/v1/sessions/:id/events', async (c) => {
    const q = c.req.query('user_id')?.trim()
    const userId = q || c.get('userId')
    const id = c.req.param('id')
    const session = store.getSession(id, userId)
    if (!session) return err(c, 404, 'NOT_FOUND', 'session not found')

    return streamSSE(c, async (stream) => {
      const unsub = hub.subscribe(id, async (payload) => {
        await stream.writeSSE({
          event: payload.event,
          data: JSON.stringify(payload.data),
        })
      })

      await stream.writeSSE({
        event: 'ready',
        data: JSON.stringify({ session_id: id, trace_id: c.get('traceId') }),
      })

      await new Promise<void>((resolve) => {
        c.req.raw.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      unsub()
    })
  })

  app.get('/api/v1/me/sandbox', (c) => {
    const userId = c.get('userId')
    const sandbox_id = store.sandboxForUser(userId)
    return c.json({
      sandbox_id,
      status: 'ready',
      base_url: 'mock://sandbox',
      note: 'M1 mock; replace with OPENCODE_PROXY_URL orchestration',
    })
  })

  return app
}
