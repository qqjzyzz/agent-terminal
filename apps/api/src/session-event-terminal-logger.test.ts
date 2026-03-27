import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionEventTerminalLogger } from './session-event-terminal-logger.js'

describe('createSessionEventTerminalLogger', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('logs tool.start and skips heartbeat by default', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tap = createSessionEventTerminalLogger({ includeHeartbeat: false })
    tap('sess-1', { event: 'heartbeat', data: { ts: 1 } })
    tap('sess-1', { event: 'tool.start', data: { tool_name: 'mcp_demo' } })
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0]?.[0])).toContain('tool.start')
    expect(String(log.mock.calls[0]?.[0])).toContain('mcp_demo')
  })

  it('logs heartbeat when includeHeartbeat true', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const tap = createSessionEventTerminalLogger({ includeHeartbeat: true })
    tap('s', { event: 'heartbeat', data: { ts: 1 } })
    expect(log).toHaveBeenCalledTimes(1)
    expect(String(log.mock.calls[0]?.[0])).toContain('heartbeat')
  })
})
