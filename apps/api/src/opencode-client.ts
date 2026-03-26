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
  // Keep backward compatibility with older env names in local setups.
  const user = process.env.OPENCODE_SERVER_USERNAME?.trim() || process.env.OPENCODE_BASIC_USER?.trim()
  const pass = process.env.OPENCODE_SERVER_PASSWORD?.trim() || process.env.OPENCODE_BASIC_PASS?.trim()
  const auth = user && pass !== undefined ? { user, pass } : undefined
  return { baseUrl: baseUrl.replace(/\/$/, ''), directory, auth }
}

function headers(cfg: OpencodeClientConfig, extra?: Record<string, string>, json = true): HeadersInit {
  const h = new Headers(extra)
  if (json) h.set('Content-Type', 'application/json')
  h.set('x-opencode-directory', cfg.directory)
  if (cfg.auth) {
    const token = Buffer.from(`${cfg.auth.user}:${cfg.auth.pass}`, 'utf8').toString('base64')
    h.set('Authorization', `Basic ${token}`)
  }
  return h
}

/** POST without JSON body (some OpenCode routes use empty body). */
export async function opencodePostEmpty(cfg: OpencodeClientConfig, pathname: string): Promise<void> {
  const res = await fetch(`${cfg.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`, {
    method: 'POST',
    headers: headers(cfg, undefined, false),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`opencode POST ${pathname} ${res.status}: ${text.slice(0, 400)}`)
}

export async function opencodeCreateSession(cfg: OpencodeClientConfig, title?: string): Promise<{ id: string; title?: string; time?: { created: number } }> {
  const body = title ? JSON.stringify({ title }) : '{}'
  let res: Response
  try {
    res = await fetch(`${cfg.baseUrl}/session`, {
      method: 'POST',
      headers: headers(cfg),
      body,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(`opencode unreachable at ${cfg.baseUrl}: ${msg}`)
  }
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`opencode session create ${res.status}: ${text.slice(0, 500)}`)
  }
  const j = JSON.parse(text) as { id: string; title?: string; time?: { created: number } }
  if (!j?.id) throw new Error('opencode session create: missing id')
  return j
}

export async function opencodeDeleteSession(cfg: OpencodeClientConfig, sessionId: string): Promise<void> {
  const res = await fetch(`${cfg.baseUrl}/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: headers(cfg, { Accept: 'application/json' }, false),
  })
  if (!res.ok && res.status !== 404) {
    const text = await res.text()
    throw new Error(`opencode session delete ${res.status}: ${text.slice(0, 300)}`)
  }
}

export async function opencodeJson<T>(
  cfg: OpencodeClientConfig,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${cfg.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`, {
    method,
    headers: headers(cfg, undefined, body !== undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`opencode ${method} ${pathname} ${res.status}: ${text.slice(0, 600)}`)
  }
  if (!text) return undefined as T
  return JSON.parse(text) as T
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

/** OpenCode `GET /permission` pending item (camelCase JSON). */
export type OpencodePermissionPending = {
  id: string
  sessionID: string
  permission: string
  patterns: string[]
  metadata: Record<string, unknown>
  always: string[]
  tool?: { messageID: string; callID: string }
}

export async function opencodeGlobalHealth(
  cfg: OpencodeClientConfig,
): Promise<{ healthy: true; version: string } | null> {
  try {
    const res = await fetch(`${cfg.baseUrl}/global/health`, {
      method: 'GET',
      headers: headers(cfg, { Accept: 'application/json' }, false),
    })
    if (!res.ok) return null
    return (await res.json()) as { healthy: true; version: string }
  } catch {
    return null
  }
}

export async function opencodeListPendingPermissions(cfg: OpencodeClientConfig): Promise<OpencodePermissionPending[]> {
  const rows = await opencodeJson<OpencodePermissionPending[]>(cfg, 'GET', '/permission')
  return Array.isArray(rows) ? rows : []
}

export async function opencodePermissionReply(
  cfg: OpencodeClientConfig,
  requestId: string,
  reply: 'once' | 'always' | 'reject',
): Promise<void> {
  await opencodeJson(cfg, 'POST', `/permission/${encodeURIComponent(requestId)}/reply`, { reply })
}
