import fs from 'node:fs/promises'
import path from 'node:path'
import type { InstalledSkill } from './skill-registry.js'
import { SkillRegistry } from './skill-registry.js'
import type { MarketplaceClient, MarketplaceSearchOutcome } from './marketplace-client.js'
import type { OpencodeClientConfig } from './opencode-client.js'
import { opencodeReloadSkills } from './opencode-client.js'

export type CatalogSkill = { skill_ref: string; name: string; description: string }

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
  ) {}

  /** Writes `AGENTS.md` at workspace root when OpenCode directory is configured (dev doc §4.3). */
  private async persistAgentsMd(sandboxId: string): Promise<void> {
    if (!this.opencodeWorkspaceDir) return
    const body = this.registry.agentsMdFor(sandboxId)
    const p = path.join(this.opencodeWorkspaceDir, 'AGENTS.md')
    await fs.writeFile(p, body, 'utf8')
  }

  /** Best-effort: OpenCode caches skills; refresh after disk writes under OPENCODE_DIRECTORY. */
  private async notifyOpencodeSkillsReload(): Promise<void> {
    if (!this.opencodeCfg || !this.opencodeWorkspaceDir) return
    try {
      await opencodeReloadSkills(this.opencodeCfg)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.warn(`[skills] opencode skill reload failed: ${msg}`)
    }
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
    const ref = skillRef.trim()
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
    if (this.opencodeWorkspaceDir) {
      const list = this.registry.list(sandboxId)
      const row = list.find((s) => s.skill_id === skillId)
      const dirName = row?.source_ref ?? skillId
      const cleanRef = dirName.replace(/^marketplace:.*\//, '')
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
    if (this.opencodeWorkspaceDir) await this.syncInstalledFromWorkspace(sandboxId)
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
