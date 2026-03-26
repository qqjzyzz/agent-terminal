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
  return process.env.AUTH_DEV_JWT_SUB === '1' || process.env.AUTH_DEV_JWT_SUB === 'true'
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

/**
 * Validate an internal service-to-service token.
 * Hono ↔ sandbox calls use a shared secret (INTERNAL_SERVICE_TOKEN).
 */
export function validateServiceToken(token: string | undefined): boolean {
  const expected = process.env.INTERNAL_SERVICE_TOKEN?.trim()
  if (!expected) return false
  return token === expected
}
