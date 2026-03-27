import type { OpencodeClientConfig } from './opencode-client.js'
import {
  opencodeSendMessage,
  opencodeCreateSession,
  readOpencodeConfig,
} from './opencode-client.js'

export type TurnRequest = {
  sessionId: string
  userText: string
  /** Hint for model selection — the gateway decides the actual routing. */
  modelHint?: string
}

export type TurnResult = {
  body: unknown
  route: string
}

/**
 * Abstraction for the model routing / LLM invocation layer.
 *
 * Architecture diagram (stru.jpg) places an independent "Prompt Engine / LLM Gateway"
 * between App Layer and External Services. This interface captures that boundary so
 * the core agent logic is decoupled from any specific backend.
 *
 * Implementations:
 *  - OpenCodeLlmGateway  — delegates to OpenCode Server (current default)
 *  - (future) DirectLlmGateway — calls LLM APIs directly
 *  - (future) RoutingLlmGateway — multi-provider routing with cost/latency policies
 */
export interface LlmGateway {
  readonly route: string
  enabled(): boolean
  sendMessage(sessionId: string, userText: string): Promise<TurnResult>
  createSession(title?: string): Promise<{ id: string; title?: string; time?: { created: number } }>
}

/**
 * Default gateway that delegates all LLM work to OpenCode Server (:4096).
 * This preserves the existing behaviour while conforming to the gateway interface.
 */
export class OpenCodeLlmGateway implements LlmGateway {
  readonly route = 'opencode'
  private cfg: OpencodeClientConfig | null

  constructor(cfg?: OpencodeClientConfig | null) {
    this.cfg = cfg ?? readOpencodeConfig()
  }

  enabled(): boolean {
    return this.cfg !== null
  }

  getConfig(): OpencodeClientConfig | null {
    return this.cfg
  }

  async sendMessage(sessionId: string, userText: string): Promise<TurnResult> {
    const cfg = this.requireConfig()
    const body = await opencodeSendMessage(cfg, sessionId, userText)
    return { body, route: this.route }
  }

  async createSession(title?: string): Promise<{ id: string; title?: string; time?: { created: number } }> {
    const cfg = this.requireConfig()
    return opencodeCreateSession(cfg, title)
  }

  private requireConfig(): OpencodeClientConfig {
    if (!this.cfg) throw new Error('LLM gateway (OpenCode) not configured — set OPENCODE_BASE_URL + OPENCODE_DIRECTORY')
    return this.cfg
  }
}
