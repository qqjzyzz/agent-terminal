import fs from 'node:fs/promises'
import path from 'node:path'
import type { InstalledSkill } from './skill-registry.js'
import { SkillRegistry } from './skill-registry.js'
import type { MarketplaceClient, MarketplaceSearchOutcome } from './marketplace-client.js'
import type { OpencodeClientConfig } from './opencode-client.js'
import { opencodeReloadSkills } from './opencode-client.js'

export type CatalogSkill = { skill_ref: string; name: string; description: string }

function sanitizeSkillRef(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const safe = path.basename(trimmed)
  if (!safe || safe === '.' || safe === '..' || safe !== trimmed) return null
  if (!/^[a-zA-Z0-9._-]+$/.test(safe)) return null
  return safe
}

/**
 * Catalog from controlled source root (`SKILLS_GIT_BASE` in API env).
 * When `opencodeWorkspaceDir` is set, install/sync write under
 * `<workspace>/.claude/skills/` (OpenCode discovery).
 *
 * Marketplace integration: when a MarketplaceClient is provided, supports
 * searching the external AI Marketplace and installing skills from it
 * (architecture: AI Marketplace → git clone → Skills 服务 → upload → .claude/skills/).
 */
export class SkillsService {
  constructor(
    private registry: SkillRegistry,
    private catalogRoot: string | null,
    private opencodeWorkspaceDir: string | null = null,
    private marketplace: MarketplaceClient | null = null,
    private opencodeCfg: OpencodeClientConfig | null = null,
    private skillsProxyBaseUrl: string | null = null,
    private serviceToken: string | null = null,
  ) {}

  /** Writes `AGENTS.md` at workspace root when OpenCode directory is configured (dev doc §4.3). */
  private async persistAgentsMd(sandboxId: string): Promise<void> {
    if (this.skillsProxyBaseUrl) {
      await this.proxyJson('/skill/agents-md', {
        method: 'PUT',
        body: JSON.stringify({ content: this.registry.agentsMdFor(sandboxId) }),
      }).catch(() => {})
      return
    }
    if (!this.opencodeWorkspaceDir) return
    const body = this.registry.agentsMdFor(sandboxId)
    const p = path.join(this.opencodeWorkspaceDir, 'AGENTS.md')
    await fs.writeFile(p, body, 'utf8')
  }

  /** Best-effort: OpenCode caches skills; refresh after disk writes under OPENCODE_DIRECTORY. */
  private async notifyOpencodeSkillsReload(): Promise<void> {
    if (!this.opencodeCfg) return
    try {
      await opencodeReloadSkills(this.opencodeCfg)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.warn(`[skills] opencode skill reload failed: ${msg}`)
    }
  }

  private proxyEnabled(): boolean {
    return Boolean(this.skillsProxyBaseUrl)
  }

  private proxyUrl(pathname: string): string {
    const base = (this.skillsProxyBaseUrl ?? '').replace(/\/$/, '')
    const p = pathname.startsWith('/') ? pathname : `/${pathname}`
    return `${base}${p}`
  }

