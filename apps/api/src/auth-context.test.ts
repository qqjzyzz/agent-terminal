import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  authTrustJwtSubFromEnv,
  resolveUserIdFromRequest,
  ensureServiceToken,
  getServiceToken,
  validateServiceToken,
} from './auth-context.js'

describe('auth-context', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('service token', () => {
    it('auto-generates token when INTERNAL_SERVICE_TOKEN is not set', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', '')
      const token = ensureServiceToken()
      expect(token).toBeTruthy()
      expect(typeof token).toBe('string')
      expect(token.length).toBeGreaterThan(10)
    })

    it('uses env token when INTERNAL_SERVICE_TOKEN is set', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'my-secret-token')
      const token = ensureServiceToken()
      expect(token).toBe('my-secret-token')
    })

    it('getServiceToken returns same value as ensureServiceToken', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'stable-token')
      expect(getServiceToken()).toBe('stable-token')
    })

    it('validateServiceToken accepts correct token', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'correct-token')
      expect(validateServiceToken('correct-token')).toBe(true)
    })

    it('validateServiceToken rejects wrong token', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'correct-token')
      expect(validateServiceToken('wrong-token')).toBe(false)
    })

    it('validateServiceToken rejects empty/undefined', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'correct-token')
      expect(validateServiceToken('')).toBe(false)
      expect(validateServiceToken(undefined)).toBe(false)
    })

    it('validateServiceToken rejects different-length tokens (timing safe)', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', 'short')
      expect(validateServiceToken('much-longer-token')).toBe(false)
    })

    it('throws when token is missing in production', () => {
      vi.stubEnv('INTERNAL_SERVICE_TOKEN', '')
      vi.stubEnv('NODE_ENV', 'production')
      expect(() => ensureServiceToken()).toThrow('INTERNAL_SERVICE_TOKEN is required')
    })
  })

  describe('authTrustJwtSubFromEnv', () => {
    it('returns true for AUTH_DEV_JWT_SUB=true', () => {
      vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
      expect(authTrustJwtSubFromEnv()).toBe(true)
    })

    it('returns true for AUTH_DEV_JWT_SUB=1', () => {
      vi.stubEnv('AUTH_DEV_JWT_SUB', '1')
      expect(authTrustJwtSubFromEnv()).toBe(true)
    })

    it('returns false for unset', () => {
      vi.stubEnv('AUTH_DEV_JWT_SUB', '')
      expect(authTrustJwtSubFromEnv()).toBe(false)
    })

    it('returns false for other values', () => {
      vi.stubEnv('AUTH_DEV_JWT_SUB', 'false')
      expect(authTrustJwtSubFromEnv()).toBe(false)
    })

    it('returns false in production without explicit override', () => {
      vi.stubEnv('AUTH_DEV_JWT_SUB', 'true')
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('ALLOW_UNSAFE_AUTH_IN_PROD', '')
      expect(authTrustJwtSubFromEnv()).toBe(false)
    })
  })

  describe('resolveUserIdFromRequest', () => {
    it('returns null when no authorization header', async () => {
      const result = await resolveUserIdFromRequest(undefined, { trustJwtSub: true })
      expect(result).toBeNull()
    })

    it('returns null for non-Bearer authorization', async () => {
      const result = await resolveUserIdFromRequest('Basic abc', { trustJwtSub: true })
      expect(result).toBeNull()
    })

    it('returns null for empty bearer token', async () => {
      const result = await resolveUserIdFromRequest('Bearer ', { trustJwtSub: true })
      expect(result).toBeNull()
    })

    it('decodes JWT sub when trustJwtSub=true (dev mode)', async () => {
      vi.stubEnv('JWKS_URL', '')
      vi.stubEnv('JWT_PUBLIC_KEY', '')
      const payload = Buffer.from(JSON.stringify({ sub: 'test-user' })).toString('base64url')
      const token = `e30.${payload}.x`
      const result = await resolveUserIdFromRequest(`Bearer ${token}`, { trustJwtSub: true })
      expect(result).toBe('test-user')
    })

    it('returns null when trustJwtSub=false and no verification keys', async () => {
      vi.stubEnv('JWKS_URL', '')
      vi.stubEnv('JWT_PUBLIC_KEY', '')
      const payload = Buffer.from(JSON.stringify({ sub: 'test-user' })).toString('base64url')
      const token = `e30.${payload}.x`
      const result = await resolveUserIdFromRequest(`Bearer ${token}`, { trustJwtSub: false })
      expect(result).toBeNull()
    })

    it('returns null for malformed JWT even in dev mode', async () => {
      vi.stubEnv('JWKS_URL', '')
      vi.stubEnv('JWT_PUBLIC_KEY', '')
      const result = await resolveUserIdFromRequest('Bearer not-a-jwt', { trustJwtSub: true })
      expect(result).toBeNull()
    })

    it('returns null when JWT sub is empty', async () => {
      vi.stubEnv('JWKS_URL', '')
      vi.stubEnv('JWT_PUBLIC_KEY', '')
      const payload = Buffer.from(JSON.stringify({ sub: '' })).toString('base64url')
      const token = `e30.${payload}.x`
      const result = await resolveUserIdFromRequest(`Bearer ${token}`, { trustJwtSub: true })
      expect(result).toBeNull()
    })
  })
})
