import { EventEmitter } from 'node:events'
import type { SessionEventBus } from './session-event-bus.js'

export type SsePayload = { event: string; data: Record<string, unknown> }

/** Per-session fan-out for SSE with optional cross-instance bus relay. */
export class SessionSseHub {
  private emitters = new Map<string, EventEmitter>()
  private readonly busUnsubscribe: (() => void) | null

  constructor(private bus: SessionEventBus | null = null) {
    this.busUnsubscribe = this.bus?.subscribe((sessionId, payload) => {
      this.publishLocal(sessionId, payload)
    }) ?? null
  }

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
    return () => {
      e.off('push', fn)
      if (e.listenerCount('push') === 0) {
        this.emitters.delete(sessionId)
      }
    }
  }

  publish(sessionId: string, payload: SsePayload): void {
    this.publishLocal(sessionId, payload)
    if (!this.bus) return
    try {
      this.bus.publish(sessionId, payload)
    } catch (e) {
      console.warn('session event bus publish failed', e)
    }
  }

  close(): void {
    this.busUnsubscribe?.()
    this.bus?.close()
    this.emitters.clear()
  }

  private publishLocal(sessionId: string, payload: SsePayload): void {
    const e = this.emitters.get(sessionId)
    if (!e) return
    e.emit('push', payload)
  }
}
