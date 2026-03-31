import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, generateSessionTitle } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import type { MarketplaceClient } from './marketplace-client.js'
import { McpRegistry } from './mcp-registry.js'
import { SandboxManager, type SandboxProvider } from './sandbox-binding.js'
import { ensureServiceToken } from './auth-context.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogPath = path.join(__dirname, '../fixtures/skills-catalog')

function jwtFor(sub: string): string {
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url')
  return `e30.${payload}.x`
}

const hdr = (user: string) => ({
  Authorization: `Bearer ${jwtFor(user)}`,
  'X-Request-Id': 'test-req-1',
})

function svcHdr(user = 'service') {
  const token = ensureServiceToken()
  return {
    'X-Service-Token': token,
    'X-Service-User': user,
    'X-Request-Id': 'svc-req-1',
  }
}

function makeSystem(opts?: { withSandboxMgr?: boolean; marketplace?: MarketplaceClient | null }) {
  const store = new SessionStore()
  const hub = new SessionSseHub()
  const skills = new SkillsService(new SkillRegistry(), catalogPath, null, opts?.marketplace ?? null)
  const mcp = new McpRegistry()

  let sandboxMgr: SandboxManager | undefined
  if (opts?.withSandboxMgr) {
    const provider: SandboxProvider = {
      async create(id, uid) {
        return { opencode_base_url: 'http://127.0.0.1:4096', opencode_directory: `/tmp/${uid}` }
      },
      async wake() {},
      async hibernate() {},
      async recycle() {},
    }
    sandboxMgr = new SandboxManager({ provider })
    store.setSandboxManager(sandboxMgr)
  }

  const app = createApp(store, hub, skills, mcp, null, undefined, sandboxMgr)
  return { store, hub, skills, mcp, app, sandboxMgr }
}

function mockOcFetch() {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })

    if (url.endsWith('/session') && method === 'POST') {
      return json({ id: 'oc-s1', title: 'oc-title', time: { created: Date.now() } }, 201)
    }
    if (url.endsWith('/permission') && method === 'GET') {
      return json([])
    }
    if (url.endsWith('/session/oc-s1/message') && method === 'POST') {
      return json({ parts: [{ type: 'text', text: 'LLM 对话返回正常' }] })
    }
    if (url.endsWith('/session/oc-s1/summarize') && method === 'POST') {
      return new Response(null, { status: 204 })
    }
    if (url.endsWith('/session/oc-s1/message/revert') && method === 'POST') {
      return json({ ok: true, action: 'revert' })
    }
    if (url.endsWith('/session/oc-s1/message/unrevert') && method === 'POST') {
      return json({ ok: true, action: 'unrevert' })
    }
    if (url.endsWith('/global/health') && method === 'GET') {
      return json({ healthy: true, version: '0.0-test' })
    }
    if (url.includes('/session/oc-s1/message') && method === 'GET') {
      return json([
        { info: { id: 'u-1', role: 'user', time: { created: Date.now() - 1000 } }, parts: [{ type: 'text', text: '你好' }] },
        { info: { id: 'a-1', role: 'assistant', time: { created: Date.now() } }, parts: [{ type: 'text', text: 'LLM 对话返回正常' }] },
      ])
    }
    return json({ message: `unhandled ${method} ${url}` }, 500)
  })
}

function mockOcFetchWithDelayedMessage(delayMs: number) {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })

    if (url.endsWith('/session') && method === 'POST') {
      return json({ id: 'oc-s1', title: 'oc-title', time: { created: Date.now() } }, 201)
    }
    if (url.endsWith('/permission') && method === 'GET') {
      return json([])
    }
    if (url.includes('/session/oc-s1/message') && method === 'POST') {
      await new Promise((r) => setTimeout(r, delayMs))
      return json({ parts: [{ type: 'text', text: 'delayed-reply' }] })
    }
    if (url.includes('/session/oc-s1/message') && method === 'GET') {
      return json([
        { info: { id: 'u-1', role: 'user', time: { created: Date.now() - 1000 } }, parts: [{ type: 'text', text: '你好' }] },
        { info: { id: 'a-1', role: 'assistant', time: { created: Date.now() } }, parts: [{ type: 'text', text: 'delayed-reply' }] },
      ])
    }
    if (url.endsWith('/global/health') && method === 'GET') {
      return json({ healthy: true, version: '0.0-test' })
    }
    return json({ message: `unhandled ${method} ${url}` }, 500)
  })
}

