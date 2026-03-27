import { InMemoryEventBus, type EventBus, type SsePayload } from './event-bus.js'

export type { SsePayload } from './event-bus.js'

/**
 * Per-session fan-out for SSE, backed by a pluggable EventBus.
 *
 * Channels are keyed by session ID. The underlying EventBus determines whether
 * events are local-only (InMemoryEventBus) or distributed (Redis/NATS).
 */
export class SessionSseHub {
  private bus: EventBus

  constructor(bus?: EventBus) {
    this.bus = bus ?? new InMemoryEventBus()
  }

  subscribe(sessionId: string, listener: (p: SsePayload) => void): () => void {
    return this.bus.subscribe(sessionId, listener)
  }

  publish(sessionId: string, payload: SsePayload): void {
    this.bus.publish(sessionId, payload)
  }
}
