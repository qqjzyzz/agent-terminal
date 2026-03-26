/**
 * UserSandboxBinding — persistent model mapping users to sandbox instances.
 *
 * Lifecycle states:
 *   creating  → active  → hibernating → hibernated → active (wake)
 *                       → recycling   → recycled
 *
 * Storage: JSON file for single-instance; swap to DB when needed (§7.1).
 */

import fs from 'node:fs/promises'
import path from 'node:path'

export type SandboxStatus =
  | 'creating'
  | 'queued'
  | 'active'
  | 'hibernating'
  | 'hibernated'
  | 'recycling'
  | 'recycled'
  | 'error'

export interface UserSandboxBinding {
  sandbox_id: string
  user_id: string
  status: SandboxStatus
  opencode_base_url: string | null
  opencode_directory: string | null
  created_at: string
  last_active_at: string
  error_message?: string
}

type PersistFile = {
  version: number
  bindings: UserSandboxBinding[]
}

const VERSION = 1

export class SandboxManager {
  private bindings = new Map<string, UserSandboxBinding>()
  private persistPath: string | null

  /** Provider for creating real sandbox instances. */
  private provider: SandboxProvider

  constructor(opts: { persistPath?: string; provider?: SandboxProvider }) {
    this.persistPath = opts.persistPath ?? null
    this.provider = opts.provider ?? new DefaultSandboxProvider()
  }

  async hydrate(): Promise<void> {
    if (!this.persistPath) return
    const raw = await fs.readFile(this.persistPath, 'utf8').catch(() => '')
    if (!raw.trim()) return
    try {
      const j = JSON.parse(raw) as PersistFile
      if (j.version !== VERSION || !Array.isArray(j.bindings)) return
      for (const b of j.bindings) {
        if (b && typeof b.user_id === 'string' && b.status !== 'recycled') {
          this.bindings.set(b.user_id, b)
        }
      }
    } catch {
      // corrupt file; start fresh
    }
  }

  private async persist(): Promise<void> {
    if (!this.persistPath) return
    const dir = path.dirname(this.persistPath)
    await fs.mkdir(dir, { recursive: true })
    const payload: PersistFile = {
      version: VERSION,
      bindings: [...this.bindings.values()],
    }
    await fs.writeFile(this.persistPath, JSON.stringify(payload, null, 2), 'utf8')
  }

  /** Get current binding for a user, or null if none. */
  getBinding(userId: string): UserSandboxBinding | null {
    return this.bindings.get(userId) ?? null
  }

  /**
   * Resolve sandbox_id for user. Creates or wakes a sandbox as needed.
   *
   * Returns the binding (may be in 'creating' or 'queued' state initially).
   */
  async sandboxForUser(userId: string): Promise<UserSandboxBinding> {
    const existing = this.bindings.get(userId)

    if (existing) {
      if (existing.status === 'active') {
        existing.last_active_at = new Date().toISOString()
        void this.persist()
        return existing
      }
      if (existing.status === 'hibernated') {
        return this.wakeUpSandbox(existing)
      }
      // creating / queued / hibernating — return current state
      if (existing.status === 'creating' || existing.status === 'queued') {
        return existing
      }
      if (existing.status === 'error' || existing.status === 'recycled') {
        // Re-create after failure or recycling
        return this.createSandbox(userId)
      }
    }

    return this.createSandbox(userId)
  }

  private async createSandbox(userId: string): Promise<UserSandboxBinding> {
    const now = new Date().toISOString()
    const binding: UserSandboxBinding = {
      sandbox_id: `sandbox-${userId}-${Date.now().toString(36)}`,
      user_id: userId,
      status: 'creating',
      opencode_base_url: null,
      opencode_directory: null,
      created_at: now,
      last_active_at: now,
    }
    this.bindings.set(userId, binding)
    void this.persist()

    // Async provisioning — provider creates the actual sandbox
    void (async () => {
      try {
        const result = await this.provider.create(binding.sandbox_id, userId)
        binding.status = 'active'
        binding.opencode_base_url = result.opencode_base_url
        binding.opencode_directory = result.opencode_directory
        binding.last_active_at = new Date().toISOString()
      } catch (e) {
        binding.status = 'error'
        binding.error_message = e instanceof Error ? e.message : String(e)
      }
      void this.persist()
    })()

    return binding
  }

  private async wakeUpSandbox(binding: UserSandboxBinding): Promise<UserSandboxBinding> {
    binding.status = 'creating'
    void this.persist()

    void (async () => {
      try {
        await this.provider.wake(binding.sandbox_id)
        binding.status = 'active'
        binding.last_active_at = new Date().toISOString()
      } catch (e) {
        binding.status = 'error'
        binding.error_message = e instanceof Error ? e.message : String(e)
      }
      void this.persist()
    })()

    return binding
  }

  /** Hibernate a user's sandbox (e.g. on idle timeout). */
  async hibernate(userId: string): Promise<boolean> {
    const binding = this.bindings.get(userId)
    if (!binding || binding.status !== 'active') return false

    binding.status = 'hibernating'
    void this.persist()

    try {
      await this.provider.hibernate(binding.sandbox_id)
      binding.status = 'hibernated'
    } catch (e) {
      binding.status = 'error'
      binding.error_message = e instanceof Error ? e.message : String(e)
    }
    void this.persist()
    return true
  }

  /** Recycle and release a sandbox. */
  async recycle(userId: string): Promise<boolean> {
    const binding = this.bindings.get(userId)
    if (!binding) return false

    binding.status = 'recycling'
    void this.persist()

    try {
      await this.provider.recycle(binding.sandbox_id)
      binding.status = 'recycled'
    } catch (e) {
      binding.status = 'error'
      binding.error_message = e instanceof Error ? e.message : String(e)
    }
    void this.persist()
    return true
  }

  /** Get status summary for API response. */
  getStatus(userId: string): { sandbox_id: string | null; status: SandboxStatus | 'none' } {
    const b = this.bindings.get(userId)
    if (!b) return { sandbox_id: null, status: 'none' }
    return { sandbox_id: b.sandbox_id, status: b.status }
  }
}

/** Interface for sandbox infrastructure providers. */
export interface SandboxProvider {
  create(sandboxId: string, userId: string): Promise<{ opencode_base_url: string; opencode_directory: string }>
  wake(sandboxId: string): Promise<void>
  hibernate(sandboxId: string): Promise<void>
  recycle(sandboxId: string): Promise<void>
}

/**
 * Default provider for single-instance / dev: uses the shared OpenCode
 * from env vars rather than provisioning per-user containers.
 */
class DefaultSandboxProvider implements SandboxProvider {
  async create(_sandboxId: string, _userId: string) {
    const baseUrl = process.env.OPENCODE_BASE_URL?.trim() || 'http://127.0.0.1:4096'
    const directory = process.env.OPENCODE_DIRECTORY?.trim() || '/tmp/sandbox'
    return { opencode_base_url: baseUrl, opencode_directory: directory }
  }
  async wake(_sandboxId: string) { /* no-op for default */ }
  async hibernate(_sandboxId: string) { /* no-op for default */ }
  async recycle(_sandboxId: string) { /* no-op for default */ }
}
