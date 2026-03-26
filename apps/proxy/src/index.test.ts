import { describe, it, expect, vi, beforeEach } from 'vitest'
import { app } from './index.js'

beforeEach(() => {
  vi.stubEnv('INTERNAL_SERVICE_TOKEN', '')
  vi.stubEnv('OPENCODE_BASE_URL', 'http://127.0.0.1:4096')
  vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/test-sandbox')
})

describe('health endpoint', () => {
  it('returns 200 with status ok', async () => {
    const res = await app.request('/health')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ok')
    expect(body).toHaveProperty('upstream')
    expect(body).toHaveProperty('workspace')
    expect(body).toHaveProperty('ts')
  })
})

describe('service token auth', () => {
  it('rejects requests when token is required but missing', async () => {
    vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'secret-token-123')
    const res = await app.request('/health')
    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.code).toBe('UNAUTHORIZED')
  })

  it('accepts requests with correct service token', async () => {
    vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'secret-token-123')
    const res = await app.request('/health', {
      headers: { 'X-Service-Token': 'secret-token-123' },
    })
    expect(res.status).toBe(200)
  })
})

describe('CORS', () => {
  it('returns CORS headers on preflight', async () => {
    const res = await app.request('/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3000',
        'Access-Control-Request-Method': 'GET',
      },
    })
    const allow = res.headers.get('Access-Control-Allow-Origin')
    expect(allow).toBe('http://localhost:3000')
  })
})

describe('skill routes', () => {
  it('GET /skill/list returns empty skills when dir does not exist', async () => {
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/nonexistent-dir-' + Date.now())
    const res = await app.request('/skill/list')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.skills).toEqual([])
  })

  it('GET /skill/:ref returns 404 for unknown skill', async () => {
    vi.stubEnv('OPENCODE_DIRECTORY', '/tmp/nonexistent-dir-' + Date.now())
    const res = await app.request('/skill/no-such-skill')
    expect(res.status).toBe(404)
  })

  it('POST /skill/upload rejects missing skill_ref', async () => {
    const res = await app.request('/skill/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: {} }),
    })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('INVALID_BODY')
  })

  it('POST /skill/upload rejects missing files', async () => {
    const res = await app.request('/skill/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skill_ref: 'test-skill' }),
    })
    expect(res.status).toBe(400)
  })

  it('POST /skill/upload rejects invalid JSON', async () => {
    const res = await app.request('/skill/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    })
    expect(res.status).toBe(400)
  })
})

describe('opencode proxy', () => {
  it('returns 502 when upstream is unreachable', async () => {
    vi.stubEnv('OPENCODE_BASE_URL', 'http://127.0.0.1:19999')
    const res = await app.request('/opencode/api/health')
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.code).toBe('UPSTREAM_ERROR')
  })
})
