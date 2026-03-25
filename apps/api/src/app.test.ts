import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import { McpRegistry } from './mcp-registry.js'
import { runMockAgentTurn } from './mock-agent.js'
import { resolvePermissionDecision } from './permissions.js'
import type { SsePayload } from './hub.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogPath = path.join(__dirname, '../fixtures/skills-catalog')

const hdr = (user: string) => ({
  'X-User-Id': user,
  'X-Request-Id': 'test-req-1',
})

function makeSystem() {
  const store = new SessionStore()
  const hub = new SessionSseHub()
  const skills = new SkillsService(new SkillRegistry(), catalogPath)
  const mcp = new McpRegistry()
  const app = createApp(store, hub, skills, mcp)
  return { store, hub, skills, mcp, app }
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
  it('creates session, lists, isolates users, sandbox binding', async () => {
    const { app } = makeSystem()

    const sb = await app.request('/api/v1/me/sandbox', { headers: hdr('u1') })
    expect(sb.status).toBe(200)
    const sbJson = (await sb.json()) as { sandbox_id: string }
    expect(sbJson.sandbox_id).toBe('sandbox-u1')

    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 't1' }),
    })
    expect(create.status).toBe(201)
    const created = (await create.json()) as { session_id: string; sandbox_id: string }
    expect(created.sandbox_id).toBe('sandbox-u1')

    const list = await app.request('/api/v1/sessions', { headers: hdr('u1') })
    expect(list.status).toBe(200)
    const listJson = (await list.json()) as { sessions: { session_id: string }[] }
    expect(listJson.sessions.some((s) => s.session_id === created.session_id)).toBe(true)

    const other = await app.request('/api/v1/sessions', { headers: hdr('u2') })
    const otherJson = (await other.json()) as { sessions: unknown[] }
    expect(otherJson.sessions.length).toBe(0)
  })

  it('POST message returns 202; assistant persisted after mock stream', async () => {
    const { app } = makeSystem()

    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('alice'), 'Content-Type': 'application/json' },
      body: '{}',
    })
    const { session_id } = (await create.json()) as { session_id: string }

    const post = await app.request(`/api/v1/sessions/${session_id}/messages`, {
      method: 'POST',
      headers: { ...hdr('alice'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    })
    expect(post.status).toBe(202)

    await pollUntil(async () => {
      const detail = await app.request(`/api/v1/sessions/${session_id}`, { headers: hdr('alice') })
      const j = (await detail.json()) as { messages: { role: string }[] }
      return j.messages.filter((m) => m.role === 'assistant').length >= 1
    })

    const detail = await app.request(`/api/v1/sessions/${session_id}`, { headers: hdr('alice') })
    const j = (await detail.json()) as { messages: { role: string; content: string }[] }
    expect(j.messages.some((m) => m.role === 'user' && m.content === 'hello')).toBe(true)
    expect(j.messages.some((m) => m.role === 'assistant' && m.content.includes('mock-sandbox'))).toBe(true)
  })

  it('Bearer mock- user id', async () => {
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox', {
      headers: { Authorization: 'Bearer mock-bob', 'X-Request-Id': 'r2' },
    })
    const j = (await res.json()) as { sandbox_id: string }
    expect(j.sandbox_id).toBe('sandbox-bob')
  })

  it('JWT sub when AUTH_DEV_JWT_SUB enabled (unverified; dev only)', async () => {
    vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
    try {
      const { app } = makeSystem()
      const payload = Buffer.from(JSON.stringify({ sub: 'jwt-alice' })).toString('base64url')
      const token = `e30.${payload}.x`
      const res = await app.request('/api/v1/me/sandbox', {
        headers: { Authorization: `Bearer ${token}`, 'X-Request-Id': 'r-jwt' },
      })
      const j = (await res.json()) as { sandbox_id: string }
      expect(j.sandbox_id).toBe('sandbox-jwt-alice')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('Bearer mock- wins over X-User-Id', async () => {
    const { app } = makeSystem()
    const res = await app.request('/api/v1/me/sandbox', {
      headers: {
        Authorization: 'Bearer mock-bob',
        'X-User-Id': 'other',
        'X-Request-Id': 'r3',
      },
    })
    const j = (await res.json()) as { sandbox_id: string }
    expect(j.sandbox_id).toBe('sandbox-bob')
  })

  it('soft-deletes session', async () => {
    const { app } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('d1'), 'Content-Type': 'application/json' },
      body: '{}',
    })
    const { session_id } = (await create.json()) as { session_id: string }

    const del = await app.request(`/api/v1/sessions/${session_id}`, {
      method: 'DELETE',
      headers: hdr('d1'),
    })
    expect(del.status).toBe(204)

    const get = await app.request(`/api/v1/sessions/${session_id}`, { headers: hdr('d1') })
    expect(get.status).toBe(404)
  })
})

