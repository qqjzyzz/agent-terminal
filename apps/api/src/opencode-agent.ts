import type { SessionSseHub } from './hub.js'
import type { SessionStore } from './store.js'
import {
  opencodeCreateSession,
  opencodeListPendingPermissions,
  opencodeSendMessage,
  readOpencodeConfig,
  type OpencodeClientConfig,
  type OpencodePermissionPending,
} from './opencode-client.js'
import { permissionTimeoutMs } from './permissions.js'

const CHUNK = 32
const CHUNK_MS = 12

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

/** Resolves OpenCode session id (legacy sessions may create lazily). */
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

function permissionReason(p: OpencodePermissionPending): string {
  const d = p.metadata?.description
  if (typeof d === 'string' && d.trim()) return d.trim().slice(0, 500)
  const head = p.patterns.slice(0, 4).join(', ')
  return `OpenCode 请求工具权限：${p.permission}${head ? `（${head}）` : ''}`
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

function emitToolParts(
  hub: SessionSseHub,
  terminalSessionId: string,
  base: ReturnType<typeof auditBase>,
  body: unknown,
): void {
  if (!body || typeof body !== 'object') return
  const o = body as { parts?: unknown[] }
  if (!Array.isArray(o.parts)) return
  for (const raw of o.parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as { type?: string; tool?: string; state?: { status?: string } }
    if (p.type !== 'tool' || typeof p.tool !== 'string') continue
    hub.publish(terminalSessionId, {
      event: 'tool.start',
      data: { ...base, tool_name: p.tool, args: {} },
    })
    const ok = p.state?.status !== 'error'
    hub.publish(terminalSessionId, {
      event: 'tool.end',
      data: { ...base, tool_name: p.tool, ok },
    })
  }
}

async function streamTextToHub(
  hub: SessionSseHub,
  terminalSessionId: string,
  base: ReturnType<typeof auditBase>,
  reply: string,
): Promise<void> {
  for (let i = 0; i < reply.length; i += CHUNK) {
    const delta = reply.slice(i, i + CHUNK)
    hub.publish(terminalSessionId, {
      event: 'message.delta',
      data: { ...base, role: 'assistant', delta },
    })
    await new Promise((r) => setTimeout(r, CHUNK_MS))
  }
}

/**
 * Calls OpenCode POST /session/:id/message (blocking until the turn completes), then
 * replays assistant text as SSE deltas for the existing web client.
 */
export async function runOpencodeAgentTurn(
  hub: SessionSseHub,
  store: SessionStore,
  terminalSessionId: string,
  userId: string,
  userText: string,
  traceId: string,
  sandboxId: string,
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
  try {
    const ocId = await resolveOcSessionId(cfg, store, terminalSessionId, userId, session.title)

    const seen = new Set<string>()
    const timeoutMs = permissionTimeoutMs()
    let timer: ReturnType<typeof setInterval> | null = null
    const tick = async () => {
      try {
        const list = await opencodeListPendingPermissions(cfg)
        for (const p of list) {
          if (p.sessionID !== ocId) continue
          if (seen.has(p.id)) continue
          seen.add(p.id)
          hub.publish(terminalSessionId, {
            event: 'permission.request',
            data: {
              ...base,
              request_id: p.id,
              tool_name: p.permission,
              reason: permissionReason(p),
              timeout_ms: timeoutMs,
            },
          })
        }
      } catch {
        /* transient list failures */
      }
    }
    timer = setInterval(() => void tick(), 400)
    void tick()

    let body: unknown
    try {
      body = await opencodeSendMessage(cfg, ocId, userText)
    } finally {
      if (timer) clearInterval(timer)
    }

    emitToolParts(hub, terminalSessionId, base, body)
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
    return msg
  }

  hub.publish(terminalSessionId, {
    event: 'tool.end',
    data: { ...base, tool_name: 'opencode_prompt', ok: true },
  })
  await streamTextToHub(hub, terminalSessionId, base, reply)
  return reply
}
