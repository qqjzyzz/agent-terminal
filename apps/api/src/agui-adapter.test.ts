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
    expect(events[0]?.threadId).toBe('t1')
    expect(events[0]?.runId).toBe('r1')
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

    const started = events.find((e) => e.type === 'RUN_STARTED')
    expect(started?.threadId).toBe('t3')
    expect(started?.runId).toBe('r3')

    const msgStart = events.find((e) => e.type === 'TEXT_MESSAGE_START')
    expect(typeof msgStart?.messageId).toBe('string')

    const content = events.find((e) => e.type === 'TEXT_MESSAGE_CONTENT')
    expect(content?.delta).toContain('AI reply from OpenCode')
    expect(content?.messageId).toBe(msgStart?.messageId)

    const msgEnd = events.find((e) => e.type === 'TEXT_MESSAGE_END')
    expect(msgEnd?.messageId).toBe(msgStart?.messageId)

    const finished = events.find((e) => e.type === 'RUN_FINISHED')
    expect(finished?.threadId).toBe('t3')
    expect(finished?.runId).toBe('r3')
  })

  it('TOOL_CALL_END reuses the same toolCallId as TOOL_CALL_START', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/message')) {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              new Response(JSON.stringify({ parts: [{ type: 'text', text: 'done' }] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            )
          }, 30)
        })
      }
      return new Response('{}', { status: 200 })
    }))

    const store = new SessionStore()
    // Existing session skips await opencodeCreateSession so hub.subscribe is active before publishes.
    await store.createOcSession('user1', 'CK', 't-tool')
    const hub = new SessionSseHub()
    const writer = mockWriter()

    const p = handleAgUiRequest(
      {
        threadId: 't-tool',
        runId: 'r-tool',
        messages: [{ id: 'm1', role: 'user', content: 'x' }],
      },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    // Flush microtasks so handleAgUiRequest passes sandboxForUser and registers hub.subscribe
    // before publish (hub ignores publishes when no subscriber exists yet).
    await Promise.resolve()
    await Promise.resolve()

    hub.publish('t-tool', {
      event: 'tool.start',
      data: { tool_name: 'read_skill', session_id: 't-tool' },
    })
    hub.publish('t-tool', {
      event: 'tool.end',
      data: { tool_name: 'read_skill', session_id: 't-tool' },
    })

    await p

    const events = parseEvents(writer.chunks)
    const start = events.find((e) => e.type === 'TOOL_CALL_START') as
      | { type: string; toolCallId?: string }
      | undefined
    const end = events.find((e) => e.type === 'TOOL_CALL_END') as
      | { type: string; toolCallId?: string }
      | undefined

    expect(start?.toolCallId).toBeDefined()
    expect(end?.toolCallId).toBe(start?.toolCallId)
  })

  it('emits TOOL_CALL_END before RUN_FINISHED when tool.end never arrives', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/message')) {
        return new Response(JSON.stringify({ parts: [{ type: 'text', text: 'ok' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 200 })
    }))

    const store = new SessionStore()
    await store.createOcSession('user1', 'CK', 't-orphan')
    const hub = new SessionSseHub()
    const writer = mockWriter()

    const p = handleAgUiRequest(
      {
        threadId: 't-orphan',
        runId: 'r-orphan',
        messages: [{ id: 'm1', role: 'user', content: 'x' }],
      },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    await Promise.resolve()
    await Promise.resolve()

    hub.publish('t-orphan', {
      event: 'tool.start',
      data: { tool_name: 'read_file', session_id: 't-orphan' },
    })

    await p

    const events = parseEvents(writer.chunks)
    const types = events.map((e) => e.type)
    const startIdx = types.indexOf('TOOL_CALL_START')
    const endIdx = types.indexOf('TOOL_CALL_END')
    const finishedIdx = types.indexOf('RUN_FINISHED')

    expect(startIdx).toBeGreaterThanOrEqual(0)
    expect(endIdx).toBeGreaterThan(startIdx)
    expect(finishedIdx).toBeGreaterThan(endIdx)

    const start = events[startIdx] as { toolCallId?: string }
    const end = events[endIdx] as { toolCallId?: string }
    expect(end.toolCallId).toBe(start.toolCallId)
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

  it('auto-updates session title for CopilotChat default title', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/ws')

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/message')) {
        return new Response(
          JSON.stringify({ parts: [{ type: 'text', text: 'done' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    }))

    const store = new SessionStore()
    await store.createOcSession('user1', 'CopilotKit Session', 'oc-copilot-1', Date.now(), 'thread-copilot-1')
    const hub = new SessionSseHub()
    const writer = mockWriter()

    await handleAgUiRequest(
      {
        threadId: 'thread-copilot-1',
        runId: 'r-copilot-1',
        messages: [{ id: 'm1', role: 'user', content: '帮我整理今天晨会的待办事项' }],
      },
      writer,
      store,
      hub,
      null,
      'user1',
    )

    const session = store.getSession('thread-copilot-1', 'user1')
    expect(session?.title).toBe('帮我整理今天晨会的待办事项')
  })
})
