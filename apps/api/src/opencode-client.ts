/**
 * Minimal HTTP client for OpenCode headless server (packages/opencode serve, default :4096).
 * Uses the same headers as the desktop app: x-opencode-directory for workspace binding.
 *
 * Resilience (P1): per docs/project/TODO.md — 30s timeout, exponential backoff 1/2/4s (≤3 retries),
 * circuit breaker 5 consecutive operation failures / 60s recovery, keyed by baseUrl + directory.
 */

export type OpencodeClientConfig = {
  baseUrl: string
  directory: string
  auth?: { user: string; pass: string }
  modelRoute: 'opencode' | 'llm-gateway'
  serviceToken?: string
  serviceUser?: string
}

/** Quantified defaults (docs/project/agent-terminal-development.md / TODO P1). */
export const OPENCODE_FETCH_TIMEOUT_MS = 30_000
export const OPENCODE_RETRY_BACKOFF_MS = [1_000, 2_000, 4_000] as const
export const OPENCODE_CIRCUIT_FAILURE_THRESHOLD = 5
export const OPENCODE_CIRCUIT_RECOVERY_MS = 60_000

export class OpencodeCircuitOpenError extends Error {
  override readonly name = 'OpencodeCircuitOpenError'
  constructor(
    readonly circuitKey: string,
    readonly reopenAt: number,
  ) {
    super(`OpenCode circuit open for ${circuitKey} until ${new Date(reopenAt).toISOString()}`)
  }
}

export function circuitKey(cfg: OpencodeClientConfig): string {
  return `${cfg.baseUrl}::${cfg.directory}`
}

type CircuitBucket = { failures: number; openUntil: number }

const circuitBuckets = new Map<string, CircuitBucket>()

/** Test hook: clear circuit state between Vitest cases. */
export function resetOpencodeResilienceState(): void {
  circuitBuckets.clear()
}

function circuitCheck(key: string): void {
  const b = circuitBuckets.get(key)
  if (!b) return
  const now = Date.now()
  if (b.openUntil > now) {
    throw new OpencodeCircuitOpenError(key, b.openUntil)
  }
  if (b.openUntil > 0 && b.openUntil <= now) {
    circuitBuckets.set(key, { failures: 0, openUntil: 0 })
  }
}

function circuitOnSuccess(key: string): void {
  circuitBuckets.delete(key)
}

