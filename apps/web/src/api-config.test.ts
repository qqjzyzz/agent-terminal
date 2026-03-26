import { describe, it, expect } from 'vitest'
import { apiUrl, apiHeaders } from './api-config.js'

describe('apiUrl', () => {
  it('returns path as-is when no API_BASE configured', () => {
    expect(apiUrl('/api/v1/sessions')).toBe('/api/v1/sessions')
  })

  it('prepends slash for path without leading slash', () => {
    expect(apiUrl('api/v1/sessions')).toBe('/api/v1/sessions')
  })
})

describe('apiHeaders', () => {
  it('always includes X-Request-Id', () => {
    const h = apiHeaders()
    expect(h['X-Request-Id']).toBeTruthy()
    expect(h['X-Request-Id']).toMatch(/^[0-9a-f-]+$/)
  })

  it('includes Authorization header', () => {
    const h = apiHeaders()
    expect(h['Authorization']).toMatch(/^Bearer /)
  })
})
