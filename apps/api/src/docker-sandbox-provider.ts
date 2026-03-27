/**
 * Docker-based SandboxProvider (P0 §4).
 *
 * Provisions per-user Docker containers running OpenCode, exposing a unique
 * port for each sandbox. Containers share a base image configurable via
 * SANDBOX_DOCKER_IMAGE (default: opencode-sandbox:latest).
 *
 * Lifecycle:
 *   create    → docker run (detached)
 *   wake      → docker start
 *   hibernate → docker stop
 *   recycle   → docker rm -f
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { SandboxProvider } from './sandbox-binding.js'

const exec = promisify(execFile)

const DOCKER_IMAGE = () => process.env.SANDBOX_DOCKER_IMAGE?.trim() || 'opencode-sandbox:latest'
const OPENCODE_PORT_INSIDE = 4096
const PORT_RANGE_START = () => Number(process.env.SANDBOX_PORT_RANGE_START) || 14096
const CONTAINER_PREFIX = 'sandbox-'

function containerName(sandboxId: string): string {
  return `${CONTAINER_PREFIX}${sandboxId.replace(/[^a-zA-Z0-9_.-]/g, '-')}`
}

async function dockerExec(...args: string[]): Promise<string> {
  const { stdout } = await exec('docker', args, { timeout: 30_000 })
  return stdout.trim()
}

async function isContainerRunning(name: string): Promise<boolean> {
  try {
    const state = await dockerExec('inspect', '-f', '{{.State.Running}}', name)
    return state === 'true'
  } catch {
    return false
  }
}

async function containerExists(name: string): Promise<boolean> {
  try {
    await dockerExec('inspect', name)
    return true
  } catch {
    return false
  }
}

let nextPort = 0

function allocatePort(): number {
  if (nextPort === 0) nextPort = PORT_RANGE_START()
  return nextPort++
}

export class DockerSandboxProvider implements SandboxProvider {
  private portMap = new Map<string, number>()

  async create(sandboxId: string, userId: string): Promise<{ opencode_base_url: string; opencode_directory: string }> {
    const name = containerName(sandboxId)
    const hostPort = allocatePort()
    this.portMap.set(sandboxId, hostPort)

    const workdir = `/workspace/${userId.replace(/[^a-zA-Z0-9_-]/g, '_')}`

    const exists = await containerExists(name)
    if (exists) {
      await dockerExec('rm', '-f', name)
    }

    await dockerExec(
      'run', '-d',
      '--name', name,
      '-p', `${hostPort}:${OPENCODE_PORT_INSIDE}`,
      '-e', `OPENCODE_DIRECTORY=${workdir}`,
      '-e', `USER_ID=${userId}`,
      '--label', `sandbox_id=${sandboxId}`,
      '--label', `user_id=${userId}`,
      '--restart', 'unless-stopped',
      DOCKER_IMAGE(),
    )

    await this.waitForHealthy(`http://127.0.0.1:${hostPort}`, 10_000)

    return {
      opencode_base_url: `http://127.0.0.1:${hostPort}`,
      opencode_directory: workdir,
    }
  }

  async wake(sandboxId: string, _userId: string): Promise<void> {
    const name = containerName(sandboxId)
    const running = await isContainerRunning(name)
    if (running) return

    const exists = await containerExists(name)
    if (!exists) throw new Error(`container ${name} not found; cannot wake`)

    await dockerExec('start', name)

    const port = this.portMap.get(sandboxId)
    if (port) {
      await this.waitForHealthy(`http://127.0.0.1:${port}`, 10_000)
    }
  }

  async hibernate(sandboxId: string, _userId: string): Promise<void> {
    const name = containerName(sandboxId)
    const running = await isContainerRunning(name)
    if (!running) return
    await dockerExec('stop', '-t', '10', name)
  }

  async recycle(sandboxId: string, _userId: string): Promise<void> {
    const name = containerName(sandboxId)
    try {
      await dockerExec('rm', '-f', name)
    } catch {
      // container may already be removed
    }
    this.portMap.delete(sandboxId)
  }

  private async waitForHealthy(baseUrl: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${baseUrl}/global/health`, {
          signal: AbortSignal.timeout(2_000),
        })
        if (res.ok) return
      } catch {
        // not ready yet
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    console.warn(`[docker-sandbox] container at ${baseUrl} not healthy within ${timeoutMs}ms; proceeding anyway`)
  }
}
