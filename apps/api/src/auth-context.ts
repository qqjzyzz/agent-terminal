/**
 * JWT authentication with real signature verification (RS256 / ES256).
 *
 * Modes:
 *   1. Production: verify via JWKS_URL or JWT_PUBLIC_KEY (PEM).
 *   2. Dev/staging: AUTH_DEV_JWT_SUB=true → decode `sub` without verification.
 *
 * Service-to-service: INTERNAL_SERVICE_TOKEN shared secret for Hono ↔ sandbox calls.
 */

import { createRemoteJWKSet, jwtVerify, importSPKI, type JWTPayload } from 'jose'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

let _jwks: ReturnType<typeof createRemoteJWKSet> | null = null
let _staticKey: KeyObject | CryptoKey | null = null
let _keyInitPromise: Promise<void> | null = null

async function ensureKeys(): Promise<void> {
  if (_jwks || _staticKey) return
  if (_keyInitPromise) return _keyInitPromise

  _keyInitPromise = (async () => {
    const jwksUrl = process.env.JWKS_URL?.trim()
    const pem = process.env.JWT_PUBLIC_KEY?.trim()

    if (jwksUrl) {
      _jwks = createRemoteJWKSet(new URL(jwksUrl))
      return
    }
    if (pem) {
      const alg = process.env.JWT_ALG?.trim() || 'RS256'
      _staticKey = await importSPKI(pem, alg)
      return
    }
  })()
  return _keyInitPromise
}

function decodeJwtSubUnsafe(token: string): string | null {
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

async function verifyJwt(token: string): Promise<JWTPayload | null> {
  await ensureKeys()

  const expectedIssuer = process.env.JWT_ISSUER?.trim() || undefined
  const expectedAudience = process.env.JWT_AUDIENCE?.trim() || undefined

  try {
    if (_jwks) {
      const { payload } = await jwtVerify(token, _jwks, {
        issuer: expectedIssuer,
        audience: expectedAudience,
      })
      return payload
    }
    if (_staticKey) {
      const { payload } = await jwtVerify(token, _staticKey, {
        issuer: expectedIssuer,
        audience: expectedAudience,
      })
      return payload
    }
  } catch {
    return null
  }
  return null
}

export function authTrustJwtSubFromEnv(): boolean {
  const enabled = process.env.AUTH_DEV_JWT_SUB === '1' || process.env.AUTH_DEV_JWT_SUB === 'true'
  if (!enabled) return false
  const env = process.env.NODE_ENV?.trim().toLowerCase()
  const allowInProd = process.env.ALLOW_UNSAFE_AUTH_IN_PROD === '1' || process.env.ALLOW_UNSAFE_AUTH_IN_PROD === 'true'
  if (env === 'production' && !allowInProd) return false
  return true
}

function hasVerificationKeys(): boolean {
  return !!(process.env.JWKS_URL?.trim() || process.env.JWT_PUBLIC_KEY?.trim())
}

export async function resolveUserIdFromRequest(
  authorization: string | undefined,
  opts: { trustJwtSub: boolean },
): Promise<string | null> {
  if (!authorization?.startsWith('Bearer ')) return null

  const token = authorization.slice('Bearer '.length).trim()
  if (!token) return null

  if (hasVerificationKeys()) {
    const payload = await verifyJwt(token)
    if (!payload) return null
    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : null
    return sub || null
  }

  if (opts.trustJwtSub) {
    return decodeJwtSubUnsafe(token)
  }

  return null
}

let _autoServiceToken: string | null = null

/**
 * Ensure INTERNAL_SERVICE_TOKEN is available, auto-generating if the env var
 * is not set. Call once at startup — logs a warning when auto-generating so
 * operators know to configure it explicitly in production.
 */
export function ensureServiceToken(): string {
  const fromEnv = process.env.INTERNAL_SERVICE_TOKEN?.trim()
  if (fromEnv) {
    _autoServiceToken = null
    return fromEnv
  }
  const env = process.env.NODE_ENV?.trim().toLowerCase()
  const strict = process.env.STRICT_SERVICE_TOKEN === '1' || process.env.STRICT_SERVICE_TOKEN === 'true'
  if (env === 'production' || strict) {
    throw new Error('INTERNAL_SERVICE_TOKEN is required in production/strict mode')
  }
  if (!_autoServiceToken) {
    _autoServiceToken = randomUUID()
    console.warn(
      '[auth] INTERNAL_SERVICE_TOKEN not set — auto-generated for this process. ' +
        'Set INTERNAL_SERVICE_TOKEN in production to ensure stable service-to-service auth.',
    )
  }
  return _autoServiceToken
}

/** Return the active service token (env or auto-generated). */
export function getServiceToken(): string {
  return ensureServiceToken()
}

/**
 * Validate an internal service-to-service token using constant-time
 * comparison to prevent timing side-channels.
 */
export function validateServiceToken(token: string | undefined): boolean {
  if (!token) return false
  const expected = ensureServiceToken()
  if (token.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(token, 'utf8'), Buffer.from(expected, 'utf8'))
}
