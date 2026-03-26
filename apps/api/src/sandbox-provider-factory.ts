/**
 * SandboxProvider factory (P0 §4).
 *
 * Selects the provider based on SANDBOX_PROVIDER env var:
 *   - "docker"  → DockerSandboxProvider (per-user container)
 *   - "default" → DefaultSandboxProvider (per-user directory)
 *
 * Additional providers (MicroVM, Kubernetes, cloud) can be registered
 * via registerProvider() for future extensibility.
 */

import type { SandboxProvider } from './sandbox-binding.js'
import { DefaultSandboxProvider } from './sandbox-binding.js'
import { DockerSandboxProvider } from './docker-sandbox-provider.js'

export type ProviderType = 'default' | 'docker' | (string & {})

type ProviderFactory = () => SandboxProvider

const registry = new Map<string, ProviderFactory>([
  ['default', () => new DefaultSandboxProvider()],
  ['docker', () => new DockerSandboxProvider()],
])

export function registerProvider(type: string, factory: ProviderFactory): void {
  registry.set(type, factory)
}

export function createSandboxProvider(type?: ProviderType): SandboxProvider {
  const resolved = type?.trim() || process.env.SANDBOX_PROVIDER?.trim() || 'default'
  const factory = registry.get(resolved)
  if (!factory) {
    throw new Error(
      `Unknown sandbox provider "${resolved}". Available: ${[...registry.keys()].join(', ')}`,
    )
  }
  return factory()
}

export function currentProviderType(): string {
  return process.env.SANDBOX_PROVIDER?.trim() || 'default'
}
