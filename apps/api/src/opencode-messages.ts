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

export type MessagePaginationOpts = {
  limit?: number
  before?: string
}

/** OpenCode GET /session/:id/message → UI rows (supports optional pagination). */
export async function opencodeListSessionMessages(
  cfg: OpencodeClientConfig,
  sessionId: string,
  pagination?: MessagePaginationOpts,
): Promise<UiMessageRow[]> {
  let pathname = `/session/${encodeURIComponent(sessionId)}/message`
  const params = new URLSearchParams()
  if (pagination?.limit && pagination.limit > 0) params.set('limit', String(pagination.limit))
  if (pagination?.before) params.set('before', pagination.before)
  const qs = params.toString()
  if (qs) pathname += `?${qs}`
  const rows = await opencodeJson<unknown[]>(cfg, 'GET', pathname)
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
