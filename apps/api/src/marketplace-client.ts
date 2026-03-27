import fs from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_MARKETPLACE_URL = 'https://agentskillhub.dev'
const FETCH_TIMEOUT = 15_000

function safePathUnder(baseDir: string, relPath: string): string | null {
  if (!relPath || path.isAbsolute(relPath)) return null
  const normalizedRel = relPath.replace(/\\/g, '/')
  if (normalizedRel.includes('\0')) return null
  const resolvedBase = path.resolve(baseDir)
  const resolved = path.resolve(baseDir, normalizedRel)
  const within = resolved === resolvedBase || resolved.startsWith(`${resolvedBase}${path.sep}`)
  return within ? resolved : null
}

export interface MarketplaceSearchResult {
  slug: string
  owner: string
  name: string
  description: string
  source_repo: string
  total_installs: number
}

/** Whether the API process actually called the marketplace origin, and what happened. */
export type MarketplaceSearchMeta = {
  base_url: string
  requested_url: string
  contacted: boolean
  http_status: number | null
  error: string | null
}

export type MarketplaceSearchOutcome = {
  results: MarketplaceSearchResult[]
  meta: MarketplaceSearchMeta
}

export interface MarketplaceSkillDetail {
  slug: string
  owner: string
  name: string
  description: string
  source_repo: string
  skill_path: string
  default_branch: string
  skill_md_raw: string
  file_manifest: Array<{ path: string; size: number }>
  latest_version: string | null
  commit_sha: string | null
}

/**
 * Client-side relevance scoring: the Hub API doesn't guarantee relevance-ordered
 * results, so we rank by how closely the skill matches the query.
 */
function relevanceScore(skill: MarketplaceSearchResult, queryLower: string): number {
  const slugLower = skill.slug.toLowerCase()
  const nameLower = skill.name.toLowerCase()
  const descLower = skill.description.toLowerCase()
  let score = 0

  if (slugLower === queryLower || nameLower === queryLower) score += 100
  else if (slugLower.includes(queryLower) || nameLower.includes(queryLower)) score += 50

  const descPos = descLower.indexOf(queryLower)
  if (descPos !== -1) score += descPos < 80 ? 20 : 10

  score += Math.min(skill.total_installs, 30)
  return score
}

/**
 * HTTP client for the external AI Marketplace (Agent Skills Hub).
 * Maps to the "AI Marketplace" box in the architecture diagram (External Services layer).
 * In production, swap `baseUrl` to the internal Git-backed marketplace.
 */
export class MarketplaceClient {
  private readonly baseUrl: string

  constructor(baseUrl?: string) {
    this.baseUrl = (baseUrl ?? DEFAULT_MARKETPLACE_URL).replace(/\/$/, '')
  }

  get enabled(): boolean {
    return !!this.baseUrl
  }

  async search(query: string, limit = 10): Promise<MarketplaceSearchOutcome> {
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      return {
        results: [],
        meta: {
          base_url: this.baseUrl,
          requested_url: '',
          contacted: false,
          http_status: null,
          error: 'query_too_short',
        },
      }
    }

    const requestedUrl = `${this.baseUrl}/api/v1/search?q=${encodeURIComponent(trimmed)}&limit=${Math.min(limit, 10)}`
    const metaBase = {
      base_url: this.baseUrl,
      requested_url: requestedUrl,
    } as const

    try {
      const resp = await fetch(requestedUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      })
      if (!resp.ok) {
        console.error('[marketplace] search HTTP', resp.status, requestedUrl)
        return {
          results: [],
          meta: {
            ...metaBase,
            contacted: true,
            http_status: resp.status,
            error: `upstream_http_${resp.status}`,
          },
        }
      }

      let json: {
        skills?: Array<{
          slug?: string
          ownerUsername?: string
          displaySlug?: string
          name?: string
          description?: string
          sourceIdentifier?: string
          totalInstalls?: number
        }>
      }
      try {
        json = (await resp.json()) as typeof json
      } catch {
        return {
          results: [],
          meta: {
            ...metaBase,
            contacted: true,
            http_status: resp.status,
            error: 'upstream_invalid_json',
          },
        }
      }

      const queryLower = trimmed.toLowerCase()
      const results = (json.skills ?? [])
        .map((s) => {
          let owner = s.ownerUsername ?? ''
          let slug = s.slug ?? ''
          if (!owner && s.displaySlug?.includes('/')) {
            const [first, ...rest] = s.displaySlug.split('/')
            owner = first!
            slug = rest.join('/') || slug
          }
          if (!owner && s.sourceIdentifier?.includes('/')) {
            owner = s.sourceIdentifier.split('/')[0]!
          }
          return {
            slug,
            owner,
            name: s.name ?? slug,
            description: s.description ?? '',
            source_repo: s.sourceIdentifier ?? '',
            total_installs: s.totalInstalls ?? 0,
          }
        })
        .filter((s) => s.slug)
        .sort((a, b) => relevanceScore(b, queryLower) - relevanceScore(a, queryLower))

