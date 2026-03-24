import { randomUUID } from 'node:crypto'

export interface InstalledSkill {
  skill_id: string
  name: string
  source_ref: string
  installed_at: string
  last_synced_at: string
  version: string
}

/** Per-sandbox installed skills + generated AGENTS.md (M2 mock; replace with real sandbox sync). */
export class SkillRegistry {
  private bySandbox = new Map<string, InstalledSkill[]>()
  private agentsMd = new Map<string, string>()

  list(sandboxId: string): InstalledSkill[] {
    return [...(this.bySandbox.get(sandboxId) ?? [])]
  }

  agentsMdFor(sandboxId: string): string {
    return this.agentsMd.get(sandboxId) ?? this.defaultAgentsMd(sandboxId)
  }

  upsert(sandboxId: string, skill: Omit<InstalledSkill, 'skill_id' | 'installed_at'> & { skill_id?: string }): InstalledSkill {
    const list = [...(this.bySandbox.get(sandboxId) ?? [])]
    const existing = list.findIndex((s) => s.source_ref === skill.source_ref)
    const row: InstalledSkill = {
      skill_id: skill.skill_id ?? randomUUID(),
      name: skill.name,
      source_ref: skill.source_ref,
      version: skill.version,
      installed_at: existing >= 0 ? list[existing]!.installed_at : new Date().toISOString(),
      last_synced_at: new Date().toISOString(),
    }
    if (existing >= 0) list[existing] = row
    else list.push(row)
    this.bySandbox.set(sandboxId, list)
    this.rebuildAgentsMd(sandboxId, list)
    return row
  }

  remove(sandboxId: string, skillId: string): boolean {
    const list = [...(this.bySandbox.get(sandboxId) ?? [])]
    const next = list.filter((s) => s.skill_id !== skillId)
    if (next.length === list.length) return false
    this.bySandbox.set(sandboxId, next)
    this.rebuildAgentsMd(sandboxId, next)
    return true
  }

  /** Replace installed list (e.g. rescan `.claude/skills` on disk). */
  setAllForSandbox(sandboxId: string, skills: InstalledSkill[]): void {
    this.bySandbox.set(sandboxId, [...skills])
    this.rebuildAgentsMd(sandboxId, skills)
  }

  syncAll(sandboxId: string): number {
    const list = [...(this.bySandbox.get(sandboxId) ?? [])]
    const now = new Date().toISOString()
    const next = list.map((s) => ({ ...s, last_synced_at: now, version: bumpPatch(s.version) }))
    this.bySandbox.set(sandboxId, next)
    this.rebuildAgentsMd(sandboxId, next)
    return next.length
  }

  skillVersionsSummary(sandboxId: string): Record<string, string> {
    const o: Record<string, string> = {}
    for (const s of this.bySandbox.get(sandboxId) ?? []) o[s.name] = s.version
    return o
  }

  private defaultAgentsMd(sandboxId: string): string {
    return `# AGENTS\n\nsandbox: ${sandboxId}\n\n（尚未安装技能）\n`
  }

  private rebuildAgentsMd(sandboxId: string, skills: InstalledSkill[]): void {
    const lines = [
      '# AGENTS',
      '',
      `sandbox_id: ${sandboxId}`,
      '',
      '## Installed skills',
      '',
      ...skills.map((s) => `- **${s.name}** (\`${s.source_ref}\`) — v${s.version} — synced ${s.last_synced_at}`),
      '',
    ]
    this.agentsMd.set(sandboxId, lines.join('\n'))
  }
}

function bumpPatch(v: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v)
  if (!m) return v
  const major = m[1]!
  const minor = m[2]!
  const patch = String(Number(m[3]!) + 1)
  return `${major}.${minor}.${patch}`
}