async function pollUntil(
  fn: () => Promise<boolean>,
  opts: { maxMs?: number; stepMs?: number } = {},
): Promise<void> {
  const maxMs = opts.maxMs ?? 5000
  const stepMs = opts.stepMs ?? 40
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error('pollUntil timeout')
}

describe('M1 API', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  // ─── Authentication ───

  it('requires bearer jwt', async () => {
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', { method: 'GET' })
    expect(res.status).toBe(401)
  })

  it('401 body contains error code and trace_id', async () => {
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', {
      method: 'GET',
      headers: { 'X-Request-Id': 'trace-401' },
    })
    expect(res.status).toBe(401)
    const body = (await res.json()) as { code: string; trace_id: string }
    expect(body.code).toBe('UNAUTHORIZED')
    expect(body.trace_id).toBe('trace-401')
  })

  it('service token bypasses JWT auth', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    vi.stubGlobal('fetch', mockOcFetch())
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', {
      method: 'GET',
      headers: svcHdr('admin'),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { sessions: unknown[] }
    expect(Array.isArray(body.sessions)).toBe(true)
  })

  it('service token cannot elevate to admin via X-Service-User', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    vi.stubGlobal('fetch', mockOcFetch())
    const { app } = makeSystem()
    const res = await app.request('/api/v1/admin/audit', {
      method: 'GET',
      headers: svcHdr('admin'),
    })
    expect(res.status).toBe(403)
  })

  it('invalid service token falls back to JWT auth', async () => {
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', {
      method: 'GET',
      headers: { 'X-Service-Token': 'bad-token', 'X-Request-Id': 'r1' },
    })
    expect(res.status).toBe(401)
  })

  it('JWT sub when AUTH_DEV_JWT_SUB enabled', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    try {
      const { app } = makeSystem()
      const res = await app.request('/api/v1/me/sandbox', {
        headers: { Authorization: `Bearer ${jwtFor('jwt-alice')}`, 'X-Request-Id': 'r-jwt' },
      })
      expect([200, 503]).toContain(res.status)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  // ─── OpenCode requirement ───

  it('requires OpenCode config for M1 endpoints', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()

    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(create.status).toBe(503)

    const sandbox = await app.request('/api/v1/me/sandbox', { headers: hdr('u1') })
    expect(sandbox.status).toBe(503)
  })

  // ─── Session CRUD ───

  it('opencode backend: chat returns assistant content', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://opencode.local')
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/workspace')
    vi.stubGlobal('fetch', mockOcFetch())

    try {
      const { app } = makeSystem()
      const create = await app.request('/api/v1/sessions', {
        method: 'POST',
        headers: { ...hdr('llm-user'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'llm check' }),
      })
      expect(create.status).toBe(201)
      const created = (await create.json()) as { session_id: string; message_source?: string }
      expect(created.session_id).toBe('oc-s1')
      expect(created.message_source).toBe('opencode')

      const post = await app.request('/api/v1/sessions/oc-s1/messages', {
        method: 'POST',
        headers: { ...hdr('llm-user'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '你好' }),
      })
      expect(post.status).toBe(202)

      await pollUntil(async () => {
        const detail = await app.request('/api/v1/sessions/oc-s1', { headers: hdr('llm-user') })
        if (detail.status !== 200) return false
        const j = (await detail.json()) as { messages: { role: string; content: string }[] }
        return j.messages.some((m) => m.role === 'assistant' && m.content.includes('LLM 对话返回正常'))
      })
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })

  it('returns 409 when same session has an in-flight turn', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://opencode.local')
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/workspace')
    vi.stubGlobal('fetch', mockOcFetchWithDelayedMessage(120))

    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('llm-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'llm check' }),
    })
    expect(create.status).toBe(201)

    const first = app.request('/api/v1/sessions/oc-s1/messages', {
      method: 'POST',
      headers: { ...hdr('llm-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'first' }),
    })
    const second = await app.request('/api/v1/sessions/oc-s1/messages', {
      method: 'POST',
      headers: { ...hdr('llm-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'second' }),
    })
    expect(second.status).toBe(409)

    const firstRes = await first
    expect(firstRes.status).toBe(202)
  })

  it('list sessions returns empty for new user', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', { headers: hdr('new-user') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { sessions: unknown[] }
    expect(body.sessions).toEqual([])
  })

  it('get nonexistent session returns 404', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions/no-such-id', { headers: hdr('u1') })
    expect(res.status).toBe(404)
  })

  it('delete nonexistent session returns 404', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions/no-such-id', {
      method: 'DELETE',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(404)
  })

  it('post message to nonexistent session returns 404', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions/no-such-id/messages', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'test' }),
    })
    expect(res.status).toBe(404)
  })

  it('post message without content returns 400', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    vi.stubGlobal('fetch', mockOcFetch())

    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: '{}',
    })
    const { session_id } = (await create.json()) as { session_id: string }

    const res = await app.request(`/api/v1/sessions/${session_id}/messages`, {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(res.status).toBe(400)
  })

  // ─── X-Trace-Id propagation ───

  it('returns X-Trace-Id in response headers', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions', {
      headers: { ...hdr('u1'), 'X-Request-Id': 'my-trace-123' },
    })
    expect(res.headers.get('X-Trace-Id')).toBe('my-trace-123')
  })

  // ─── Sandbox management endpoints ───

  it('sandbox status returns 503 when no sandbox manager', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox/status', { headers: hdr('u1') })
    expect(res.status).toBe(503)
  })

  it('sandbox hibernate returns 503 when no sandbox manager', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox/hibernate', {
      method: 'POST',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(503)
  })

  it('sandbox recycle returns 503 when no sandbox manager', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox/recycle', {
      method: 'POST',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(503)
  })

  it('sandbox wake returns 503 when no sandbox manager', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox/wake', {
      method: 'POST',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(503)
  })

  it('sandbox status with manager returns user status', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app, sandboxMgr } = makeSystem({ withSandboxMgr: true })
    await sandboxMgr!.sandboxForUser('u-status')
    await sandboxMgr!.waitForReady('u-status')

    const res = await app.request('/api/v1/me/sandbox/status', { headers: hdr('u-status') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { status: string; sandbox_id: string }
    expect(body.status).toBe('active')
    expect(body.sandbox_id).toBeTruthy()
  })

  // ─── Skills endpoints ───

  it('skills catalog returns list', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/catalog', { headers: hdr('u1') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { catalog: unknown[] }
    expect(Array.isArray(body.catalog)).toBe(true)
  })

  it('marketplace search returns empty when SkillsService has no MarketplaceClient (default test harness)', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/marketplace/search?q=ab', { headers: hdr('u1') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      results: unknown[]
      marketplace: { error: string | null; contacted: boolean }
    }
    expect(body.results).toEqual([])
    expect(body.marketplace.error).toBe('marketplace_not_configured')
    expect(body.marketplace.contacted).toBe(false)
  })

  it('marketplace search returns results when MarketplaceClient is wired', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const fakeMarketplace = {
      get enabled() {
        return true
      },
      search: vi.fn(async () => ({
        results: [
          {
            slug: 'demo-skill',
            owner: 'acme',
            name: 'Demo',
            description: 'test',
            source_repo: 'acme/skills',
            total_installs: 1,
          },
        ],
        meta: {
          base_url: 'https://hub.test',
          requested_url: 'https://hub.test/api/v1/search?q=ab&limit=10',
          contacted: true,
          http_status: 200,
          error: null as string | null,
        },
      })),
    } as unknown as MarketplaceClient

    const { app } = makeSystem({ marketplace: fakeMarketplace })
    const res = await app.request('/api/v1/skills/marketplace/search?q=ab', { headers: hdr('u1') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: { slug: string }[]; marketplace: { contacted: boolean } }
    expect(body.results).toHaveLength(1)
    expect(body.results[0].slug).toBe('demo-skill')
    expect(body.marketplace.contacted).toBe(true)
  })

  it('marketplace search rejects q shorter than 2 chars', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/marketplace/search?q=a', { headers: hdr('u1') })
    expect(res.status).toBe(400)
  })

  it('list installed skills returns empty initially', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills', { headers: hdr('u1') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { installed: unknown[]; agents_md: string }
    expect(body.installed).toEqual([])
    expect(typeof body.agents_md).toBe('string')
  })

  it('install skill with empty ref returns 400', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/install', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: '' }),
    })
    expect(res.status).toBe(400)
  })

  it('install nonexistent skill returns 400', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/install', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: 'nonexistent-skill' }),
    })
    expect(res.status).toBe(400)
  })

  it('delete nonexistent skill returns 404', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/skills/no-skill', {
      method: 'DELETE',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(404)
  })

  // ─── MCP endpoints ───

  it('list MCP servers returns empty', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/mcp/servers', { headers: hdr('u1') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { servers: unknown[] }
    expect(body.servers).toEqual([])
  })

  it('add MCP server and list', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const add = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'test-mcp', url: 'http://mcp.local' }),
    })
    expect(add.status).toBe(201)
    const addBody = (await add.json()) as { server: { name: string; url: string } }
    expect(addBody.server.name).toBe('test-mcp')

    const list = await app.request('/api/v1/mcp/servers', { headers: hdr('u1') })
    const listBody = (await list.json()) as { servers: { name: string }[] }
    expect(listBody.servers).toHaveLength(1)
  })

  it('add MCP server with stdio config', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const add = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'amap-maps',
        command: 'npx',
        args: ['-y', '@amap/amap-maps-mcp-server'],
        env: { AMAP_MAPS_API_KEY: 'test-key' },
      }),
    })
    expect(add.status).toBe(201)
    const addBody = (await add.json()) as { server: { name: string; transport?: string; command?: string } }
    expect(addBody.server.name).toBe('amap-maps')
    expect(addBody.server.transport).toBe('stdio')
    expect(addBody.server.command).toBe('npx')
  })

  it('add MCP stdio maps to OpenCode local config', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://opencode.local')
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/ws')
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.endsWith('/mcp') && method === 'POST') {
        return new Response('{}', {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ message: `unhandled ${method} ${url}` }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const { app } = makeSystem()
    const add = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'amap-maps',
        command: 'npx',
        args: ['-y', '@amap/amap-maps-mcp-server'],
      }),
    })

    expect(add.status).toBe(201)
    expect(fetchMock).toHaveBeenCalled()
    const ocCall = fetchMock.mock.calls.find((args) => String(args[0]).endsWith('/mcp'))
    expect(ocCall).toBeTruthy()
    const init = ocCall?.[1] as RequestInit
    const body = JSON.parse(String(init.body)) as {
      config?: { type?: string; command?: string[]; environment?: Record<string, string> }
    }
    expect(body.config?.type).toBe('local')
    expect(body.config?.command).toEqual(['npx', '-y', '@amap/amap-maps-mcp-server'])
  })

  it('add MCP server using mcpServers wrapper', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const add = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mcpServers: {
          'amap-maps': {
            command: 'npx',
            args: ['-y', '@amap/amap-maps-mcp-server'],
            env: { AMAP_MAPS_API_KEY: 'test-key' },
          },
        },
      }),
    })
    expect(add.status).toBe(201)
    const addBody = (await add.json()) as { server: { name: string } }
    expect(addBody.server.name).toBe('amap-maps')
  })

  it('add MCP server requires name and url/command', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    })
    expect(res.status).toBe(400)
  })

  it('delete MCP server returns 404 for unknown', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/mcp/servers/no-such', {
      method: 'DELETE',
      headers: hdr('u1'),
    })
    expect(res.status).toBe(404)
  })

  // ─── PATCH session title ───

  it('PATCH session title updates and returns new title', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    vi.stubGlobal('fetch', mockOcFetch())

    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('patch-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'original' }),
    })
    expect(create.status).toBe(201)
    const { session_id } = (await create.json()) as { session_id: string }

    const patch = await app.request(`/api/v1/sessions/${session_id}`, {
      method: 'PATCH',
      headers: { ...hdr('patch-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '重命名后的会话' }),
    })
    expect(patch.status).toBe(200)
    const body = (await patch.json()) as { session_id: string; title: string }
    expect(body.title).toBe('重命名后的会话')

    const detail = await app.request(`/api/v1/sessions/${session_id}`, { headers: hdr('patch-user') })
    const d = (await detail.json()) as { title: string }
    expect(d.title).toBe('重命名后的会话')
  })

  it('PATCH session returns 404 for nonexistent session', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions/no-such', {
      method: 'PATCH',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' }),
    })
    expect(res.status).toBe(404)
  })

  it('PATCH session returns 400 for empty title', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    vi.stubGlobal('fetch', mockOcFetch())

    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'test' }),
    })
    const { session_id } = (await create.json()) as { session_id: string }

    const res = await app.request(`/api/v1/sessions/${session_id}`, {
      method: 'PATCH',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '' }),
    })
    expect(res.status).toBe(400)
  })

  // ─── Auto title generation after first message ───

  it('auto-generates session title after first message', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://opencode.local')
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/workspace')
    vi.stubGlobal('fetch', mockOcFetch())

    const { app, store } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('auto-title-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '会话 14:32:05' }),
    })
    expect(create.status).toBe(201)
    const { session_id } = (await create.json()) as { session_id: string }

    await app.request(`/api/v1/sessions/${session_id}/messages`, {
      method: 'POST',
      headers: { ...hdr('auto-title-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '帮我分析一下最近的市场行情' }),
    })

    await pollUntil(async () => {
      const s = store.getSession(session_id, 'auto-title-user')
      return s != null && s.title !== '会话 14:32:05' && s.title !== '新会话'
    })

    const s = store.getSession(session_id, 'auto-title-user')
    expect(s!.title).toBe('帮我分析一下最近的市场行情')
  })

  it('uses opencode_session_id when loading messages for thread session', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })

      if (url.includes('/session/ses-real-123/message') && method === 'GET') {
        return json([
          { info: { id: 'u-1', role: 'user', time: { created: Date.now() - 1000 } }, parts: [{ type: 'text', text: '你好' }] },
          { info: { id: 'a-1', role: 'assistant', time: { created: Date.now() } }, parts: [{ type: 'text', text: '世界' }] },
        ])
      }
      if (url.includes('/session/thread-local-1/message') && method === 'GET') {
        return json({ error: 'should_not_use_thread_id' }, 400)
      }
      return json({ message: `unhandled ${method} ${url}` }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)

    const { app, store } = makeSystem()
    await store.createOcSession('thread-user', '新会话', 'ses-real-123', Date.now(), 'thread-local-1')

    const res = await app.request('/api/v1/sessions/thread-local-1', { headers: hdr('thread-user') })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { messages: Array<{ content: string }> }
    expect(body.messages).toHaveLength(2)
    expect(body.messages[1].content).toBe('世界')
  })

  // ─── Permission resolve ───

  it('permission resolve on nonexistent session returns 404', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    const { app } = makeSystem()
    const res = await app.request('/api/v1/sessions/no-sess/permissions/resolve', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: 'r1', allow: true }),
    })
    expect(res.status).toBe(404)
  })

  // ─── Session summarize / revert / unrevert ───

  it('summarize/revert/unrevert endpoints proxy to OpenCode', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    vi.stubEnv('OPENCODE_BASE_URL', 'http://opencode.local')
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/workspace')
    const fetchMock = mockOcFetch()
    vi.stubGlobal('fetch', fetchMock)

    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('turn-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'turn ops' }),
    })
    expect(create.status).toBe(201)

    const summarize = await app.request('/api/v1/sessions/oc-s1/summarize', {
      method: 'POST',
      headers: hdr('turn-user'),
    })
    expect(summarize.status).toBe(200)
    const summarizeBody = (await summarize.json()) as { ok: boolean; session_id: string }
    expect(summarizeBody.ok).toBe(true)
    expect(summarizeBody.session_id).toBe('oc-s1')

    const revert = await app.request('/api/v1/sessions/oc-s1/messages/revert', {
      method: 'POST',
      headers: hdr('turn-user'),
    })
    expect(revert.status).toBe(200)
    const revertBody = (await revert.json()) as { ok: boolean; result: { action: string } }
    expect(revertBody.ok).toBe(true)
    expect(revertBody.result.action).toBe('revert')

    const unrevert = await app.request('/api/v1/sessions/oc-s1/messages/unrevert', {
      method: 'POST',
      headers: hdr('turn-user'),
    })
    expect(unrevert.status).toBe(200)
    const unrevertBody = (await unrevert.json()) as { ok: boolean; result: { action: string } }
    expect(unrevertBody.ok).toBe(true)
    expect(unrevertBody.result.action).toBe('unrevert')

    const calledUrls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(calledUrls.some((u) => u.endsWith('/session/oc-s1/summarize'))).toBe(true)
    expect(calledUrls.some((u) => u.endsWith('/session/oc-s1/message/revert'))).toBe(true)
    expect(calledUrls.some((u) => u.endsWith('/session/oc-s1/message/unrevert'))).toBe(true)
  })
})

describe('generateSessionTitle', () => {
  it('returns user message when short enough', () => {
    expect(generateSessionTitle('你好世界', '')).toBe('你好世界')
  })

  it('truncates long messages with ellipsis', () => {
    const long = '这是一段非常非常非常长的消息内容，用来测试自动标题生成功能是否能够正确截断并添加省略号表示还有更多内容'
    const title = generateSessionTitle(long, '')
    expect(title.length).toBeLessThanOrEqual(45)
    expect(title.endsWith('…')).toBe(true)
  })

  it('strips code fences and [perm] markers', () => {
    const msg = '[perm] 请执行 ```js\nconsole.log("hi")\n``` 这段代码'
    const title = generateSessionTitle(msg, '')
    expect(title).not.toContain('[perm]')
    expect(title).not.toContain('```')
  })

  it('returns 新会话 for empty input', () => {
    expect(generateSessionTitle('', '')).toBe('新会话')
    expect(generateSessionTitle('   ', '')).toBe('新会话')
  })
})
