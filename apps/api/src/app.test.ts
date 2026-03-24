import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'

const hdr = (user: string) => ({
  'X-User-Id': user,
  'X-Request-Id': 'test-req-1',
})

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
    const store = new SessionStore()
    const hub = new SessionSseHub()
    const app = createApp(store, hub)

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
    const store = new SessionStore()
    const hub = new SessionSseHub()
    const app = createApp(store, hub)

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
    const app = createApp(new SessionStore(), new SessionSseHub())
    const res = await app.request('/api/v1/me/sandbox', {
      headers: { Authorization: 'Bearer mock-bob', 'X-Request-Id': 'r2' },
    })
    const j = (await res.json()) as { sandbox_id: string }
    expect(j.sandbox_id).toBe('sandbox-bob')
  })

  it('soft-deletes session', async () => {
    const app = createApp(new SessionStore(), new SessionSseHub())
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
