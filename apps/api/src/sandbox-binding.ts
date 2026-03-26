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

const DEFAULT_READY_TIMEOUT_MS = 15_000
const READY_POLL_MS = 100

export class SandboxManager {
  private bindings = new Map<string, UserSandboxBinding>()
  private persistPath: string | null

  private provider: SandboxProvider
  /** Tracked in-flight provisioning promises for deduplication & waitForReady. */
  private inflightCreate = new Map<string, Promise<void>>()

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
   * Returns the binding (may be in 'creating' state initially).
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
      if (existing.status === 'creating' || existing.status === 'queued') {
        return existing
      }
      if (existing.status === 'error' || existing.status === 'recycled') {
        return this.createSandbox(userId)
      }
    }

    return this.createSandbox(userId)
  }

  /**
   * Wait until the user's sandbox reaches 'active' (or 'error') state.
   * Useful for request handlers that need the sandbox ready before proceeding.
   */
  async waitForReady(userId: string, timeoutMs = DEFAULT_READY_TIMEOUT_MS): Promise<UserSandboxBinding> {
    const binding = await this.sandboxForUser(userId)
    if (binding.status === 'active' || binding.status === 'error') return binding

    const inflight = this.inflightCreate.get(userId)
    if (inflight) {
      await Promise.race([
        inflight,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('sandbox provisioning timeout')), timeoutMs),
        ),
      ])
      const result = this.bindings.get(userId)
      if (result) return result
    }

    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const b = this.bindings.get(userId)
      if (b && (b.status === 'active' || b.status === 'error')) return b
      await new Promise((r) => setTimeout(r, READY_POLL_MS))
    }
    throw new Error('sandbox provisioning timeout')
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

    const provision = (async () => {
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
      this.inflightCreate.delete(userId)
      void this.persist()
    })()
    this.inflightCreate.set(userId, provision)

    return binding
  }

  private async wakeUpSandbox(binding: UserSandboxBinding): Promise<UserSandboxBinding> {
    binding.status = 'creating'
    void this.persist()

    const provision = (async () => {
      try {
        await this.provider.wake(binding.sandbox_id)
        binding.status = 'active'
        binding.last_active_at = new Date().toISOString()
      } catch (e) {
        binding.status = 'error'
        binding.error_message = e instanceof Error ? e.message : String(e)
      }
      this.inflightCreate.delete(binding.user_id)
      void this.persist()
    })()
    this.inflightCreate.set(binding.user_id, provision)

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

  /** List all active bindings (admin use). */
  listBindings(): UserSandboxBinding[] {
    return [...this.bindings.values()]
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
 * Default provider: per-user directory isolation under the shared OpenCode
 * workspace. Each user gets `${OPENCODE_DIRECTORY}/sandboxes/${userId}`.
 *
 * - create:    mkdir per-user directory
 * - wake:      rename .hibernated → live
 * - hibernate: rename live → .hibernated
 * - recycle:   rm -rf the user directory
 */
export class DefaultSandboxProvider implements SandboxProvider {
  private baseUrl(): string {
    return process.env.OPENCODE_BASE_URL?.trim() || 'http://127.0.0.1:4096'
  }
  private baseDir(): string {
    return process.env.OPENCODE_DIRECTORY?.trim() || '/tmp/sandbox'
  }
  private userDir(userId: string): string {
    const safe = userId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return path.join(this.baseDir(), 'sandboxes', safe)
  }
  private hibernatedDir(userId: string): string {
    return this.userDir(userId) + '.hibernated'
  }

  async create(_sandboxId: string, userId: string) {
    const dir = this.userDir(userId)
    await fs.mkdir(dir, { recursive: true })
    return { opencode_base_url: this.baseUrl(), opencode_directory: dir }
  }

  async wake(sandboxId: string) {
    const userId = sandboxId.replace(/^sandbox-/, '').replace(/-[a-z0-9]+$/, '')
    const hDir = this.hibernatedDir(userId)
    const liveDir = this.userDir(userId)
    const exists = await fs.stat(hDir).catch(() => null)
    if (exists) {
      await fs.rename(hDir, liveDir)
    } else {
      await fs.mkdir(liveDir, { recursive: true })
    }
  }

  async hibernate(sandboxId: string) {
    const userId = sandboxId.replace(/^sandbox-/, '').replace(/-[a-z0-9]+$/, '')
    const liveDir = this.userDir(userId)
    const hDir = this.hibernatedDir(userId)
    const exists = await fs.stat(liveDir).catch(() => null)
    if (exists) {
      await fs.rm(hDir, { recursive: true, force: true })
      await fs.rename(liveDir, hDir)
    }
  }

  async recycle(sandboxId: string) {
    const userId = sandboxId.replace(/^sandbox-/, '').replace(/-[a-z0-9]+$/, '')
    await fs.rm(this.userDir(userId), { recursive: true, force: true })
    await fs.rm(this.hibernatedDir(userId), { recursive: true, force: true })
  }
}
