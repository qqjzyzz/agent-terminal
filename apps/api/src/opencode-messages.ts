import type { OpencodeClientConfig } from './opencode-client.js'
import { opencodeJson } from './opencode-client.js'

export type UiMessageRow = {
  message_id: string
  role: string
  content: string
  created_at: string
}

function partsToText(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  const chunks: string[] = []
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as { type?: string; text?: string; ignored?: boolean; synthetic?: boolean }
    if (p.type === 'text') {
      if (p.ignored || p.synthetic) continue
      if (typeof p.text === 'string' && p.text) chunks.push(p.text)
      continue
    }
    if (p.type === 'reasoning' && typeof p.text === 'string' && p.text.trim()) {
      chunks.push(p.text)
    }
  }
  return chunks.join('')
}

/** OpenCode GET /session/:id/message → UI rows */
export async function opencodeListSessionMessages(
  cfg: OpencodeClientConfig,
  sessionId: string,
): Promise<UiMessageRow[]> {
  const rows = await opencodeJson<unknown[]>(cfg, 'GET', `/session/${encodeURIComponent(sessionId)}/message`)
  if (!Array.isArray(rows)) return []
  const out: UiMessageRow[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const w = raw as {
      info?: { id?: string; role?: string; time?: { created?: number } }
      parts?: unknown
    }
    const id = w.info?.id
    const role = w.info?.role
    if (typeof id !== 'string' || (role !== 'user' && role !== 'assistant')) continue
    const t = w.info?.time?.created
    out.push({
      message_id: id,
      role,
      content: partsToText(w.parts),
      created_at: new Date(typeof t === 'number' ? t : 0).toISOString(),
    })
  }
  return out
}
