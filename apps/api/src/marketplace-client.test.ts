import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketplaceClient } from './marketplace-client.js'

describe('MarketplaceClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps agentskillhub.dev /api/v1/search JSON shape (no ownerUsername) to results', async () => {
    const hubPayload = {
      skills: [
        {
          slug: 'frontend-design',
          name: 'frontend-design',
          description: 'Create distinctive UIs.',
          totalInstalls: 3,
          sourceIdentifier: 'anthropics/skills',
        },
      ],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify(hubPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )

    const c = new MarketplaceClient('https://hub.example')
    const out = await c.search('ab', 10)
    expect(out.results).toHaveLength(1)
    expect(out.results[0]).toMatchObject({
      slug: 'frontend-design',
      owner: 'anthropics',
      source_repo: 'anthropics/skills',
      total_installs: 3,
    })
    expect(out.meta.contacted).toBe(true)
    expect(out.meta.http_status).toBe(200)
    expect(out.meta.error).toBeNull()
    expect(out.meta.requested_url).toContain('/api/v1/search?q=ab')
  })

  it('returns meta with HTTP status when upstream is not ok', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad gateway', { status: 502 })))

    const c = new MarketplaceClient('https://hub.example')
    const out = await c.search('ab', 10)
    expect(out.results).toEqual([])
    expect(out.meta.contacted).toBe(true)
    expect(out.meta.http_status).toBe(502)
    expect(out.meta.error).toBe('upstream_http_502')
  })
})
