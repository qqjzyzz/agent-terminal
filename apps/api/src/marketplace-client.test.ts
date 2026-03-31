import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketplaceClient } from './marketplace-client.js'

describe('MarketplaceClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps marketplace /api/v1/search JSON shape (no ownerUsername) to results', async () => {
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

  it('uses Smithery CLI search when base URL is smithery.ai', async () => {
    const runner = vi.fn(async () => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        skills: [
          {
            slug: 'frontend-design',
            namespace: 'jarredkenny',
            displayName: 'frontend-design',
            description: 'Create distinctive UIs.',
            qualifiedName: 'jarredkenny/frontend-design',
            stars: 4,
          },
        ],
      }),
    }))

    const c = new MarketplaceClient('https://smithery.ai', runner)
    const out = await c.search('frontend', 10)

    expect(runner).toHaveBeenCalled()
    expect(out.meta.contacted).toBe(true)
    expect(out.meta.error).toBeNull()
    expect(out.results).toHaveLength(1)
    expect(out.results[0]).toMatchObject({
      slug: 'frontend-design',
      owner: 'jarredkenny',
      name: 'frontend-design',
      source_repo: 'jarredkenny/frontend-design',
      total_installs: 4,
    })
  })

  it('uses Smithery CLI view for skill detail when base URL is smithery.ai', async () => {
    const runner = vi.fn(async () => ({
      code: 0,
      stderr: '',
      stdout: '---\nname: frontend-design\n---\n\nhello',
    }))

    const c = new MarketplaceClient('https://smithery.ai', runner)
    const detail = await c.getSkillDetail('jarredkenny', 'frontend-design')

    expect(runner).toHaveBeenCalled()
    expect(detail).not.toBeNull()
    expect(detail?.owner).toBe('jarredkenny')
    expect(detail?.slug).toBe('frontend-design')
    expect(detail?.skill_md_raw).toContain('name: frontend-design')
  })
})
