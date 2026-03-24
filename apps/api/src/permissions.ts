type Resolver = (allow: boolean) => void

const pending = new Map<string, Resolver>()

export function permissionTimeoutMs(): number {
  const n = Number(process.env.PERMISSION_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 30_000
}

/** Bridges SSE `permission.request` ↔ POST `/permissions/resolve` (mock agent waits here). */
export function waitForPermissionDecision(requestId: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const t = setTimeout(() => {
      if (settled) return
      settled = true
      pending.delete(requestId)
      resolve(false)
    }, timeoutMs)
    pending.set(requestId, (allow) => {
      if (settled) return
      settled = true
      clearTimeout(t)
      pending.delete(requestId)
      resolve(allow)
    })
  })
}

export function resolvePermissionDecision(requestId: string, allow: boolean): boolean {
  const fn = pending.get(requestId)
  if (!fn) return false
  pending.delete(requestId)
  fn(allow)
  return true
}