function circuitOnFailure(key: string): void {
  let b = circuitBuckets.get(key) ?? { failures: 0, openUntil: 0 }
  const now = Date.now()
  if (b.openUntil > now) return
  b.failures += 1
  if (b.failures >= OPENCODE_CIRCUIT_FAILURE_THRESHOLD) {
    b = { failures: 0, openUntil: now + OPENCODE_CIRCUIT_RECOVERY_MS }
  }
  circuitBuckets.set(key, b)
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function isRetriableHttpStatus(status: number): boolean {
  return status >= 500
}

function mergeTimeoutSignal(timeoutMs: number, user?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(timeoutMs)
  return user ? AbortSignal.any([t, user]) : t
}

/**
 * Fetch with timeout, 5xx/network retries, and circuit breaker accounting on final failure.
 * 4xx responses do not retry and do not advance the failure counter.
 */
export async function opencodeResilientFetch(
  cfg: OpencodeClientConfig,
  pathname: string,
  init: RequestInit = {},
): Promise<Response> {
  const key = circuitKey(cfg)
  circuitCheck(key)

  if (init.signal?.aborted) {
    throw init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted')
  }

  const url = `${cfg.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`
  const maxAttempts = 1 + OPENCODE_RETRY_BACKOFF_MS.length

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (init.signal?.aborted) {
      throw init.signal.reason instanceof Error ? init.signal.reason : new Error('aborted')
    }

    const signal = mergeTimeoutSignal(OPENCODE_FETCH_TIMEOUT_MS, init.signal)

    try {
      const res = await fetch(url, { ...init, signal })

      if (isRetriableHttpStatus(res.status)) {
        if (attempt < maxAttempts - 1) {
          await res.arrayBuffer().catch(() => {})
          await sleep(OPENCODE_RETRY_BACKOFF_MS[attempt])
          continue
        }
        circuitOnFailure(key)
        return res
      }

      circuitOnSuccess(key)
      return res
    } catch (e) {
      const userAbort = Boolean(init.signal?.aborted)
      const retriable =
        !userAbort &&
        attempt < maxAttempts - 1 &&
        (e instanceof TypeError ||
          (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')))

      if (retriable) {
        await sleep(OPENCODE_RETRY_BACKOFF_MS[attempt])
        continue
      }

      circuitOnFailure(key)

      if (e instanceof Error && e.name === 'AbortError' && !userAbort) {
        throw new Error(`opencode timeout after ${OPENCODE_FETCH_TIMEOUT_MS}ms`)
      }
      if (e instanceof Error && e.name === 'TimeoutError' && !userAbort) {
        throw new Error(`opencode timeout after ${OPENCODE_FETCH_TIMEOUT_MS}ms`)
      }

      const msg = e instanceof Error ? e.message : String(e)
      throw new Error(`opencode unreachable at ${cfg.baseUrl}: ${msg}`)
    }
  }

  throw new Error('opencodeResilientFetch: exhausted retries')
}

export function readOpencodeConfig(): OpencodeClientConfig | null {
  const gatewayBaseUrl = process.env.LLM_GATEWAY_BASE_URL?.trim()
  const baseUrl = gatewayBaseUrl || process.env.OPENCODE_BASE_URL?.trim()
  const directory = process.env.OPENCODE_DIRECTORY?.trim()
  if (!baseUrl || !directory) return null
  const user =
    (gatewayBaseUrl ? process.env.LLM_GATEWAY_BASIC_USER?.trim() : undefined) ||
    process.env.OPENCODE_SERVER_USERNAME?.trim() ||
    process.env.OPENCODE_BASIC_USER?.trim()
  const pass =
    (gatewayBaseUrl ? process.env.LLM_GATEWAY_BASIC_PASS?.trim() : undefined) ||
    process.env.OPENCODE_SERVER_PASSWORD?.trim() ||
    process.env.OPENCODE_BASIC_PASS?.trim()
  const auth = user && pass !== undefined ? { user, pass } : undefined
  const serviceToken = process.env.INTERNAL_SERVICE_TOKEN?.trim() || undefined
  const serviceUser = process.env.OPENCODE_SERVICE_USER?.trim() || 'api'
  return {
    baseUrl: baseUrl.replace(/\/$/, ''),
    directory,
    auth,
    modelRoute: gatewayBaseUrl ? 'llm-gateway' : 'opencode',
    serviceToken,
    serviceUser,
  }
}

function baseHeaders(cfg: OpencodeClientConfig, extra?: Record<string, string>, json = true): HeadersInit {
  const h = new Headers(extra)
  if (json) h.set('Content-Type', 'application/json')
  h.set('x-opencode-directory', cfg.directory)
  if (cfg.serviceToken) {
    h.set('X-Service-Token', cfg.serviceToken)
    h.set('X-Service-User', cfg.serviceUser || 'api')
  }
  if (cfg.auth) {
    const token = Buffer.from(`${cfg.auth.user}:${cfg.auth.pass}`, 'utf8').toString('base64')
    h.set('Authorization', `Basic ${token}`)
  }
  return h
}

/** POST without JSON body (some OpenCode routes use empty body). */
export async function opencodePostEmpty(cfg: OpencodeClientConfig, pathname: string): Promise<void> {
  const res = await opencodeResilientFetch(cfg, pathname, {
    method: 'POST',
    headers: baseHeaders(cfg, undefined, false),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`opencode POST ${pathname} ${res.status}: ${text.slice(0, 400)}`)
}

/** Rescan `.claude/skills` after Agent Terminal installs/uninstalls skills (OpenCode caches skill list). */
export async function opencodeReloadSkills(cfg: OpencodeClientConfig): Promise<void> {
  await opencodePostEmpty(cfg, '/skill/reload')
}

export async function opencodeCreateSession(cfg: OpencodeClientConfig, title?: string): Promise<{ id: string; title?: string; time?: { created: number } }> {
  const body = title ? JSON.stringify({ title }) : '{}'
  const res = await opencodeResilientFetch(cfg, '/session', {
    method: 'POST',
    headers: baseHeaders(cfg),
    body,
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`opencode session create ${res.status}: ${text.slice(0, 500)}`)
  }
  const j = JSON.parse(text) as { id: string; title?: string; time?: { created: number } }
  if (!j?.id) throw new Error('opencode session create: missing id')
  return j
}

export async function opencodeDeleteSession(cfg: OpencodeClientConfig, sessionId: string): Promise<void> {
  const res = await opencodeResilientFetch(cfg, `/session/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: baseHeaders(cfg, { Accept: 'application/json' }, false),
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
  const res = await opencodeResilientFetch(cfg, pathname, {
    method,
    headers: baseHeaders(cfg, undefined, body !== undefined),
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
  // POST /message is non-idempotent — retrying would create duplicate messages.
  // Use a single attempt with only a timeout guard (no retry loop).
  const url = `${cfg.baseUrl}/session/${encodeURIComponent(sessionId)}/message`
  const signal = AbortSignal.timeout(OPENCODE_FETCH_TIMEOUT_MS)
  const key = circuitKey(cfg)
  circuitCheck(key)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: baseHeaders(cfg),
      body: JSON.stringify({ parts: [{ type: 'text', text: userText }] }),
      signal,
    })
    circuitOnSuccess(key)
  } catch (e) {
    circuitOnFailure(key)
    if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      throw new Error(`opencode timeout after ${OPENCODE_FETCH_TIMEOUT_MS}ms`)
    }
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(`opencode unreachable at ${cfg.baseUrl}: ${msg}`)
  }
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
    const res = await opencodeResilientFetch(cfg, '/global/health', {
      method: 'GET',
      headers: baseHeaders(cfg, { Accept: 'application/json' }, false),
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

export async function opencodeAbortSession(
  cfg: OpencodeClientConfig,
  sessionId: string,
): Promise<void> {
  await opencodePostEmpty(cfg, `/session/${encodeURIComponent(sessionId)}/abort`)
}

/**
 * Build a per-user OpencodeClientConfig by overlaying the user's sandbox binding
 * on top of the global config. Falls back to the global config if no binding exists.
 */
export function resolveUserOpencodeConfig(
  globalCfg: OpencodeClientConfig,
  binding: { opencode_base_url: string | null; opencode_directory: string | null } | null,
): OpencodeClientConfig {
  if (!binding) return globalCfg
  return {
    ...globalCfg,
    baseUrl: (binding.opencode_base_url || globalCfg.baseUrl).replace(/\/$/, ''),
    directory: binding.opencode_directory || globalCfg.directory,
  }
}

/** Summarize a session's context (for long conversations hitting token limits). */
export async function opencodeSummarize(
  cfg: OpencodeClientConfig,
  sessionId: string,
): Promise<{ ok: boolean }> {
  await opencodePostEmpty(cfg, `/session/${encodeURIComponent(sessionId)}/summarize`)
  return { ok: true }
}

/** Revert the last assistant turn in a session. */
export async function opencodeRevertMessage(
  cfg: OpencodeClientConfig,
  sessionId: string,
): Promise<unknown> {
  return opencodeJson(cfg, 'POST', `/session/${encodeURIComponent(sessionId)}/message/revert`)
}

/** Undo the most recent revert in a session. */
export async function opencodeUnrevertMessage(
  cfg: OpencodeClientConfig,
  sessionId: string,
): Promise<unknown> {
  return opencodeJson(cfg, 'POST', `/session/${encodeURIComponent(sessionId)}/message/unrevert`)
}

/** Reconnect a disconnected MCP server by name. */
export async function opencodeMcpConnect(
  cfg: OpencodeClientConfig,
  serverName: string,
): Promise<void> {
  await opencodePostEmpty(cfg, `/mcp/${encodeURIComponent(serverName)}/connect`)
}
