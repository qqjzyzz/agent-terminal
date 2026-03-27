import type { SessionSseHub } from './hub.js'
import type { SessionStore } from './store.js'
import type { OpencodeSseBridge } from './opencode-sse-bridge.js'
import type { LlmGateway } from './llm-gateway.js'
import type { OpenCodeLlmGateway } from './llm-gateway.js'
import { extractOpencodeText } from './opencode-message-utils.js'

function auditBase(sessionId: string, sandboxId: string, traceId: string, route: string) {
  return {
    session_id: sessionId,
    sandbox_id: sandboxId,
    trace_id: traceId,
    model_route: route,
  }
}

const ocLocks = new Map<string, Promise<string>>()

async function resolveOcSessionId(
  gateway: LlmGateway,
  store: SessionStore,
  terminalSessionId: string,
  userId: string,
  title: string,
): Promise<string> {
  const s = store.getSession(terminalSessionId, userId)
  if (!s) throw new Error('session_not_found')
  if (s.message_source === 'opencode') return s.opencode_session_id || s.session_id
  if (s.opencode_session_id) return s.opencode_session_id

  let p = ocLocks.get(terminalSessionId)
  if (!p) {
    p = (async () => {
      try {
        const created = await gateway.createSession(title)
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
  return extractOpencodeText(body, { includeReasoning: true })
}

/**
 * Calls the LLM gateway to run an agent turn. Real-time streaming is handled by
 * OpencodeSseBridge subscribing to `GET /event` — no more fake chunking.
 *
 * The blocking call still returns the final message body which we use as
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
  gateway?: LlmGateway,
): Promise<string> {
  if (gateway && !gateway.enabled()) throw new Error('LLM gateway not configured')
  if (!gateway) throw new Error('LLM gateway not provided')

  const route = gateway.route
  const base = auditBase(terminalSessionId, sandboxId, traceId, route)
  const session = store.getSession(terminalSessionId, userId)
  if (!session) throw new Error('session_not_found')

  hub.publish(terminalSessionId, {
    event: 'tool.start',
    data: { ...base, tool_name: 'opencode_prompt', args: { preview: userText.slice(0, 120) } },
  })

  let reply = ''
  let ocId: string | undefined
  try {
    ocId = await resolveOcSessionId(gateway, store, terminalSessionId, userId, session.title)

    sseBridge?.trackSession(ocId, { terminalSessionId, sandboxId, traceId })

    let body: unknown
    try {
      const result = await gateway.sendMessage(ocId, userText)
      body = result.body
    } finally {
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
