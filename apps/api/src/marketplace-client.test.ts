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
    const r = await c.search('ab', 10)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({
      slug: 'frontend-design',
      owner: 'anthropics',
      source_repo: 'anthropics/skills',
      total_installs: 3,
    })
  })

  it('returns empty array when upstream HTTP is not ok (silent empty — check logs in prod)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad gateway', { status: 502 })))

    const c = new MarketplaceClient('https://hub.example')
    const r = await c.search('ab', 10)
    expect(r).toEqual([])
  })
})
