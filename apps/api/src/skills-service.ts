import fs from 'node:fs/promises'
import path from 'node:path'
import type { InstalledSkill } from './skill-registry.js'
import { SkillRegistry } from './skill-registry.js'

export type CatalogSkill = { skill_ref: string; name: string; description: string }

/**
 * M2 mock: reads a local directory as if it were `SKILLS_GIT_BASE` clone result.
 * Later: swap `listCatalog` / `readSkillMd` for git + remote sandbox upload.
 */
export class SkillsService {
  constructor(
    private registry: SkillRegistry,
    private catalogRoot: string,
  ) {}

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

  async install(sandboxId: string, skillRef: string): Promise<{ skill: InstalledSkill; agents_md: string } | { error: string }> {
    const ref = skillRef.trim()
    if (!ref) return { error: 'skill_ref required' }
    const mdPath = path.join(this.catalogRoot, ref, 'SKILL.md')
    const raw = await fs.readFile(mdPath, 'utf8').catch(() => '')
    if (!raw.trim()) return { error: 'SKILL.md missing or unreadable' }
    const name = parseFrontmatter(raw, 'name') ?? ref
    const skill = this.registry.upsert(sandboxId, {
      name,
      source_ref: ref,
      version: '0.0.1',
    })
    return { skill, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  uninstall(sandboxId: string, skillId: string): { ok: boolean; agents_md: string } {
    const ok = this.registry.remove(sandboxId, skillId)
    return { ok, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  sync(sandboxId: string): { count: number; agents_md: string } {
    const count = this.registry.syncAll(sandboxId)
    return { count, agents_md: this.registry.agentsMdFor(sandboxId) }
  }

  listInstalled(sandboxId: string): InstalledSkill[] {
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
