import 'dotenv/config'
import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import { McpRegistry } from './mcp-registry.js'

function jwtFor(sub: string): string {
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url')
  return `e30.${payload}.x`
}

const hdr = (user: string) => ({
  Authorization: `Bearer ${jwtFor(user)}`,
  'X-Request-Id': `real-llm-${Date.now()}`,
})

function makeSystem() {
  const store = new SessionStore()
  const hub = new SessionSseHub()
  const skills = new SkillsService(new SkillRegistry())
  const mcp = new McpRegistry()
  const app = createApp(store, hub, skills, mcp)
  return { app }
}

async function pollUntil(
  fn: () => Promise<boolean>,
  opts: { maxMs?: number; stepMs?: number } = {},
): Promise<void> {
  const maxMs = opts.maxMs ?? 90_000
  const stepMs = opts.stepMs ?? 500
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error('pollUntil timeout')
}

const enabled = process.env.REAL_LLM_E2E === '1'

describe.runIf(enabled)('real llm integration (no mock)', () => {
  it(
    'creates opencode session and gets non-empty assistant reply',
    async () => {
      expect(process.env.OPENCODE_BASE_URL?.trim()).toBeTruthy()
      expect(process.env.OPENCODE_DIRECTORY?.trim()).toBeTruthy()
      expect(process.env.AUTH_DEV_JWT_SUB === '1' || process.env.AUTH_DEV_JWT_SUB === 'true').toBe(true)

      const userId = `real-llm-${Date.now()}`
      const { app } = makeSystem()

      const sandbox = await app.request('/api/v1/me/sandbox', { headers: hdr(userId) })
      expect(sandbox.status).toBe(200)
      const sb = (await sandbox.json()) as { status: string; opencode_reachable: boolean; note?: string }
      expect(sb.status).toBe('opencode')
      expect(sb.opencode_reachable).toBe(true)

      const create = await app.request('/api/v1/sessions', {
        method: 'POST',
        headers: { ...hdr(userId), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'real llm e2e' }),
      })
      expect(create.status).toBe(201)
      const created = (await create.json()) as { session_id: string; message_source?: string }
      expect(created.session_id).toBeTruthy()
      expect(created.message_source).toBe('opencode')

      const prompt = '请用一句中文回复，并包含“联调成功”四个字。'
      const post = await app.request(`/api/v1/sessions/${created.session_id}/messages`, {
        method: 'POST',
        headers: { ...hdr(userId), 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: prompt }),
      })
      expect(post.status).toBe(202)

      let assistantText = ''
      await pollUntil(async () => {
        const detail = await app.request(`/api/v1/sessions/${created.session_id}`, { headers: hdr(userId) })
        if (detail.status !== 200) return false
        const j = (await detail.json()) as { messages: { role: string; content: string }[] }
        const list = j.messages.filter((m) => m.role === 'assistant' && m.content.trim().length > 0)
        if (!list.length) return false
        assistantText = list[list.length - 1].content
        return !assistantText.includes('[OpenCode] 本轮无文本回复')
      })

      expect(assistantText.trim().length).toBeGreaterThan(0)

      const del = await app.request(`/api/v1/sessions/${created.session_id}`, {
        method: 'DELETE',
        headers: hdr(userId),
      })
      expect([200, 204]).toContain(del.status)
    },
    120_000,
  )
})