  private async proxyJson(pathname: string, init: RequestInit = {}): Promise<unknown> {
    if (!this.proxyEnabled()) throw new Error('skills proxy not configured')
    const headers = new Headers(init.headers)
    if (!headers.has('Content-Type') && init.body) headers.set('Content-Type', 'application/json')
    if (this.serviceToken) headers.set('X-Service-Token', this.serviceToken)
    const res = await fetch(this.proxyUrl(pathname), { ...init, headers })
    const text = await res.text()
    if (!res.ok) throw new Error(`skills proxy ${pathname} ${res.status}: ${text.slice(0, 300)}`)
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  private async collectFiles(rootDir: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    const walk = async (absDir: string, relBase = ''): Promise<void> => {
      const entries = await fs.readdir(absDir, { withFileTypes: true })
      for (const ent of entries) {
        const abs = path.join(absDir, ent.name)
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name
        if (ent.isDirectory()) {
          await walk(abs, rel)
          continue
        }
        if (!ent.isFile()) continue
        const content = await fs.readFile(abs, 'utf8').catch(() => '')
        files[rel] = content
      }
    }
    await walk(rootDir)
    return files
  }

  private async syncInstalledFromProxy(sandboxId: string): Promise<void> {
    const listPayload = (await this.proxyJson('/skill/list')) as { skills?: Array<{ name?: string }> } | null
    const list = Array.isArray(listPayload?.skills) ? listPayload.skills : []
    const now = new Date().toISOString()
    const rows: InstalledSkill[] = []
    for (const item of list) {
      const ref = typeof item.name === 'string' ? item.name : ''
      if (!ref) continue
      const detail = (await this.proxyJson(`/skill/${encodeURIComponent(ref)}`)) as { skill_md?: string } | null
      const raw = typeof detail?.skill_md === 'string' ? detail.skill_md : ''
      const name = parseFrontmatter(raw, 'name') ?? ref
      rows.push({
        skill_id: ref,
        name,
        source_ref: ref,
        installed_at: now,
        last_synced_at: now,
        version: `0.0.${Math.floor(Date.now() / 1000) % 100000}`,
      })
    }
    rows.sort((a, b) => a.source_ref.localeCompare(b.source_ref))
    this.registry.setAllForSandbox(sandboxId, rows)
  }

  /** List local catalog skills (from SKILLS_GIT_BASE). */
  async listCatalog(): Promise<CatalogSkill[]> {
    if (!this.catalogRoot) return []
    const entries = await fs.readdir(this.catalogRoot, { withFileTypes: true }).catch(() => [] as import('node:fs').Dirent[])
    const out: CatalogSkill[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const skill_ref = ent.name
      const mdPath = path.join(this.catalogRoot, skill_ref, 'SKILL.md')
      const raw = await fs.readFile(mdPath, 'utf8').catch(() => '')
      if (!raw.trim()) continue
      out.push({
        skill_ref,
        name: parseFrontmatter(raw, 'name') ?? skill_ref,
        description: parseFrontmatter(raw, 'description') ?? '',
      })
    }
    return out.sort((a, b) => a.skill_ref.localeCompare(b.skill_ref))
  }

  /** Search the external AI Marketplace (server-side fetch to Hub origin). */
  async searchMarketplace(query: string, limit = 10): Promise<MarketplaceSearchOutcome> {
    if (!this.marketplace?.enabled) {
      return {
        results: [],
        meta: {
          base_url: '',
          requested_url: '',
          contacted: false,
          http_status: null,
          error: 'marketplace_not_configured',
        },
      }
    }
    return this.marketplace.search(query, limit)
  }

  async syncInstalledFromWorkspace(sandboxId: string): Promise<void> {
    if (!this.opencodeWorkspaceDir) return
    const root = path.join(this.opencodeWorkspaceDir, '.claude/skills')
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [] as import('node:fs').Dirent[])
    const rows: InstalledSkill[] = []
    const now = new Date().toISOString()
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const ref = ent.name
      const mdPath = path.join(root, ref, 'SKILL.md')
      const raw = await fs.readFile(mdPath, 'utf8').catch(() => '')
      if (!raw.trim()) continue
      const st = await fs.stat(mdPath).catch(() => null)
      const ver = st ? `0.0.${Math.floor(st.mtimeMs / 1000) % 100000}` : '0.0.1'
      rows.push({
        skill_id: ref,
        name: parseFrontmatter(raw, 'name') ?? ref,
        source_ref: ref,
        installed_at: now,
        last_synced_at: now,
        version: ver,
      })
    }
    rows.sort((a, b) => a.source_ref.localeCompare(b.source_ref))
    this.registry.setAllForSandbox(sandboxId, rows)
  }

  /**
   * Install a skill. Supports two sources:
   * - `source === 'local'` (default): install from local SKILLS_GIT_BASE catalog
   * - `source === 'marketplace'`: download from AI Marketplace (Agent Skills Hub)
   */
  async install(
    sandboxId: string,
    skillRef: string,
    opts?: { source?: 'local' | 'marketplace'; owner?: string; source_repo?: string },
  ): Promise<{ skill: InstalledSkill; agents_md: string } | { error: string }> {
    const ref = sanitizeSkillRef(skillRef)
    if (!ref) return { error: 'skill_ref required' }
    const source = opts?.source ?? 'local'

    if (source === 'marketplace') {
      return this.installFromMarketplace(sandboxId, ref, opts?.owner ?? '', opts?.source_repo ?? '')
    }
    return this.installFromLocalCatalog(sandboxId, ref)
  }

  private async installFromLocalCatalog(
    sandboxId: string,
    ref: string,
  ): Promise<{ skill: InstalledSkill; agents_md: string } | { error: string }> {
    if (!this.catalogRoot) return { error: 'local catalog not configured (SKILLS_GIT_BASE)' }
    const srcDir = path.join(this.catalogRoot, ref)
    const mdPath = path.join(srcDir, 'SKILL.md')
    const raw = await fs.readFile(mdPath, 'utf8').catch(() => '')
    if (!raw.trim()) return { error: 'SKILL.md missing or unreadable' }
    const name = parseFrontmatter(raw, 'name') ?? ref

    if (this.proxyEnabled()) {
      const files = await this.collectFiles(srcDir)
      if (!files['SKILL.md']) return { error: 'SKILL.md missing or unreadable' }
      await this.proxyJson('/skill/upload', {
        method: 'POST',
        body: JSON.stringify({ skill_ref: ref, files }),
      })
      await this.syncInstalledFromProxy(sandboxId)
      const skill = this.registry.list(sandboxId).find((s) => s.source_ref === ref)
      if (!skill) return { error: 'install upload failed' }
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    if (this.opencodeWorkspaceDir) {
      const dest = path.join(this.opencodeWorkspaceDir, '.claude/skills', ref)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.cp(srcDir, dest, { recursive: true })
      await this.syncInstalledFromWorkspace(sandboxId)
      const skill = this.registry.list(sandboxId).find((s) => s.source_ref === ref)
      if (!skill) return { error: 'install copy failed' }
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    const skill = this.registry.upsert(sandboxId, { name, source_ref: ref, version: '0.0.1' })
    return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  /**
   * Install from AI Marketplace.
   * Architecture: AI Marketplace → (git clone) → Skills 服务 → upload SKILL.md → .claude/skills/
   */
  private async installFromMarketplace(
    sandboxId: string,
    slug: string,
    owner: string,
    sourceRepo: string,
  ): Promise<{ skill: InstalledSkill; agents_md: string } | { error: string }> {
    if (!this.marketplace) return { error: 'marketplace not configured' }

    const destRoot = this.opencodeWorkspaceDir
      ? path.join(this.opencodeWorkspaceDir, '.claude/skills', slug)
      : null

    if (this.proxyEnabled() && !destRoot) {
      const detail = await this.marketplace.getSkillDetail(owner, slug)
      if (!detail?.skill_md_raw) return { error: 'could not fetch skill from marketplace' }
      await this.proxyJson('/skill/upload', {
        method: 'POST',
        body: JSON.stringify({
          skill_ref: slug,
          files: {
            'SKILL.md': detail.skill_md_raw,
          },
        }),
      })
      await this.syncInstalledFromProxy(sandboxId)
      const skill = this.registry.list(sandboxId).find((s) => s.source_ref === slug)
      if (!skill) return { error: 'marketplace install: sync failed after upload' }
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    if (!destRoot) {
      const detail = await this.marketplace.getSkillDetail(owner, slug)
      if (!detail?.skill_md_raw) return { error: 'could not fetch skill from marketplace' }
      const name = parseFrontmatter(detail.skill_md_raw, 'name') ?? detail.name ?? slug
      const skill = this.registry.upsert(sandboxId, {
        name,
        source_ref: `marketplace:${owner}/${slug}`,
        version: detail.latest_version ?? '0.0.1',
      })
      return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    const result = await this.marketplace.downloadToDir(owner, slug, sourceRepo, destRoot)
    if (!result.ok) return { error: result.error ?? 'marketplace download failed' }

    await this.syncInstalledFromWorkspace(sandboxId)
    const skill = this.registry.list(sandboxId).find((s) => s.source_ref === slug)
    if (!skill) return { error: 'marketplace install: sync failed after download' }
    await this.persistAgentsMd(sandboxId)
    await this.notifyOpencodeSkillsReload()
    console.log(`[skills] installed from marketplace: ${owner}/${slug} → ${destRoot} (${result.files.join(', ')})`)
    return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  async uninstall(sandboxId: string, skillId: string): Promise<{ ok: boolean; agents_md: string }> {
    if (this.proxyEnabled()) {
      const list = this.registry.list(sandboxId)
      const row = list.find((s) => s.skill_id === skillId)
      const dirName = row?.source_ref ?? skillId
      const cleanRef = sanitizeSkillRef(dirName.replace(/^marketplace:.*\//, ''))
      if (!cleanRef) return { ok: false, agents_md: this.registry.agentsMdFor(sandboxId) }
      await this.proxyJson(`/skill/${encodeURIComponent(cleanRef)}`, { method: 'DELETE' }).catch(() => null)
      await this.syncInstalledFromProxy(sandboxId)
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      return { ok: true, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    if (this.opencodeWorkspaceDir) {
      const list = this.registry.list(sandboxId)
      const row = list.find((s) => s.skill_id === skillId)
      const dirName = row?.source_ref ?? skillId
      const cleanRef = sanitizeSkillRef(dirName.replace(/^marketplace:.*\//, ''))
      if (!cleanRef) return { ok: false, agents_md: this.registry.agentsMdFor(sandboxId) }
      const dir = path.join(this.opencodeWorkspaceDir, '.claude/skills', cleanRef)
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      await this.syncInstalledFromWorkspace(sandboxId)
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      return { ok: true, agents_md: this.registry.agentsMdFor(sandboxId) }
    }
    const ok = this.registry.remove(sandboxId, skillId)
    return { ok, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  async sync(sandboxId: string): Promise<{ count: number; agents_md: string }> {
    if (this.proxyEnabled()) {
      await this.syncInstalledFromProxy(sandboxId)
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      const count = this.registry.list(sandboxId).length
      return { count, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    if (this.opencodeWorkspaceDir) {
      await this.syncInstalledFromWorkspace(sandboxId)
      await this.persistAgentsMd(sandboxId)
      await this.notifyOpencodeSkillsReload()
      const count = this.registry.list(sandboxId).length
      return { count, agents_md: this.registry.agentsMdFor(sandboxId) }
    }
    const count = this.registry.syncAll(sandboxId)
    return { count, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  async listInstalled(sandboxId: string): Promise<InstalledSkill[]> {
    if (this.proxyEnabled()) await this.syncInstalledFromProxy(sandboxId)
    else if (this.opencodeWorkspaceDir) await this.syncInstalledFromWorkspace(sandboxId)
    return this.registry.list(sandboxId)
  }

  agentsMd(sandboxId: string): string {
    return this.registry.agentsMdFor(sandboxId)
  }

  skillVersions(sandboxId: string): Record<string, string> {
    return this.registry.skillVersionsSummary(sandboxId)
  }
}

function parseFrontmatter(md: string, key: string): string | undefined {
  const m = new RegExp(`^${key}:\\s*(.+)\\s*$`, 'mi').exec(md)
  return m?.[1]?.trim()
}
