import { randomUUID } from 'node:crypto'
import type { SessionSseHub } from './hub.js'
import { waitForPermissionDecision } from './permissions.js'

const PERM_MARKER = '[perm]'

function permissionTimeoutMs(): number {
  const n = Number(process.env.PERMISSION_TIMEOUT_MS)
  return Number.isFinite(n) && n > 0 ? n : 30_000
}

function auditBase(sessionId: string, sandboxId: string, traceId: string) {
  return {
    session_id: sessionId,
    sandbox_id: sandboxId,
    trace_id: traceId,
    model_route: 'mock',
  }
}

/**
 * Simulates OpenCode streaming (M2: tool + permission events, audit fields).
 * Later: replace body with OpenCodeClient + real SSE bridge.
 */
export async function runMockAgentTurn(
  hub: SessionSseHub,
  sessionId: string,
  userText: string,
  traceId: string,
  sandboxId: string,
): Promise<string> {
  const base = auditBase(sessionId, sandboxId, traceId)
  const needsPermission = userText.includes(PERM_MARKER)

  hub.publish(sessionId, {
    event: 'tool.start',
    data: { ...base, tool_name: 'mock_echo', args: { preview: userText.slice(0, 80) } },
  })

  let permissionGranted = true
  let requestId: string | undefined

  if (needsPermission) {
    const timeoutMs = permissionTimeoutMs()
    requestId = randomUUID()
    hub.publish(sessionId, {
      event: 'permission.request',
      data: {
        ...base,
        request_id: requestId,
        tool_name: 'mock_bash',
        reason: 'Mock: user message contained [perm]; approve to continue.',
        timeout_ms: timeoutMs,
      },
    })
    permissionGranted = await waitForPermissionDecision(requestId, timeoutMs)
    hub.publish(sessionId, {
      event: 'permission.resolved',
      data: { ...base, request_id: requestId, allowed: permissionGranted },
    })
  }

  if (!permissionGranted) {
    const msg = '[mock-sandbox] 权限未通过，已中止工具执行。'
    hub.publish(sessionId, {
      event: 'agent.error',
      data: { ...base, code: 'PERMISSION_DENIED', message: msg },
    })
    hub.publish(sessionId, {
      event: 'tool.end',
      data: { ...base, tool_name: 'mock_echo', ok: false },
    })
    return msg
  }

  const plain = userText.replaceAll(PERM_MARKER, '').trim()
  const reply = `[mock-sandbox] 已收到：${plain.slice(0, 200)}${plain.length > 200 ? '…' : ''}（trace: ${traceId.slice(0, 8)}）`
  const chunkSize = 8
  for (let i = 0; i < reply.length; i += chunkSize) {
    const delta = reply.slice(i, i + chunkSize)
    hub.publish(sessionId, {
      event: 'message.delta',
      data: { ...base, role: 'assistant', delta },
    })
    await new Promise((r) => setTimeout(r, 30))
  }
  hub.publish(sessionId, {
    event: 'message.done',
    data: { ...base, role: 'assistant', content: reply },
  })
  hub.publish(sessionId, {
    event: 'tool.end',
    data: { ...base, tool_name: 'mock_echo', ok: true },
  })
  return reply
}
