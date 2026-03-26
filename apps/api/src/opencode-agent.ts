import type { SessionSseHub } from './hub.js'
import type { SessionStore } from './store.js'
import type { OpencodeSseBridge } from './opencode-sse-bridge.js'
import {
  opencodeCreateSession,
  opencodeSendMessage,
  readOpencodeConfig,
  type OpencodeClientConfig,
} from './opencode-client.js'

function auditBase(sessionId: string, sandboxId: string, traceId: string) {
  return {
    session_id: sessionId,
    sandbox_id: sandboxId,
    trace_id: traceId,
    model_route: 'opencode',
  }
}

export function opencodeBackendEnabled(): boolean {
  return readOpencodeConfig() !== null
}

const ocLocks = new Map<string, Promise<string>>()

async function resolveOcSessionId(
  cfg: OpencodeClientConfig,
  store: SessionStore,
  terminalSessionId: string,
  userId: string,
  title: string,
): Promise<string> {
  const s = store.getSession(terminalSessionId, userId)
  if (!s) throw new Error('session_not_found')
  if (s.message_source === 'opencode') return s.session_id
  if (s.opencode_session_id) return s.opencode_session_id

  let p = ocLocks.get(terminalSessionId)
  if (!p) {
    p = (async () => {
      try {
        const created = await opencodeCreateSession(cfg, title)
        store.setOpencodeSessionId(terminalSessionId, userId, created.id)
        return created.id
      } finally {
        ocLocks.delete(terminalSessionId)
      }
    })()
    ocLocks.set(terminalSessionId, p)
  }
  return p
}

function extractAssistantText(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const o = body as { parts?: unknown[] }
  if (!Array.isArray(o.parts)) return ''
  const chunks: string[] = []
  for (const raw of o.parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as { type?: string; text?: string; ignored?: boolean; synthetic?: boolean }
    if (p.type === 'text') {
      if (p.ignored || p.synthetic) continue
      if (typeof p.text === 'string' && p.text) chunks.push(p.text)
      continue
    }
    if (p.type === 'reasoning' && typeof p.text === 'string' && p.text.trim()) {
      chunks.push(p.text)
    }
  }
  return chunks.join('')
}

/**
 * Calls OpenCode message endpoint. Real-time streaming is handled by
 * OpencodeSseBridge subscribing to `GET /event` — no more fake chunking.
 *
 * The blocking POST still returns the final message body which we use as
 * a fallback and for the return value.
 */
export async function runOpencodeAgentTurn(
  hub: SessionSseHub,
  store: SessionStore,
  terminalSessionId: string,
  userId: string,
  userText: string,
  traceId: string,
  sandboxId: string,
  sseBridge: OpencodeSseBridge | null,
): Promise<string> {
  const cfg = readOpencodeConfig()
  if (!cfg) throw new Error('opencode config missing')

  const base = auditBase(terminalSessionId, sandboxId, traceId)
  const session = store.getSession(terminalSessionId, userId)
  if (!session) throw new Error('session_not_found')

  hub.publish(terminalSessionId, {
    event: 'tool.start',
    data: { ...base, tool_name: 'opencode_prompt', args: { preview: userText.slice(0, 120) } },
  })

  let reply = ''
  let ocId: string | undefined
  try {
    ocId = await resolveOcSessionId(cfg, store, terminalSessionId, userId, session.title)

    // Register session mapping so the SSE bridge routes events to our hub.
    sseBridge?.trackSession(ocId, { terminalSessionId, sandboxId, traceId })

    let body: unknown
    try {
      body = await opencodeSendMessage(cfg, ocId, userText)
    } finally {
      // Untrack after the blocking call completes — the bridge has already
      // forwarded all real-time deltas by this point.
      // Delay untrack slightly to catch any trailing events.
      if (ocId) {
        setTimeout(() => sseBridge?.untrackSession(ocId!), 2_000)
      }
    }

    reply = extractAssistantText(body)
    if (!reply.trim()) {
      reply = '[OpenCode] 本轮无文本回复（可能仅含工具调用或非文本部件）。'
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    hub.publish(terminalSessionId, {
      event: 'agent.error',
      data: { ...base, code: 'OPENCODE_ERROR', message: msg },
    })
    hub.publish(terminalSessionId, {
      event: 'tool.end',
      data: { ...base, tool_name: 'opencode_prompt', ok: false },
    })
    if (ocId) sseBridge?.untrackSession(ocId)
    return msg
  }

  hub.publish(terminalSessionId, {
    event: 'tool.end',
    data: { ...base, tool_name: 'opencode_prompt', ok: true },
  })
  return reply
}
