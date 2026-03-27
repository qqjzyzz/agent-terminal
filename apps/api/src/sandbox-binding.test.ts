import { afterEach, describe, expect, it, vi } from 'vitest'
import { SandboxManager, type SandboxProvider } from './sandbox-binding.js'

function makeMockProvider(): SandboxProvider & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    async create(sandboxId: string, userId: string) {
      calls.push(`create:${sandboxId}:${userId}`)
      return {
        opencode_base_url: 'http://127.0.0.1:4096',
        opencode_directory: `/tmp/sandbox/${userId}`,
      }
    },
    async wake(sandboxId: string, userId: string) {
      calls.push(`wake:${sandboxId}:${userId}`)
    },
    async hibernate(sandboxId: string, userId: string) {
      calls.push(`hibernate:${sandboxId}:${userId}`)
    },
    async recycle(sandboxId: string, userId: string) {
      calls.push(`recycle:${sandboxId}:${userId}`)
    },
  }
}

describe('SandboxManager', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates sandbox for new user', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    const binding = await mgr.sandboxForUser('alice')
    expect(binding.user_id).toBe('alice')
    expect(binding.sandbox_id).toMatch(/^sandbox-alice-/)
    // The mock provider resolves instantly, so status may already be 'active'.
    expect(['creating', 'active']).toContain(binding.status)

    const ready = await mgr.waitForReady('alice')
    expect(ready.status).toBe('active')
    expect(ready.opencode_directory).toBe('/tmp/sandbox/alice')
    expect(provider.calls).toHaveLength(1)
    expect(provider.calls[0]).toMatch(/^create:/)
  })

  it('returns existing active sandbox without re-creating', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('bob')
    await mgr.waitForReady('bob')
    const again = await mgr.sandboxForUser('bob')
    expect(again.status).toBe('active')
    expect(provider.calls).toHaveLength(1)
  })

  it('hibernates an active sandbox', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('carol')
    await mgr.waitForReady('carol')

    const ok = await mgr.hibernate('carol')
    expect(ok).toBe(true)
    const status = mgr.getStatus('carol')
    expect(status.status).toBe('hibernated')
    expect(provider.calls.some((c) => c.startsWith('hibernate:'))).toBe(true)
  })

  it('hibernate returns false for non-active sandbox', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    const ok = await mgr.hibernate('nobody')
    expect(ok).toBe(false)
  })

  it('recycles a sandbox', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('dave')
    await mgr.waitForReady('dave')

    const ok = await mgr.recycle('dave')
    expect(ok).toBe(true)
    const status = mgr.getStatus('dave')
    expect(status.status).toBe('recycled')
    expect(provider.calls.some((c) => c.startsWith('recycle:'))).toBe(true)
  })

  it('recycle returns false for unknown user', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    const ok = await mgr.recycle('ghost')
    expect(ok).toBe(false)
  })

  it('wakes a hibernated sandbox', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('eve')
    await mgr.waitForReady('eve')
    await mgr.hibernate('eve')

    const binding = await mgr.sandboxForUser('eve')
    expect(['creating', 'active']).toContain(binding.status)

    const ready = await mgr.waitForReady('eve')
    expect(ready.status).toBe('active')
    expect(provider.calls.some((c) => c.startsWith('wake:'))).toBe(true)
  })

  it('re-creates sandbox after recycle', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('frank')
    await mgr.waitForReady('frank')
    await mgr.recycle('frank')

    const binding = await mgr.sandboxForUser('frank')
    expect(['creating', 'active']).toContain(binding.status)
    await mgr.waitForReady('frank')
    const createCalls = provider.calls.filter((c) => c.startsWith('create:'))
    expect(createCalls.length).toBe(2)
  })

  it('getStatus returns "none" for unknown user', () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })
    const status = mgr.getStatus('unknown')
    expect(status).toEqual({ sandbox_id: null, status: 'none' })
  })

  it('deduplicates concurrent creates for same user', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    const [a, b] = await Promise.all([
      mgr.sandboxForUser('dup'),
      mgr.sandboxForUser('dup'),
    ])
    expect(a.sandbox_id).toBe(b.sandbox_id)
    await mgr.waitForReady('dup')
    const createCalls = provider.calls.filter((c) => c.startsWith('create:'))
    expect(createCalls.length).toBe(1)
  })

  it('handles provider error gracefully', async () => {
    const provider = makeMockProvider()
    provider.create = async () => { throw new Error('infra down') }
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('fail')
    const ready = await mgr.waitForReady('fail')
    expect(ready.status).toBe('error')
    expect(ready.error_message).toBe('infra down')
  })

  it('waitForReady times out when sandbox is stuck', async () => {
    const provider: SandboxProvider = {
      create: () => new Promise(() => {}),
      wake: async (_sid, _uid) => {},
      hibernate: async (_sid, _uid) => {},
      recycle: async (_sid, _uid) => {},
    }
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('stuck')
    await expect(mgr.waitForReady('stuck', 200)).rejects.toThrow('timeout')
  })

  it('listBindings returns all tracked bindings', async () => {
    const provider = makeMockProvider()
    const mgr = new SandboxManager({ provider })

    await mgr.sandboxForUser('x')
    await mgr.sandboxForUser('y')
    await mgr.waitForReady('x')
    await mgr.waitForReady('y')

    const list = mgr.listBindings()
    expect(list.length).toBe(2)
    expect(list.map((b) => b.user_id).sort()).toEqual(['x', 'y'])
  })
})
