/**
 * AG-UI Protocol adapter — maps incoming CopilotKit/AG-UI requests to
 * OpenCode and streams AG-UI events back as SSE.
 *
 * Events emitted:
 *   RUN_STARTED → TEXT_MESSAGE_START → TEXT_MESSAGE_CONTENT* → TEXT_MESSAGE_END
 *   → TOOL_CALL_START / TOOL_CALL_END → RUN_FINISHED | RUN_ERROR
 */

import { randomUUID } from 'node:crypto'
import type { SessionSseHub } from './hub.js'
import type { OpencodeSseBridge } from './opencode-sse-bridge.js'
import {
  readOpencodeConfig,
  opencodeCreateSession,
  opencodeSendMessage,
} from './opencode-client.js'
import { extractOpencodeText } from './opencode-message-utils.js'

interface RunAgentInput {
  threadId: string
  runId: string
  messages: Array<{ id: string; role: string; content: string }>
  tools?: Array<{ name: string; description?: string; parameters?: unknown }>
  state?: Record<string, unknown>
  context?: unknown[]
  forwardedProps?: Record<string, unknown>
}

type AguiSessionStore = {
  getSession: (sessionId: string, userId: string) => { session_id: string; opencode_session_id?: string; title?: string } | undefined
  createOcSession: (
    userId: string,
    title: string,
    opencodeId: string,
    createdMs?: number,
    terminalSessionId?: string,
  ) => Promise<unknown>
  sandboxForUser: (userId: string) => Promise<string>
  updateSessionTitle: (sessionId: string, userId: string, title: string) => boolean
}

type SseWriter = {
  write: (data: string) => void | Promise<void>
  close: () => void
}

function sseEvent(type: string, payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify({ type, ...payload })}\n\n`
}

const TITLE_MAX_LEN = 40

function shouldAutoTitle(title: string | undefined): boolean {
  const t = title?.trim()
  if (!t) return true
  return t === '新会话' || t === 'CopilotKit Session' || /^会话\s/.test(t)
}

function generateSessionTitle(userMessage: string): string {
  const src = userMessage.trim()
  if (!src) return '新会话'
  const cleaned = src
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]+`/g, '')
    .replace(/\[perm\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return '新会话'
  if (cleaned.length <= TITLE_MAX_LEN) return cleaned
  return `${cleaned.slice(0, TITLE_MAX_LEN).trim()}…`
}

/**
 * Handle an AG-UI protocol request — POST body is RunAgentInput,
 * response is an SSE stream of AG-UI events.
 */
export async function handleAgUiRequest(
  input: RunAgentInput,
  writer: SseWriter,
  store: AguiSessionStore,
  hub: SessionSseHub,
  sseBridge: OpencodeSseBridge | null,
  userId: string,
): Promise<void> {
  const { threadId, runId, messages } = input
  const cfg = readOpencodeConfig()

  writer.write(sseEvent('RUN_STARTED', { threadId, runId }))

  if (!cfg) {
    writer.write(sseEvent('RUN_ERROR', { message: 'OpenCode not configured' }))
    writer.close()
    return
  }

  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')
  if (!lastUserMsg) {
    writer.write(sseEvent('RUN_ERROR', { message: 'No user message found' }))
    writer.close()
    return
  }

  const openToolCalls: Array<{ toolCallId: string; toolName: string }> = []
  const flushOpenToolCalls = () => {
    while (openToolCalls.length > 0) {
      const o = openToolCalls.pop()!
      writer.write(sseEvent('TOOL_CALL_END', { toolCallId: o.toolCallId, toolCallName: o.toolName }))
    }
  }

  try {
    // Resolve or create an OpenCode session from the AG-UI threadId.
    let ocSessionId: string
    let sessionTitle = 'CopilotKit Session'
    const existing = store.getSession(threadId, userId)
    if (existing) {
      ocSessionId = existing.opencode_session_id || existing.session_id
      sessionTitle = existing.title || sessionTitle
    } else {
      const created = await opencodeCreateSession(cfg, 'CopilotKit Session')
      await store.createOcSession(userId, 'CopilotKit Session', created.id, undefined, threadId)
      ocSessionId = created.id
    }

    const sandboxId = await store.sandboxForUser(userId)
    const messageId = randomUUID()

    // Track session for SSE bridge to forward real-time deltas.
    sseBridge?.trackSession(ocSessionId, {
      terminalSessionId: threadId,
      sandboxId,
      traceId: runId,
    })

    // Collect deltas from the hub while the blocking call runs.
    const deltas: string[] = []
    let messageStartSent = false
    // AG-UI: TOOL_CALL_END must reuse TOOL_CALL_START's toolCallId; RUN_FINISHED requires no open tools.
    const unsub = hub.subscribe(threadId, (payload) => {
      if (payload.event === 'message.delta') {
        const data = payload.data as Record<string, unknown>
        const delta = data.delta as string
        if (delta) {
          if (!messageStartSent) {
            writer.write(sseEvent('TEXT_MESSAGE_START', { messageId, role: 'assistant' }))
            messageStartSent = true
          }
          writer.write(sseEvent('TEXT_MESSAGE_CONTENT', { messageId, delta }))
          deltas.push(delta)
        }
      } else if (payload.event === 'tool.start') {
        const data = payload.data as Record<string, unknown>
        const toolCallId = randomUUID()
        const toolName = (data.tool_name as string) ?? 'unknown'
        openToolCalls.push({ toolCallId, toolName })
        writer.write(sseEvent('TOOL_CALL_START', {
          toolCallId,
          toolCallName: toolName,
          parentMessageId: messageId,
        }))
      } else if (payload.event === 'tool.end') {
        const data = payload.data as Record<string, unknown>
        const o = openToolCalls.pop()
        if (!o) return
        const toolCallName = (data.tool_name as string) ?? o.toolName
        writer.write(sseEvent('TOOL_CALL_END', { toolCallId: o.toolCallId, toolCallName }))
      }
    })

    let reply: string
    try {
      const body = await opencodeSendMessage(cfg, ocSessionId, lastUserMsg.content)
      reply = extractOpencodeText(body) || deltas.join('')
    } finally {
      unsub()
      setTimeout(() => sseBridge?.untrackSession(ocSessionId), 2_000)
    }

    // If the SSE bridge didn't stream any deltas, emit the full reply.
    if (!messageStartSent && reply) {
      writer.write(sseEvent('TEXT_MESSAGE_START', { messageId, role: 'assistant' }))
      writer.write(sseEvent('TEXT_MESSAGE_CONTENT', { messageId, delta: reply }))
    }

    // OpenCode may emit tool.start before HTTP returns; tool.end can arrive late or never on this hub.
    flushOpenToolCalls()

    if (shouldAutoTitle(sessionTitle)) {
      const autoTitle = generateSessionTitle(lastUserMsg.content)
      const ok = store.updateSessionTitle(threadId, userId, autoTitle)
      if (ok) {
        hub.publish(threadId, {
          event: 'session.title_updated',
          data: { session_id: threadId, title: autoTitle },
        })
      }
    }

    writer.write(sseEvent('TEXT_MESSAGE_END', { messageId }))
    writer.write(sseEvent('RUN_FINISHED', { threadId, runId }))
  } catch (e) {
    flushOpenToolCalls()
    const msg = e instanceof Error ? e.message : String(e)
    writer.write(sseEvent('RUN_ERROR', { message: msg }))
  }

  writer.close()
}

