import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openDatabase, type DB } from './database.js'
import { SqliteMcpRegistry } from './sqlite-mcp-registry.js'

function tmpDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'))
  return path.join(dir, 'test.db')
}

describe('SqliteMcpRegistry', () => {
  let db: DB
  let dbPath: string

  afterEach(() => {
    try { db?.close() } catch {}
    try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }) } catch {}
  })

  function makeRegistry() {
    dbPath = tmpDbPath()
    db = openDatabase(dbPath)
    return new SqliteMcpRegistry(db)
  }

  it('adds and lists servers per user', () => {
    const reg = makeRegistry()
    const row = reg.add('u1', 'my-mcp', 'http://mcp.local')
    expect(row.name).toBe('my-mcp')
    expect(row.url).toBe('http://mcp.local')
    expect(row.user_id).toBe('u1')

    const list = reg.list('u1')
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(row.id)
  })

  it('isolates users', () => {
    const reg = makeRegistry()
    reg.add('u1', 'a', 'http://a')
    reg.add('u2', 'b', 'http://b')

    expect(reg.list('u1')).toHaveLength(1)
    expect(reg.list('u2')).toHaveLength(1)
    expect(reg.list('u1')[0].name).toBe('a')
    expect(reg.list('u2')[0].name).toBe('b')
  })

  it('removes server by id', () => {
    const reg = makeRegistry()
    const row = reg.add('u1', 'srv', 'http://srv')
    const ok = reg.remove('u1', row.id)
    expect(ok).toBe(true)
    expect(reg.list('u1')).toHaveLength(0)
  })

  it('removes server by name', () => {
    const reg = makeRegistry()
    reg.add('u1', 'named-srv', 'http://srv')
    const ok = reg.remove('u1', 'named-srv')
    expect(ok).toBe(true)
    expect(reg.list('u1')).toHaveLength(0)
  })

  it('remove returns false for unknown server', () => {
    const reg = makeRegistry()
    expect(reg.remove('u1', 'nope')).toBe(false)
  })

  it('upsertShadow creates new entry', () => {
    const reg = makeRegistry()
    const row = reg.upsertShadow('u1', 'oc-mcp', 'http://oc-mcp')
    expect(row.id).toBe('oc-mcp')
    expect(row.name).toBe('oc-mcp')
    expect(reg.list('u1')).toHaveLength(1)
  })

  it('upsertShadow updates existing entry by name', () => {
    const reg = makeRegistry()
    reg.upsertShadow('u1', 'srv', 'http://old')
    const updated = reg.upsertShadow('u1', 'srv', 'http://new')
    expect(updated.url).toBe('http://new')
    expect(reg.list('u1')).toHaveLength(1)
  })

  it('adds stdio server config', () => {
    const reg = makeRegistry()
    const row = reg.add('u1', 'amap-maps', {
      command: 'npx',
      args: ['-y', '@amap/amap-maps-mcp-server'],
      env: { AMAP_MAPS_API_KEY: 'test-key' },
    })
    expect(row.transport).toBe('stdio')
    expect(row.command).toBe('npx')
    expect(row.args).toEqual(['-y', '@amap/amap-maps-mcp-server'])
    expect(row.env).toEqual({ AMAP_MAPS_API_KEY: 'test-key' })
  })

  it('empty user returns empty list', () => {
    const reg = makeRegistry()
    expect(reg.list('nobody')).toEqual([])
  })

  it('listAll returns all servers across users', () => {
    const reg = makeRegistry()
    reg.add('u1', 'a', 'http://a')
    reg.add('u2', 'b', 'http://b')
    const all = reg.listAll()
    expect(all).toHaveLength(2)
  })

  it('checkConsistency finds mismatches', () => {
    const reg = makeRegistry()
    reg.add('u1', 'local-only', 'http://local')
    reg.add('u1', 'both', 'http://both-local')

    const result = reg.checkConsistency('u1', [
      { name: 'both', url: 'http://both-sandbox' },
      { name: 'sandbox-only', url: 'http://sandbox' },
    ])

    expect(result.missing_local).toContain('sandbox-only')
    expect(result.missing_sandbox).toContain('local-only')
    expect(result.url_mismatch).toContain('both')
  })

  it('checkConsistency returns empty for consistent state', () => {
    const reg = makeRegistry()
    reg.add('u1', 'srv', 'http://srv')

    const result = reg.checkConsistency('u1', [
      { name: 'srv', url: 'http://srv' },
    ])

    expect(result.missing_local).toHaveLength(0)
    expect(result.missing_sandbox).toHaveLength(0)
    expect(result.url_mismatch).toHaveLength(0)
  })

  it('checkConsistency ignores local stdio entries', () => {
    const reg = makeRegistry()
    reg.add('u1', 'amap-maps', {
      command: 'npx',
      args: ['-y', '@amap/amap-maps-mcp-server'],
      env: { AMAP_MAPS_API_KEY: 'test-key' },
    })
    const result = reg.checkConsistency('u1', [])
    expect(result.missing_sandbox).toHaveLength(0)
  })

  it('writes audit log on add/remove', () => {
    const reg = makeRegistry()
    reg.add('u1', 'audited', 'http://x')
    reg.remove('u1', 'audited')

    const rows = db.prepare(
      "SELECT * FROM audit_log WHERE resource_type = 'mcp_server'",
    ).all() as any[]
    expect(rows).toHaveLength(2)
    expect(rows[0].action).toBe('mcp.add')
    expect(rows[1].action).toBe('mcp.remove')
  })
})
