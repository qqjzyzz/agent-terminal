import fs from 'node:fs/promises'
import path from 'node:path'
import type { Session } from './store.js'

const VERSION = 1

export type PersistFile = {
  version: number
  sessions: Session[]
}

export async function loadSessionMeta(filepath: string): Promise<Session[]> {
  const raw = await fs.readFile(filepath, 'utf8').catch(() => '')
  if (!raw.trim()) return []
  try {
    const j = JSON.parse(raw) as PersistFile
    if (j.version !== VERSION || !Array.isArray(j.sessions)) return []
    return j.sessions.filter((s) => s && typeof s.session_id === 'string')
  } catch {
    return []
  }
}

export async function saveSessionMeta(filepath: string, sessions: Iterable<Session>): Promise<void> {
  const dir = path.dirname(filepath)
  await fs.mkdir(dir, { recursive: true })
  const list = [...sessions].filter((s) => !s.deleted)
  const payload: PersistFile = { version: VERSION, sessions: list }
  await fs.writeFile(filepath, JSON.stringify(payload, null, 2), 'utf8')
}
