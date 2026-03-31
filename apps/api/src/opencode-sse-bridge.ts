/**
 * Bridge OpenCode's native `GET /event` SSE bus into our SessionSseHub.
 *
 * OpenCode event format: `{ type: string, properties: Record<string, unknown> }`
 * Key events:
 *   - message.part.delta  → { sessionID, messageID, partID, field, delta }
 *   - message.part.updated → { part: { type, sessionID, messageID, ... } }
 *   - message.updated      → { info: { id, sessionID, role, ... } }
 *   - session.status       → { sessionID, status: "idle" | "busy" | { retry } }
 *   - session.error        → { sessionID, error }
 *   - permission.asked     → { id, sessionID, permission, patterns, metadata }
 *   - permission.replied   → { sessionID, requestID, reply }
 */

import type { OpencodeClientConfig } from './opencode-client.js'
import type { SessionSseHub } from './hub.js'

type OcEvent = {
  type: string
  properties: Record<string, unknown>
}

type SessionMapping = {
  terminalSessionId: string
  sandboxId: string
  traceId: string
}

export class OpencodeSseBridge {
  private abortController: AbortController | null = null
  private connected = false
  private sessionMap = new Map<string, SessionMapping>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempt = 0
  private lastConnectLogAt = 0

  constructor(
    private cfg: OpencodeClientConfig,
    private hub: SessionSseHub,
  ) {}

  /**
   * Track an OpenCode session → terminal session mapping.
   * Call before sending a message so incoming events can be routed.
   */
  trackSession(ocSessionId: string, mapping: SessionMapping): void {
    this.sessionMap.set(ocSessionId, mapping)
  }

  untrackSession(ocSessionId: string): void {
    this.sessionMap.delete(ocSessionId)
  }

  /** Start (or restart) the SSE connection to OpenCode. */
  start(): void {
    if (this.connected) return
    this.connect()
  }

  stop(): void {
    this.connected = false
    this.abortController?.abort()
    this.abortController = null
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private connect(): void {
    this.abortController?.abort()
    const ac = new AbortController()
    this.abortController = ac

    const url = `${this.cfg.baseUrl}/event`
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      'x-opencode-directory': this.cfg.directory,
    }
    if (this.cfg.serviceToken) {
      headers['X-Service-Token'] = this.cfg.serviceToken
      headers['X-Service-User'] = this.cfg.serviceUser || 'api'
    }
    if (this.cfg.auth) {
      const token = Buffer.from(`${this.cfg.auth.user}:${this.cfg.auth.pass}`, 'utf8').toString('base64')
      headers['Authorization'] = `Basic ${token}`
    }

    this.connected = true

    void (async () => {
      try {
        const res = await fetch(url, {
          headers,
          signal: ac.signal,
        })
        if (!res.ok || !res.body) {
          console.error(`opencode SSE connect failed: ${res.status}`)
          this.scheduleReconnect()
          return
        }
        this.reconnectAttempt = 0
        const now = Date.now()
        if (now - this.lastConnectLogAt > 30_000) {
          console.log('opencode SSE bridge connected')
          this.lastConnectLogAt = now
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const json = line.slice(6).trim()
              if (!json) continue
              try {
                const event = JSON.parse(json) as OcEvent
                this.handleEvent(event)
              } catch {
                // malformed JSON, skip
              }
            }
          }
        }
      } catch (e) {
        if (ac.signal.aborted) return
        console.error('opencode SSE error:', e instanceof Error ? e.message : e)
      }

      if (this.connected) {
        this.scheduleReconnect()
      }
    })()
  }

  private scheduleReconnect(): void {
    if (!this.connected) return
    const delay = Math.min(10_000, 500 * 2 ** this.reconnectAttempt)
    this.reconnectAttempt++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private handleEvent(event: OcEvent): void {
    const props = event.properties
    const ocSessionId = extractSessionId(event)
    if (!ocSessionId) return

    const mapping = this.sessionMap.get(ocSessionId)
    if (!mapping) return

    const base = {
      session_id: mapping.terminalSessionId,
      sandbox_id: mapping.sandboxId,
      trace_id: mapping.traceId,
      model_route: this.cfg.modelRoute,
    }

    switch (event.type) {
      case 'message.part.delta': {
        const delta = props.delta as string | undefined
        const field = props.field as string | undefined
        if (delta && (!field || field === 'text')) {
          this.hub.publish(mapping.terminalSessionId, {
            event: 'message.delta',
            data: { ...base, role: 'assistant', delta },
          })
        }
        break
      }

      case 'message.part.updated': {
        const part = props.part as Record<string, unknown> | undefined
        if (!part) break
        const partType = part.type as string | undefined
        if (partType === 'tool') {
          const toolName = (part.tool as string) || 'unknown'
          const state = part.state as Record<string, unknown> | undefined
          const status = state?.status as string | undefined
          if (status === 'pending' || status === 'running') {
            this.hub.publish(mapping.terminalSessionId, {
              event: 'tool.start',
              data: { ...base, tool_name: toolName, args: {} },
            })
          } else if (status === 'completed' || status === 'error') {
            this.hub.publish(mapping.terminalSessionId, {
              event: 'tool.end',
              data: { ...base, tool_name: toolName, ok: status !== 'error' },
            })
          }
        }
        break
      }

      case 'session.status': {
        const status = props.status
        if (status === 'idle') {
          this.hub.publish(mapping.terminalSessionId, {
            event: 'message.done',
            data: { ...base, role: 'assistant', content: '' },
          })
        }
        break
      }

      case 'session.error': {
        const error = props.error as Record<string, unknown> | undefined
        const msg = (error?.message as string) || 'unknown error'
        this.hub.publish(mapping.terminalSessionId, {
          event: 'agent.error',
          data: { ...base, code: 'OPENCODE_ERROR', message: msg },
        })
        break
      }

      case 'permission.asked': {
        this.hub.publish(mapping.terminalSessionId, {
          event: 'permission.request',
          data: {
            ...base,
            request_id: props.id as string,
            tool_name: props.permission as string,
            reason: formatPermissionReason(props),
            timeout_ms: 30_000,
          },
        })
        break
      }

      case 'permission.replied': {
        this.hub.publish(mapping.terminalSessionId, {
          event: 'permission.resolved',
          data: {
            ...base,
            request_id: props.requestID as string,
            reply: props.reply as string,
          },
        })
        break
      }
    }
  }
}

function extractSessionId(event: OcEvent): string | null {
  const p = event.properties
  if (typeof p.sessionID === 'string') return p.sessionID
  const info = p.info as Record<string, unknown> | undefined
  if (info && typeof info.sessionID === 'string') return info.sessionID
  const part = p.part as Record<string, unknown> | undefined
  if (part && typeof part.sessionID === 'string') return part.sessionID
  return null
}

function formatPermissionReason(props: Record<string, unknown>): string {
  const meta = props.metadata as Record<string, unknown> | undefined
  const desc = meta?.description
  if (typeof desc === 'string' && desc.trim()) return desc.trim().slice(0, 500)
  const patterns = props.patterns as string[] | undefined
  const head = patterns?.slice(0, 4).join(', ') ?? ''
  return `OpenCode 请求工具权限：${props.permission ?? ''}${head ? `（${head}）` : ''}`
}
