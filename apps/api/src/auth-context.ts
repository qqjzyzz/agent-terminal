/**
 * Resolve `user_id` for M1: mock bearer, optional unverified JWT `sub` (dev only), or `X-User-Id`.
 * Production must validate JWT at the gateway or replace this with verified claims.
 */

function decodeJwtSub(token: string): string | null {
  const parts = token.split('.')
  if (parts.length < 2) return null
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const pad = payload.length % 4 === 0 ? '' : '='.repeat(4 - (payload.length % 4))
    const json = Buffer.from(payload + pad, 'base64').toString('utf8')
    const o = JSON.parse(json) as { sub?: unknown }
    return typeof o.sub === 'string' && o.sub.trim() ? o.sub.trim() : null
  } catch {
    return null
  }
}

export function resolveUserIdFromRequest(
  authorization: string | undefined,
  xUserId: string | undefined,
  opts: { trustJwtSub: boolean },
): string {
  const headerUser = xUserId?.trim() || undefined

  if (authorization?.startsWith('Bearer mock-')) {
    const id = authorization.slice('Bearer mock-'.length).trim()
    return id || 'anonymous'
  }

  if (authorization?.startsWith('Bearer ') && opts.trustJwtSub) {
    const token = authorization.slice('Bearer '.length).trim()
    if (token && !token.startsWith('mock-')) {
      const sub = decodeJwtSub(token)
      if (sub) return sub
    }
  }

  if (headerUser) return headerUser

  return 'anonymous'
}

export function authTrustJwtSubFromEnv(): boolean {
  return process.env.AUTH_DEV_JWT_SUB === '1' || process.env.AUTH_DEV_JWT_SUB === 'true'
}