describe('M2 skills + MCP', () => {
  it('lists catalog, installs, syncs, uninstalls; agents_md updates', async () => {
    const { app } = makeSystem()

    const cat = await app.request('/api/v1/skills/catalog', { headers: hdr('u1') })
    expect(cat.status).toBe(200)
    const catJson = (await cat.json()) as { catalog: { skill_ref: string }[] }
    expect(catJson.catalog.some((c) => c.skill_ref === 'demo-skill')).toBe(true)

    const empty = await app.request('/api/v1/skills', { headers: hdr('u1') })
    const emptyJson = (await empty.json()) as { installed: unknown[]; agents_md: string }
    expect(emptyJson.installed.length).toBe(0)

    const ins = await app.request('/api/v1/skills/install', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: 'demo-skill' }),
    })
    expect(ins.status).toBe(200)
    const insJson = (await ins.json()) as { agents_md: string; skill: { skill_id: string } }
    expect(insJson.agents_md).toContain('demo-skill')

    const syn = await app.request('/api/v1/skills/sync', {
      method: 'POST',
      headers: hdr('u1'),
    })
    expect(syn.status).toBe(200)
    const synJson = (await syn.json()) as { synced: number; skill_versions: Record<string, string> }
    expect(synJson.synced).toBe(1)
    expect(synJson.skill_versions['demo-skill']).toMatch(/0\.0\.\d+/)

    const del = await app.request(`/api/v1/skills/${insJson.skill.skill_id}`, {
      method: 'DELETE',
      headers: hdr('u1'),
    })
    expect(del.status).toBe(200)
  })

  it('writes AGENTS.md under workspace when OpenCode directory is configured', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'at-agents-'))
    try {
      const skills = new SkillsService(new SkillRegistry(), catalogPath, tmp)
      await skills.install('sandbox-u1', 'demo-skill')
      const md = await fs.readFile(path.join(tmp, 'AGENTS.md'), 'utf8')
      expect(md).toContain('demo-skill')
      const installed = await skills.listInstalled('sandbox-u1')
      const row = installed.find((s) => s.source_ref === 'demo-skill')
      expect(row).toBeTruthy()
      await skills.uninstall('sandbox-u1', row!.skill_id)
      const after = await fs.readFile(path.join(tmp, 'AGENTS.md'), 'utf8')
      expect(after).not.toContain('demo-skill')
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  it('MCP register list delete', async () => {
    const { app } = makeSystem()
    const post = await app.request('/api/v1/mcp/servers', {
      method: 'POST',
      headers: { ...hdr('u1'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 't1', url: 'http://mcp.local/sse' }),
    })
    expect(post.status).toBe(201)
    const { server } = (await post.json()) as { server: { id: string } }

    const list = await app.request('/api/v1/mcp/servers', { headers: hdr('u1') })
    const listJson = (await list.json()) as { servers: { id: string }[] }
    expect(listJson.servers.some((s) => s.id === server.id)).toBe(true)

    const rm = await app.request(`/api/v1/mcp/servers/${server.id}`, {
      method: 'DELETE',
      headers: hdr('u1'),
    })
    expect(rm.status).toBe(204)
  })
})

describe('M2 permission + mock agent', () => {
  beforeEach(() => {
    vi.stubEnv('PERMISSION_TIMEOUT_MS', '800')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('resolves permission.request so assistant message completes', async () => {
    const { hub, app } = makeSystem()
    const cap: SsePayload[] = []
    hub.subscribe('sid', (p) => cap.push(p))

    const turn = runMockAgentTurn(hub, 'sid', 'hi [perm]', 'trace-full', 'sandbox-z')
    await pollUntil(async () => cap.some((e) => e.event === 'permission.request'))
    const pr = cap.find((e) => e.event === 'permission.request')!
    const rid = (pr.data as { request_id: string }).request_id
    expect(resolvePermissionDecision(rid, true)).toBe(true)
    await turn

    expect(cap.some((e) => e.event === 'permission.resolved')).toBe(true)
    expect(cap.some((e) => e.event === 'message.delta')).toBe(true)
    expect(cap.some((e) => e.event === 'tool.end' && (e.data as { ok?: boolean }).ok === true)).toBe(true)
  })

  it('POST /permissions/resolve completes session-bound flow', async () => {
    const { app, hub } = makeSystem()
    const create = await app.request('/api/v1/sessions', {
      method: 'POST',
      headers: { ...hdr('perm-user'), 'Content-Type': 'application/json' },
      body: '{}',
    })
    const { session_id } = (await create.json()) as { session_id: string }

    const cap: SsePayload[] = []
    hub.subscribe(session_id, (p) => cap.push(p))

    void app.request(`/api/v1/sessions/${session_id}/messages`, {
      method: 'POST',
      headers: { ...hdr('perm-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'p [perm]' }),
    })

    await pollUntil(async () => cap.some((e) => e.event === 'permission.request'))
    const rid = (cap.find((e) => e.event === 'permission.request')!.data as { request_id: string }).request_id

    const res = await app.request(`/api/v1/sessions/${session_id}/permissions/resolve`, {
      method: 'POST',
      headers: { ...hdr('perm-user'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ request_id: rid, allow: true }),
    })
    expect(res.status).toBe(200)

    await pollUntil(async () => {
      const detail = await app.request(`/api/v1/sessions/${session_id}`, { headers: hdr('perm-user') })
      const j = (await detail.json()) as { messages: { role: string }[] }
      return j.messages.filter((m) => m.role === 'assistant').length >= 1
    })
  })
})
