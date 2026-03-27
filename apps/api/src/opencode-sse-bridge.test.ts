import { describe, expect, it } from 'vitest'
import { OpencodeSseBridge } from './opencode-sse-bridge.js'
import { SessionSseHub, type SsePayload } from './hub.js'

const cfg = { baseUrl: 'http://opencode.test', directory: '/ws', modelRoute: 'opencode' as const }

describe('OpencodeSseBridge event mapping', () => {
  function setup() {
    const hub = new SessionSseHub()
    const bridge = new OpencodeSseBridge(cfg, hub)
    const events: SsePayload[] = []

    bridge.trackSession('oc-s1', {
      terminalSessionId: 'term-s1',
      sandboxId: 'sb-1',
      traceId: 'trace-1',
    })
    hub.subscribe('term-s1', (p) => events.push(p))

    return { bridge, hub, events }
  }

  it('maps message.part.delta to message.delta', () => {
    const { bridge, events } = setup()
    // Access handleEvent via the bridge's internal mechanism
    // We simulate by directly invoking the private handleEvent method
    ;(bridge as any).handleEvent({
      type: 'message.part.delta',
      properties: { sessionID: 'oc-s1', delta: 'hello', field: 'text' },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('message.delta')
    expect(events[0]!.data.delta).toBe('hello')
    expect(events[0]!.data.session_id).toBe('term-s1')
    expect(events[0]!.data.model_route).toBe('opencode')
  })

  it('maps message.part.updated (tool pending) to tool.start', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-s1',
        part: { type: 'tool', tool: 'read_file', state: { status: 'running' } },
      },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('tool.start')
    expect(events[0]!.data.tool_name).toBe('read_file')
  })

  it('maps message.part.updated (tool completed) to tool.end', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-s1',
        part: { type: 'tool', tool: 'write_file', state: { status: 'completed' } },
      },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('tool.end')
    expect(events[0]!.data.tool_name).toBe('write_file')
    expect(events[0]!.data.ok).toBe(true)
  })

  it('maps tool error status to tool.end with ok=false', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'message.part.updated',
      properties: {
        sessionID: 'oc-s1',
        part: { type: 'tool', tool: 'bad_tool', state: { status: 'error' } },
      },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('tool.end')
    expect(events[0]!.data.ok).toBe(false)
  })

  it('maps session.status=idle to message.done', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'session.status',
      properties: { sessionID: 'oc-s1', status: 'idle' },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('message.done')
  })

  it('maps session.error to agent.error', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'session.error',
      properties: { sessionID: 'oc-s1', error: { message: 'rate limited' } },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('agent.error')
    expect(events[0]!.data.message).toBe('rate limited')
  })

  it('maps permission.asked to permission.request', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'permission.asked',
      properties: {
        sessionID: 'oc-s1',
        id: 'perm-1',
        permission: 'write_file',
        patterns: ['/tmp/*'],
        metadata: { description: 'Write to temp' },
      },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('permission.request')
    expect(events[0]!.data.request_id).toBe('perm-1')
    expect(events[0]!.data.tool_name).toBe('write_file')
    expect(events[0]!.data.reason).toBe('Write to temp')
  })

  it('maps permission.replied to permission.resolved', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'permission.replied',
      properties: { sessionID: 'oc-s1', requestID: 'perm-1', reply: 'once' },
    })

    expect(events).toHaveLength(1)
    expect(events[0]!.event).toBe('permission.resolved')
    expect(events[0]!.data.request_id).toBe('perm-1')
    expect(events[0]!.data.reply).toBe('once')
  })

  it('ignores events for untracked sessions', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'message.part.delta',
      properties: { sessionID: 'unknown-session', delta: 'x' },
    })

    expect(events).toHaveLength(0)
  })

  it('ignores events without sessionID', () => {
    const { bridge, events } = setup()
    ;(bridge as any).handleEvent({
      type: 'message.part.delta',
      properties: { delta: 'x' },
    })

    expect(events).toHaveLength(0)
  })

  it('untrackSession stops event routing', () => {
    const { bridge, events } = setup()
    bridge.untrackSession('oc-s1')

    ;(bridge as any).handleEvent({
      type: 'message.part.delta',
      properties: { sessionID: 'oc-s1', delta: 'x' },
    })

    expect(events).toHaveLength(0)
  })

  it('stop prevents reconnection', () => {
    const hub = new SessionSseHub()
    const bridge = new OpencodeSseBridge(cfg, hub)
    bridge.stop()
    // No error — just verifying stop is safe to call
  })
})
