/**
 * Shared utilities for extracting text from OpenCode message bodies.
 *
 * OpenCode message format: { parts: [{ type, text, ignored?, synthetic? }, ...] }
 */

export interface ExtractTextOptions {
  includeReasoning?: boolean
}

export function extractOpencodeText(body: unknown, opts?: ExtractTextOptions): string {
  if (!body || typeof body !== 'object') return ''
  const o = body as { parts?: unknown[] }
  if (!Array.isArray(o.parts)) return ''
  const chunks: string[] = []
  for (const raw of o.parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as { type?: string; text?: string; ignored?: boolean; synthetic?: boolean }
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
