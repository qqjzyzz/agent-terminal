import { EventEmitter } from 'node:events'

export type SsePayload = { event: string; data: Record<string, unknown> }

/**
 * Pluggable event bus for per-session fan-out.
 * Swap InMemoryEventBus for RedisEventBus / NatsEventBus when horizontal scaling is needed.
 */
export interface EventBus {
  publish(channel: string, payload: SsePayload): void
  subscribe(channel: string, listener: (p: SsePayload) => void): () => void
}

/**
 * Single-process implementation backed by Node EventEmitter.
 * Sufficient for single-instance deployments; replace with a distributed
 * implementation (Redis Pub/Sub, NATS, etc.) for multi-instance scaling.
 */
export class InMemoryEventBus implements EventBus {
  private emitters = new Map<string, EventEmitter>()

  private getEmitter(channel: string): EventEmitter {
    let e = this.emitters.get(channel)
    if (!e) {
      e = new EventEmitter()
      e.setMaxListeners(100)
      this.emitters.set(channel, e)
    }
    return e
  }

  subscribe(channel: string, listener: (p: SsePayload) => void): () => void {
    const e = this.getEmitter(channel)
    e.on('push', listener)
    return () => {
      e.off('push', listener)
      if (e.listenerCount('push') === 0) {
        this.emitters.delete(channel)
      }
    }
  }

  publish(channel: string, payload: SsePayload): void {
    const e = this.emitters.get(channel)
    if (!e) return
    e.emit('push', payload)
  }
}
