import { describe, expect, it } from 'vitest'
import { McpRegistry } from './mcp-registry.js'

describe('McpRegistry', () => {
  it('adds and lists servers per user', () => {
    const reg = new McpRegistry()
    const row = reg.add('u1', 'my-mcp', 'http://mcp.local')
    expect(row.name).toBe('my-mcp')
    expect(row.url).toBe('http://mcp.local')
    expect(row.user_id).toBe('u1')

    const list = reg.list('u1')
    expect(list).toHaveLength(1)
    expect(list[0]!.id).toBe(row.id)
  })

  it('isolates users', () => {
    const reg = new McpRegistry()
    reg.add('u1', 'a', 'http://a')
    reg.add('u2', 'b', 'http://b')

    expect(reg.list('u1')).toHaveLength(1)
    expect(reg.list('u2')).toHaveLength(1)
    expect(reg.list('u1')[0]!.name).toBe('a')
    expect(reg.list('u2')[0]!.name).toBe('b')
  })

  it('removes server by id', () => {
    const reg = new McpRegistry()
    const row = reg.add('u1', 'srv', 'http://srv')
    const ok = reg.remove('u1', row.id)
    expect(ok).toBe(true)
    expect(reg.list('u1')).toHaveLength(0)
  })

  it('removes server by name', () => {
    const reg = new McpRegistry()
    reg.add('u1', 'named-srv', 'http://srv')
    const ok = reg.remove('u1', 'named-srv')
    expect(ok).toBe(true)
    expect(reg.list('u1')).toHaveLength(0)
  })

  it('remove returns false for unknown server', () => {
    const reg = new McpRegistry()
    expect(reg.remove('u1', 'nope')).toBe(false)
  })

  it('upsertShadow creates new entry', () => {
    const reg = new McpRegistry()
    const row = reg.upsertShadow('u1', 'oc-mcp', 'http://oc-mcp')
    expect(row.id).toBe('oc-mcp')
    expect(row.name).toBe('oc-mcp')
    expect(reg.list('u1')).toHaveLength(1)
  })

  it('upsertShadow updates existing entry by name', () => {
    const reg = new McpRegistry()
    reg.upsertShadow('u1', 'srv', 'http://old')
    const updated = reg.upsertShadow('u1', 'srv', 'http://new')
    expect(updated.url).toBe('http://new')
    expect(reg.list('u1')).toHaveLength(1)
  })

  it('adds stdio server config', () => {
    const reg = new McpRegistry()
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

  it('list returns a copy — mutations do not affect registry', () => {
    const reg = new McpRegistry()
    reg.add('u1', 'a', 'http://a')
    const list = reg.list('u1')
    list.pop()
    expect(reg.list('u1')).toHaveLength(1)
  })

  it('empty user returns empty list', () => {
    const reg = new McpRegistry()
    expect(reg.list('nobody')).toEqual([])
  })
})
