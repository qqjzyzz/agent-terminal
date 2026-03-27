import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from './database.js'
import { SessionSseHub } from './hub.js'
import { SqliteSessionEventBus } from './session-event-bus.js'

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error('waitFor timeout')
}

describe('SqliteSessionEventBus', () => {
  it('relays events across instances sharing one DB file', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'api-sse-bus-'))
    const dbPath = path.join(tmpDir, 'bus.db')
    const dbA = openDatabase(dbPath)
    const dbB = openDatabase(dbPath)
    const busA = new SqliteSessionEventBus(dbA, { pollMs: 50, ttlMs: 10_000 })
    const busB = new SqliteSessionEventBus(dbB, { pollMs: 50, ttlMs: 10_000 })
    const hubA = new SessionSseHub(busA)
    const hubB = new SessionSseHub(busB)
    const received: string[] = []

    hubB.subscribe('s-cross', (p) => {
      if (typeof p.data.delta === 'string') received.push(p.data.delta)
    })

    hubA.publish('s-cross', { event: 'message.delta', data: { delta: 'hello-cross-instance' } })

    await waitFor(() => received.includes('hello-cross-instance'))

    hubA.close()
    hubB.close()
    dbA.close()
    dbB.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })
})
