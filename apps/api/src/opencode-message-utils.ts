/**
 * Shared utilities for extracting text from OpenCode message bodies.
 *
 * OpenCode message format: { parts: [{ type, text, ignored?, synthetic? }, ...] }
 */

export interface ExtractTextOptions {
  includeReasoning?: boolean
}

type MessagePart = {
  type?: string
  text?: string
  ignored?: boolean
  synthetic?: boolean
}

export function extractOpencodeText(body: unknown, opts?: ExtractTextOptions): string {
  const parts = resolveParts(body)
  if (!parts.length) return ''
  const chunks: string[] = []
  for (const p of parts) {
    if (p.type === 'text') {
      if (p.ignored || p.synthetic) continue
      if (typeof p.text === 'string' && p.text) chunks.push(p.text)
      continue
    }
    if (opts?.includeReasoning && p.type === 'reasoning' && typeof p.text === 'string' && p.text.trim()) {
      chunks.push(p.text)
    }
  }
  return chunks.join('')
}

function resolveParts(body: unknown): MessagePart[] {
  if (!body || typeof body !== 'object') return []
  const o = body as Record<string, unknown>

  // Standard response shape: { parts: [...] }
  if (Array.isArray(o.parts)) return normalizeParts(o.parts)

  // Some gateways wrap response into { message: { parts: [...] } }.
  const message = o.message
  if (message && typeof message === 'object') {
    const m = message as Record<string, unknown>
    if (Array.isArray(m.parts)) return normalizeParts(m.parts)
  }

  // Some routes may return a message list; prefer last assistant entry.
  if (Array.isArray(o.messages)) {
    const rows = o.messages as unknown[]
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]
      if (!row || typeof row !== 'object') continue
      const r = row as Record<string, unknown>
      if (r.role !== undefined && r.role !== 'assistant') continue
      if (Array.isArray(r.parts)) return normalizeParts(r.parts)
      if (r.message && typeof r.message === 'object') {
        const rm = r.message as Record<string, unknown>
        if (Array.isArray(rm.parts)) return normalizeParts(rm.parts)
      }
    }
  }

  return []
}

function normalizeParts(parts: unknown[]): MessagePart[] {
  return parts.filter((p): p is MessagePart => Boolean(p) && typeof p === 'object')
}
