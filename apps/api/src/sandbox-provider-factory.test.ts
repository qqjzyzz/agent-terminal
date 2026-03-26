import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSandboxProvider, registerProvider, currentProviderType } from './sandbox-provider-factory.js'
import { DefaultSandboxProvider } from './sandbox-binding.js'
import { DockerSandboxProvider } from './docker-sandbox-provider.js'

describe('sandbox-provider-factory', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('defaults to DefaultSandboxProvider', () => {
    const provider = createSandboxProvider()
    expect(provider).toBeInstanceOf(DefaultSandboxProvider)
  })

  it('creates DefaultSandboxProvider when type is "default"', () => {
    const provider = createSandboxProvider('default')
    expect(provider).toBeInstanceOf(DefaultSandboxProvider)
  })

  it('creates DockerSandboxProvider when type is "docker"', () => {
    const provider = createSandboxProvider('docker')
    expect(provider).toBeInstanceOf(DockerSandboxProvider)
  })

  it('reads SANDBOX_PROVIDER from env', () => {
    vi.stubEnv('SANDBOX_PROVIDER', 'docker')
    const provider = createSandboxProvider()
    expect(provider).toBeInstanceOf(DockerSandboxProvider)
  })

  it('throws on unknown provider type', () => {
    expect(() => createSandboxProvider('unknown' as any)).toThrow('Unknown sandbox provider')
  })

  it('registerProvider allows custom providers', () => {
    const custom = {
      create: async () => ({ opencode_base_url: '', opencode_directory: '' }),
      wake: async () => {},
      hibernate: async () => {},
      recycle: async () => {},
    }
    registerProvider('custom', () => custom)
    const provider = createSandboxProvider('custom')
    expect(provider).toBe(custom)
  })

  it('currentProviderType reads env', () => {
    vi.stubEnv('SANDBOX_PROVIDER', 'docker')
    expect(currentProviderType()).toBe('docker')
  })

  it('currentProviderType defaults to "default"', () => {
    expect(currentProviderType()).toBe('default')
  })
})
