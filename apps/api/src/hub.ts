import { EventEmitter } from 'node:events'

export type SsePayload = { event: string; data: Record<string, unknown> }

/** Per-session fan-out for SSE (M2 mock EventBus; swap for Redis/NATS when scaling). */
export class SessionSseHub {
  private emitters = new Map<string, EventEmitter>()

  private getEmitter(sessionId: string): EventEmitter {
    let e = this.emitters.get(sessionId)
    if (!e) {
      e = new EventEmitter()
      e.setMaxListeners(100)
      this.emitters.set(sessionId, e)
    }
    return e
  }

  subscribe(sessionId: string, listener: (p: SsePayload) => void): () => void {
    const e = this.getEmitter(sessionId)
    const fn = (p: SsePayload) => listener(p)
    e.on('push', fn)
    return () => e.off('push', fn)
  }

  publish(sessionId: string, payload: SsePayload): void {
    this.getEmitter(sessionId).emit('push', payload)
  }
}
