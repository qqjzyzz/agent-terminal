const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')
const AUTH_MODE = (import.meta.env.VITE_AUTH_MODE?.trim() || 'bearer_env') as 'bearer_env'
const RAW_ACCESS_TOKEN = import.meta.env.VITE_DEV_ACCESS_TOKEN?.trim() || ''
const DEV_USER = import.meta.env.VITE_DEV_USER?.trim() || 'dev-user'

function makeUnsignedDevJwt(sub: string): string {
  const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' }))
  const payload = btoa(JSON.stringify({ sub }))
  const b64url = (s: string) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  return `${b64url(header)}.${b64url(payload)}.x`
}

export const EFFECTIVE_ACCESS_TOKEN = RAW_ACCESS_TOKEN || makeUnsignedDevJwt(DEV_USER)
export const SSE_ACCESS_TOKEN = EFFECTIVE_ACCESS_TOKEN.startsWith('Bearer ')
  ? EFFECTIVE_ACCESS_TOKEN.slice('Bearer '.length).trim()
  : EFFECTIVE_ACCESS_TOKEN

export function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`
  return API_BASE ? `${API_BASE}${p}` : p
}

export function apiHeaders(): Record<string, string> {
  const h: Record<string, string> = {
    'X-Request-Id': crypto.randomUUID(),
  }
  if (AUTH_MODE === 'bearer_env') {
    const tok = EFFECTIVE_ACCESS_TOKEN
    if (tok) h['Authorization'] = tok.startsWith('Bearer ') ? tok : `Bearer ${tok}`
  }
  return h
}
