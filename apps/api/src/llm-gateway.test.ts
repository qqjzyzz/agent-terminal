import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenCodeLlmGateway, type LlmGateway } from './llm-gateway.js'

describe('OpenCodeLlmGateway', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('reports disabled when env vars are not set', () => {
    const gw = new OpenCodeLlmGateway(null)
    expect(gw.enabled()).toBe(false)
    expect(gw.route).toBe('opencode')
  })

  it('reports enabled when config is provided', () => {
    const gw = new OpenCodeLlmGateway({ baseUrl: 'http://oc.test', directory: '/ws' })
    expect(gw.enabled()).toBe(true)
  })

  it('throws on sendMessage when disabled', async () => {
    const gw = new OpenCodeLlmGateway(null)
    await expect(gw.sendMessage('s1', 'hi')).rejects.toThrow(/not configured/)
  })

  it('throws on createSession when disabled', async () => {
    const gw = new OpenCodeLlmGateway(null)
    await expect(gw.createSession('test')).rejects.toThrow(/not configured/)
  })

  it('delegates sendMessage to OpenCode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ parts: [{ type: 'text', text: 'reply' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const gw = new OpenCodeLlmGateway({ baseUrl: 'http://oc.test', directory: '/ws' })
    const result = await gw.sendMessage('s1', 'hello')
    expect(result.route).toBe('opencode')
    expect(result.body).toBeTruthy()
  })

  it('delegates createSession to OpenCode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ id: 'oc-new', title: 'test' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const gw = new OpenCodeLlmGateway({ baseUrl: 'http://oc.test', directory: '/ws' })
    const session = await gw.createSession('my session')
    expect(session.id).toBe('oc-new')
  })

  it('satisfies LlmGateway interface', () => {
    const gw: LlmGateway = new OpenCodeLlmGateway(null)
    expect(gw.route).toBe('opencode')
    expect(typeof gw.enabled).toBe('function')
    expect(typeof gw.sendMessage).toBe('function')
    expect(typeof gw.createSession).toBe('function')
  })

  it('reads config from env when no constructor arg', () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://env-oc.test')
    vi.stubEnv('OPENCODE_DIRECTORY', '/env-ws')
    const gw = new OpenCodeLlmGateway()
    expect(gw.enabled()).toBe(true)
    expect(gw.getConfig()?.baseUrl).toBe('http://env-oc.test')
  })
})
