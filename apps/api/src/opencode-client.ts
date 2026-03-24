/**
 * Minimal HTTP client for OpenCode headless server (packages/opencode serve, default :4096).
 * Uses the same headers as the desktop app: x-opencode-directory for workspace binding.
 */

export type OpencodeClientConfig = {
  baseUrl: string
  directory: string
  auth?: { user: string; pass: string }
}

export function readOpencodeConfig(): OpencodeClientConfig | null {
  const baseUrl = process.env.OPENCODE_BASE_URL?.trim()
  const directory = process.env.OPENCODE_DIRECTORY?.trim()
  if (!baseUrl || !directory) return null
  const user = process.env.OPENCODE_SERVER_USERNAME?.trim()
  const pass = process.env.OPENCODE_SERVER_PASSWORD?.trim()
  const auth = user && pass !== undefined ? { user, pass } : undefined
  return { baseUrl: baseUrl.replace(/\/$/, ''), directory, auth }
}

function headers(cfg: OpencodeClientConfig, extra?: Record<string, string>): HeadersInit {
  const h = new Headers(extra)
  h.set('Content-Type', 'application/json')
  h.set('x-opencode-directory', cfg.directory)
  if (cfg.auth) {
    const token = Buffer.from(`${cfg.auth.user}:${cfg.auth.pass}`, 'utf8').toString('base64')
    h.set('Authorization', `Basic ${token}`)
  }
  return h
}

export async function opencodeCreateSession(cfg: OpencodeClientConfig, title?: string): Promise<{ id: string }> {
  const body = title ? JSON.stringify({ title }) : '{}'
  const res = await fetch(`${cfg.baseUrl}/session`, {
    method: 'POST',
    headers: headers(cfg),
    body,
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`opencode session create ${res.status}: ${text.slice(0, 500)}`)
  }
  const j = JSON.parse(text) as { id: string }
  if (!j?.id) throw new Error('opencode session create: missing id')
  return j
}

export async function opencodeDeleteSession(cfg: OpencodeClientConfig, sessionId: string): Promise<void> {
  const res = await fetch(`${cfg.baseUrl}/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: headers(cfg, { Accept: 'application/json' }),
  })
  if (!res.ok && res.status !== 404) {
    const text = await res.text()
    throw new Error(`opencode session delete ${res.status}: ${text.slice(0, 300)}`)
  }
}

export async function opencodeSendMessage(
  cfg: OpencodeClientConfig,
  sessionId: string,
  userText: string,
): Promise<unknown> {
  const res = await fetch(`${cfg.baseUrl}/session/${encodeURIComponent(sessionId)}/message`, {
    method: 'POST',
    headers: headers(cfg),
    body: JSON.stringify({
      parts: [{ type: 'text', text: userText }],
    }),
  })
  const text = await res.text()
  if (!res.ok) {
    let msg = text.slice(0, 800)
    try {
      const err = JSON.parse(text) as { message?: string; name?: string }
      if (err?.message) msg = err.message
      else if (err?.name) msg = err.name
    } catch {
      /* keep raw */
    }
    throw new Error(`opencode message ${res.status}: ${msg}`)
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('opencode message: response is not JSON')
  }
}
