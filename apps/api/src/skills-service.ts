import fs from 'node:fs/promises'
import path from 'node:path'
import type { InstalledSkill } from './skill-registry.js'
import { SkillRegistry } from './skill-registry.js'

export type CatalogSkill = { skill_ref: string; name: string; description: string }

/**
 * Catalog from local fixtures; when `opencodeWorkspaceDir` is set, install/sync write under
 * `<workspace>/.claude/skills/` (OpenCode discovery).
 */
export class SkillsService {
  constructor(
    private registry: SkillRegistry,
    private catalogRoot: string,
    private opencodeWorkspaceDir: string | null = null,
  ) {}

  /** Writes `AGENTS.md` at workspace root when OpenCode directory is configured (dev doc §4.3). */
  private async persistAgentsMd(sandboxId: string): Promise<void> {
    if (!this.opencodeWorkspaceDir) return
    const body = this.registry.agentsMdFor(sandboxId)
    const p = path.join(this.opencodeWorkspaceDir, 'AGENTS.md')
    await fs.writeFile(p, body, 'utf8')
  }

  async listCatalog(): Promise<CatalogSkill[]> {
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

  async install(sandboxId: string, skillRef: string): Promise<{ skill: InstalledSkill; agents_md: string } | { error: string }> {
    const ref = skillRef.trim()
    if (!ref) return { error: 'skill_ref required' }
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
      return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
    }

    const skill = this.registry.upsert(sandboxId, {
      name,
      source_ref: ref,
      version: '0.0.1',
    })
    return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  async uninstall(sandboxId: string, skillId: string): Promise<{ ok: boolean; agents_md: string }> {
    if (this.opencodeWorkspaceDir) {
      const list = this.registry.list(sandboxId)
      const row = list.find((s) => s.skill_id === skillId)
      const dirName = row?.source_ref ?? skillId
      const dir = path.join(this.opencodeWorkspaceDir, '.claude/skills', dirName)
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      await this.syncInstalledFromWorkspace(sandboxId)
      await this.persistAgentsMd(sandboxId)
      return { ok: true, agents_md: this.registry.agentsMdFor(sandboxId) }
    }
    const ok = this.registry.remove(sandboxId, skillId)
    return { ok, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  async sync(sandboxId: string): Promise<{ count: number; agents_md: string }> {
    if (this.opencodeWorkspaceDir) {
      await this.syncInstalledFromWorkspace(sandboxId)
      await this.persistAgentsMd(sandboxId)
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
