import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleAgUiRequest } from './agui-adapter.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'

function mockWriter() {
  const chunks: string[] = []
  let closed = false
  return {
    chunks,
    get closed() { return closed },
    write: (data: string) => { chunks.push(data) },
    close: () => { closed = true },
  }
}

function parseEvents(chunks: string[]): Array<{ type: string; [k: string]: unknown }> {
  return chunks
    .map((c) => c.replace(/^data: /, '').trim())
    .filter(Boolean)
    .map((j) => JSON.parse(j))
}

describe('agui-adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('emits RUN_ERROR when OpenCode is not configured', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', '')
    vi.stubEnv('OPENCODE_DIRECTORY', '')
    const store = new SessionStore()
    const hub = new SessionSseHub()
    const writer = mockWriter()

    await handleAgUiRequest(
      { threadId: 't1', runId: 'r1', messages: [{ id: 'm1', role: 'user', content: 'hi' }] },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    const events = parseEvents(writer.chunks)
    expect(events[0]?.type).toBe('RUN_STARTED')
    expect(events[1]?.type).toBe('RUN_ERROR')
    expect(events[1]?.message).toMatch(/not configured/i)
    expect(writer.closed).toBe(true)
  })

  it('emits RUN_ERROR when no user message is found', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')
    const store = new SessionStore()
    const hub = new SessionSseHub()
    const writer = mockWriter()

    await handleAgUiRequest(
      { threadId: 't2', runId: 'r2', messages: [{ id: 'm1', role: 'assistant', content: 'hi' }] },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    const events = parseEvents(writer.chunks)
    expect(events[0]?.type).toBe('RUN_STARTED')
    expect(events[1]?.type).toBe('RUN_ERROR')
    expect(events[1]?.message).toMatch(/no user message/i)
  })

  it('full flow: creates session, sends message, emits AG-UI events', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/session') && !url.includes('/message')) {
        return new Response(JSON.stringify({ id: 'oc-sess-1', title: 'CK' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/message')) {
        return new Response(
          JSON.stringify({ parts: [{ type: 'text', text: 'AI reply from OpenCode' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    }))

    const store = new SessionStore()
    const hub = new SessionSseHub()
    const writer = mockWriter()

    await handleAgUiRequest(
      {
        threadId: 't3',
        runId: 'r3',
        messages: [{ id: 'm1', role: 'user', content: 'test prompt' }],
      },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    const events = parseEvents(writer.chunks)
    const types = events.map((e) => e.type)

    expect(types[0]).toBe('RUN_STARTED')
    expect(types).toContain('TEXT_MESSAGE_START')
    expect(types).toContain('TEXT_MESSAGE_CONTENT')
    expect(types).toContain('TEXT_MESSAGE_END')
    expect(types[types.length - 1]).toBe('RUN_FINISHED')
    expect(writer.closed).toBe(true)

    const content = events.find((e) => e.type === 'TEXT_MESSAGE_CONTENT')
    expect(content?.delta).toContain('AI reply from OpenCode')
  })

  it('emits RUN_ERROR on OpenCode failure', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    // Return 400 (non-retryable) to avoid hitting resilience retry backoff timers.
    vi.stubGlobal('fetch', vi.fn(async () => {
      return new Response('error', { status: 400 })
    }))

    const store = new SessionStore()
    const hub = new SessionSseHub()
    const writer = mockWriter()

    await handleAgUiRequest(
      {
        threadId: 't4',
        runId: 'r4',
        messages: [{ id: 'm1', role: 'user', content: 'fail test' }],
      },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    const events = parseEvents(writer.chunks)
    const types = events.map((e) => e.type)
    expect(types).toContain('RUN_STARTED')
    expect(types).toContain('RUN_ERROR')
    expect(writer.closed).toBe(true)
  })
})
