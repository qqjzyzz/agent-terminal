import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OpencodeCircuitOpenError,
  opencodeJson,
  opencodeReloadSkills,
  opencodeResilientFetch,
  resetOpencodeResilienceState,
} from './opencode-client.js'

const cfg = { baseUrl: 'http://opencode.test', directory: '/workspace' }

describe('opencode-client resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    resetOpencodeResilienceState()
  })

  it('retries 5xx with backoff then succeeds', async () => {
    vi.useFakeTimers()
    let n = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        n += 1
        if (n < 4) return new Response('bad', { status: 502 })
        return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      }),
    )

    const p = opencodeJson<{ ok: boolean }>(cfg, 'GET', '/ping')
    await vi.runAllTimersAsync()
    const out = await p
    expect(out).toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('opens circuit after five exhausted 5xx operations', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('e', { status: 503 })))

    for (let i = 0; i < 5; i++) {
      const p = opencodeJson(cfg, 'GET', '/x').catch(() => {})
      await vi.runAllTimersAsync()
      await p
    }

    await expect(opencodeJson(cfg, 'GET', '/x')).rejects.toThrow(OpencodeCircuitOpenError)
    expect(fetch).toHaveBeenCalledTimes(5 * 4)
  })

  it('does not retry 4xx', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })))
    await expect(opencodeJson(cfg, 'GET', '/missing')).rejects.toThrow(/404/)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('clears circuit after successful request following recovery window', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => new Response('e', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    for (let i = 0; i < 5; i++) {
      const p = opencodeJson(cfg, 'GET', '/x').catch(() => {})
      await vi.runAllTimersAsync()
      await p
    }

    await expect(opencodeJson(cfg, 'GET', '/x')).rejects.toThrow(OpencodeCircuitOpenError)

    await vi.advanceTimersByTimeAsync(60_000)

    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }))
    const p2 = opencodeJson(cfg, 'GET', '/ok')
    await vi.runAllTimersAsync()
    await expect(p2).resolves.toEqual({})
  })

  it('opencodeResilientFetch respects user abort', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
    const ac = new AbortController()
    ac.abort()
    await expect(opencodeResilientFetch(cfg, '/z', { signal: ac.signal })).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('opencodeReloadSkills POSTs /skill/reload with directory header', async () => {
    const fetchMock = vi.fn(async () => new Response('[]', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await opencodeReloadSkills(cfg)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/skill/reload')
    expect(init.method).toBe('POST')
    const h = new Headers(init.headers as HeadersInit)
    expect(h.get('x-opencode-directory')).toBe('/workspace')
  })
})
