import type { SsePayload } from './hub.js'

function envFlag(name: string): boolean {
  const v = process.env[name]?.trim().toLowerCase()
  return v === '1' || v === 'true' || v === 'yes'
}

function formatData(event: string, data: Record<string, unknown>): string {
  if (event === 'heartbeat') {
    return '(heartbeat)'
  }
  if (event === 'message.delta') {
    const d = data.delta
    const s = typeof d === 'string' ? d : ''
    return `len=${s.length} ${JSON.stringify(s.slice(0, 72))}${s.length > 72 ? '…' : ''}`
  }
  try {
    const j = JSON.stringify(data)
    return j.length > 480 ? `${j.slice(0, 480)}…` : j
  } catch {
    return '(data not JSON-serializable)'
  }
}

export type SessionEventTerminalLoggerOptions = {
  /** When true, log heartbeat events (noisy). Default: env SESSION_EVENT_LOG_HEARTBEAT or false. */
  includeHeartbeat?: boolean
}

/**
 * Prints session SSE fan-out events to stdout (API dev terminal).
 * Enable via env SESSION_EVENT_LOG=1 in index.ts wiring only — keeps formatting out of SessionSseHub.
 */
export function createSessionEventTerminalLogger(
  opts: SessionEventTerminalLoggerOptions = {},
): (sessionId: string, payload: SsePayload) => void {
  const includeHeartbeat =
    opts.includeHeartbeat ?? envFlag('SESSION_EVENT_LOG_HEARTBEAT')

  return (sessionId: string, payload: SsePayload) => {
    if (!includeHeartbeat && payload.event === 'heartbeat') return
    const sid = sessionId.length > 12 ? `${sessionId.slice(0, 12)}…` : sessionId
    const body = formatData(payload.event, payload.data)
    console.log(`[session-event] ${payload.event} session=${sid} ${body}`)
  }
}

export function sessionEventLogEnabled(): boolean {
  return envFlag('SESSION_EVENT_LOG')
}
