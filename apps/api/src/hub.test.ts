import { describe, expect, it } from 'vitest'
import { SessionSseHub, type SsePayload } from './hub.js'
import { InMemoryEventBus, type EventBus } from './event-bus.js'

describe('SessionSseHub', () => {
  it('delivers events to subscriber', () => {
    const hub = new SessionSseHub()
    const received: SsePayload[] = []
    hub.subscribe('s1', (p) => received.push(p))

    const payload: SsePayload = { event: 'message.delta', data: { text: 'hello' } }
    hub.publish('s1', payload)

    expect(received).toHaveLength(1)
    expect(received[0]).toEqual(payload)
  })

  it('isolates sessions — no cross-session delivery', () => {
    const hub = new SessionSseHub()
    const r1: SsePayload[] = []
    const r2: SsePayload[] = []
    hub.subscribe('s1', (p) => r1.push(p))
    hub.subscribe('s2', (p) => r2.push(p))

    hub.publish('s1', { event: 'a', data: { x: 1 } })
    hub.publish('s2', { event: 'b', data: { y: 2 } })

    expect(r1).toHaveLength(1)
    expect(r1[0]!.event).toBe('a')
    expect(r2).toHaveLength(1)
    expect(r2[0]!.event).toBe('b')
  })

  it('supports multiple subscribers on same session', () => {
    const hub = new SessionSseHub()
    const r1: SsePayload[] = []
    const r2: SsePayload[] = []
    hub.subscribe('s1', (p) => r1.push(p))
    hub.subscribe('s1', (p) => r2.push(p))

    hub.publish('s1', { event: 'x', data: {} })

    expect(r1).toHaveLength(1)
    expect(r2).toHaveLength(1)
  })

  it('unsubscribe stops delivery', () => {
    const hub = new SessionSseHub()
    const received: SsePayload[] = []
    const unsub = hub.subscribe('s1', (p) => received.push(p))

    hub.publish('s1', { event: 'before', data: {} })
    unsub()
    hub.publish('s1', { event: 'after', data: {} })

    expect(received).toHaveLength(1)
    expect(received[0]!.event).toBe('before')
  })

  it('publish to session with no subscribers does not throw', () => {
    const hub = new SessionSseHub()
    expect(() => hub.publish('no-one', { event: 'ping', data: {} })).not.toThrow()
  })

  it('accepts a custom EventBus implementation', () => {
    const hub = new SessionSseHub(new InMemoryEventBus())
    const received: SsePayload[] = []
    hub.subscribe('s1', (p) => received.push(p))
    hub.publish('s1', { event: 'test', data: { ok: true } })
    expect(received).toHaveLength(1)
  })
})

describe('InMemoryEventBus', () => {
  it('implements EventBus interface', () => {
    const bus: EventBus = new InMemoryEventBus()
    const received: SsePayload[] = []
    const unsub = bus.subscribe('ch1', (p) => received.push(p))

    bus.publish('ch1', { event: 'e', data: { v: 1 } })
    expect(received).toHaveLength(1)

    unsub()
    bus.publish('ch1', { event: 'e2', data: {} })
    expect(received).toHaveLength(1)
  })

  it('cleans up emitter when last subscriber leaves', () => {
    const bus = new InMemoryEventBus()
    const unsub1 = bus.subscribe('ch', () => {})
    const unsub2 = bus.subscribe('ch', () => {})

    unsub1()
    bus.publish('ch', { event: 'still', data: {} })

    unsub2()
    bus.publish('ch', { event: 'gone', data: {} })
  })
})
