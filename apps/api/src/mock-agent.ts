import type { SessionSseHub } from './hub.js'

/** Simulates OpenCode streaming without calling opencode-dev (unadapted upstream). Returns full assistant text for persistence. */
export async function runMockAgentTurn(
  hub: SessionSseHub,
  sessionId: string,
  userText: string,
  traceId: string,
): Promise<string> {
  const reply = `[mock-sandbox] 已收到：${userText.slice(0, 200)}${userText.length > 200 ? '…' : ''}（trace: ${traceId.slice(0, 8)}）`
  const chunkSize = 8
  for (let i = 0; i < reply.length; i += chunkSize) {
    const delta = reply.slice(i, i + chunkSize)
    hub.publish(sessionId, {
      event: 'message.delta',
      data: { role: 'assistant', delta },
    })
    await new Promise((r) => setTimeout(r, 30))
  }
  hub.publish(sessionId, {
    event: 'message.done',
    data: { role: 'assistant', content: reply },
  })
  return reply
}