      return {
        results,
        meta: {
          ...metaBase,
          contacted: true,
          http_status: resp.status,
          error: null,
        },
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.error('[marketplace] search failed:', msg, requestedUrl)
      return {
        results: [],
        meta: {
          ...metaBase,
          contacted: true,
          http_status: null,
          error: msg,
        },
      }
    }
  }

  async getSkillDetail(owner: string, slug: string): Promise<MarketplaceSkillDetail | null> {
    if (!owner || !slug) return null
    try {
      const url = `${this.baseUrl}/api/v1/u/${encodeURIComponent(owner)}/skills/${encodeURIComponent(slug)}`
      const resp = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      })
      if (!resp.ok) return null
      const json = (await resp.json()) as {
        skill?: {
          slug?: string
          ownerUsername?: string
          name?: string
          description?: string
          sourceIdentifier?: string
          skillPath?: string
          defaultBranch?: string
        }
        latestVersion?: {
          version?: string
          commitSha?: string
          skillMdRaw?: string
          fileManifest?: Array<{ path: string; size: number }>
        }
      }
      const skill = json.skill
      const lv = json.latestVersion
      if (!skill) return null
      return {
        slug: skill.slug ?? slug,
        owner: skill.ownerUsername ?? owner,
        name: skill.name ?? slug,
        description: skill.description ?? '',
        source_repo: skill.sourceIdentifier ?? '',
        skill_path: skill.skillPath ?? slug,
        default_branch: skill.defaultBranch ?? 'main',
        skill_md_raw: lv?.skillMdRaw ?? '',
        file_manifest: lv?.fileManifest ?? [],
        latest_version: lv?.version ?? null,
        commit_sha: lv?.commitSha ?? null,
      }
    } catch (e) {
      console.error('[marketplace] getSkillDetail failed:', e instanceof Error ? e.message : e)
      return null
    }
  }

  /**
   * Download skill files to destDir.
   * Architecture flow: AI Marketplace → git clone → Skills 服务 → upload → .claude/skills/
   * Implementation: API detail (skillMdRaw) → write to disk; fallback to GitHub raw content.
   */
  async downloadToDir(
    owner: string,
    slug: string,
    sourceRepo: string,
    destDir: string,
  ): Promise<{ ok: boolean; files: string[]; error?: string }> {
    const detail = await this.getSkillDetail(owner, slug)

    if (detail?.skill_md_raw) {
      await fs.mkdir(destDir, { recursive: true })
      await fs.writeFile(path.join(destDir, 'SKILL.md'), detail.skill_md_raw, 'utf8')
      const files = ['SKILL.md']

      if (detail.file_manifest.length > 1 && sourceRepo) {
        for (const f of detail.file_manifest) {
          if (f.path === 'SKILL.md') continue
          try {
            const rawUrl = `https://raw.githubusercontent.com/${sourceRepo}/${detail.default_branch}/${detail.skill_path}/${f.path}`
            const resp = await fetch(rawUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
            if (resp.ok) {
              const content = await resp.text()
              const filePath = safePathUnder(destDir, f.path)
              if (!filePath) continue
              await fs.mkdir(path.dirname(filePath), { recursive: true })
              await fs.writeFile(filePath, content, 'utf8')
              files.push(f.path)
            }
          } catch {
            /* supplementary file download is best-effort */
          }
        }
      }
      return { ok: true, files }
    }

    // Fallback: GitHub raw content download (equivalent to git clone + extract)
    if (sourceRepo) {
      const branch = detail?.default_branch ?? 'main'
      const skillPath = detail?.skill_path ?? slug
      try {
        const rawUrl = `https://raw.githubusercontent.com/${sourceRepo}/${branch}/${skillPath}/SKILL.md`
        const resp = await fetch(rawUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
        if (resp.ok) {
          const content = await resp.text()
          await fs.mkdir(destDir, { recursive: true })
          await fs.writeFile(path.join(destDir, 'SKILL.md'), content, 'utf8')
          return { ok: true, files: ['SKILL.md'] }
        }
      } catch {
        /* fall through */
      }
    }

    return { ok: false, files: [], error: 'could not download skill content from marketplace or source repo' }
  }
}
