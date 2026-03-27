/**
 * API entry point — runs on Node.js (not Bun).
 *
 * Architecture note: stru.jpg labels the App Layer as "Hono + Bun" but the API
 * depends on better-sqlite3 (native Node addon) which has no Bun equivalent.
 * The Proxy layer (apps/proxy) runs on Bun as designed. When the persistence
 * layer moves to a network DB (e.g. PostgreSQL), the API can be migrated to Bun.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { config as loadEnv } from 'dotenv'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SqliteSessionStore } from './sqlite-store.js'
import { SessionSseHub } from './hub.js'
import { InMemoryEventBus } from './event-bus.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import { McpRegistry } from './mcp-registry.js'
import { SqliteMcpRegistry } from './sqlite-mcp-registry.js'
import { readOpencodeConfig } from './opencode-client.js'
import { OpenCodeLlmGateway } from './llm-gateway.js'
import { OpencodeSseBridge } from './opencode-sse-bridge.js'
import { SandboxManager } from './sandbox-binding.js'
import { createSandboxProvider, currentProviderType } from './sandbox-provider-factory.js'
import { openDatabase, pruneAuditLog } from './database.js'
import { ensureServiceToken } from './auth-context.js'
import { MarketplaceClient } from './marketplace-client.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
loadEnv({ path: path.join(__dirname, '../.env') })
const catalogRoot = process.env.SKILLS_GIT_BASE?.trim() || null
const marketplaceUrl = process.env.SKILLS_MARKETPLACE_URL?.trim() || 'https://agentskillhub.dev'
if (!catalogRoot && !marketplaceUrl) {
  throw new Error('SKILLS_GIT_BASE or SKILLS_MARKETPLACE_URL is required')
}

const serviceToken = ensureServiceToken()

const ocCfg = readOpencodeConfig()
const sandboxProxyBaseUrl = (() => {
  const fromEnv = process.env.SANDBOX_PROXY_BASE_URL?.trim()
  if (fromEnv) return fromEnv
  if (!ocCfg) return null
  const marker = '/opencode'
  if (!ocCfg.baseUrl.endsWith(marker)) return null
  return ocCfg.baseUrl.slice(0, -marker.length)
})()

// ── Persistence: SQLite when DB_PATH is set, else legacy JSON ──
const dbPath = process.env.DB_PATH?.trim()
const db = dbPath ? openDatabase(dbPath) : null

let store: SessionStore | SqliteSessionStore
let mcp: McpRegistry | SqliteMcpRegistry

if (db) {
  store = new SqliteSessionStore(db)
  mcp = new SqliteMcpRegistry(db)
  console.log(`[db] SQLite persistence: ${dbPath}`)

  // Periodic audit log pruning (every 6 hours)
  setInterval(() => {
    try {
      const pruned = pruneAuditLog(db)
      if (pruned > 0) console.log(`[db] pruned ${pruned} expired audit log entries`)
    } catch (e) {
      console.warn('[db] audit prune error', e)
    }
  }, 6 * 3600_000)
} else {
  const defaultPersist = ocCfg ? path.join(__dirname, '../data/agent-sessions.json') : undefined
  const persistPath = process.env.AGENT_SESSION_STORE_JSON?.trim() || defaultPersist
  store = new SessionStore(persistPath)
  mcp = new McpRegistry()
}
await store.hydrate()

// ── Sandbox provider (P0 §4): factory-based selection ──
const provider = createSandboxProvider()
const sandboxPersist = dbPath
  ? undefined
  : (process.env.AGENT_SESSION_STORE_JSON?.trim() || (ocCfg ? path.join(__dirname, '../data/sandbox-bindings.json') : undefined))
const sandboxManager = new SandboxManager({ persistPath: sandboxPersist, provider })
await sandboxManager.hydrate()
store.setSandboxManager(sandboxManager)

// EventBus: swap InMemoryEventBus for RedisEventBus/NatsEventBus when scaling horizontally.
const eventBus = new InMemoryEventBus()
const hub = new SessionSseHub(eventBus)
const sseBridge = ocCfg ? new OpencodeSseBridge(ocCfg, hub) : null
sseBridge?.start()

const marketplace = marketplaceUrl ? new MarketplaceClient(marketplaceUrl) : null
const skills = new SkillsService(
  new SkillRegistry(),
  catalogRoot,
  ocCfg?.directory ?? null,
  marketplace,
  ocCfg,
  sandboxProxyBaseUrl,
  serviceToken,
)

// LLM Gateway: swap OpenCodeLlmGateway for DirectLlmGateway / RoutingLlmGateway when needed.
const llmGateway = new OpenCodeLlmGateway(ocCfg)

const app = createApp(store, hub, skills, mcp, sseBridge, {
  selfBaseUrl: `http://localhost:${Number(process.env.PORT) || 3000}`,
}, sandboxManager, db ?? undefined, llmGateway)

if (ocCfg) {
  const ocHost = new URL(ocCfg.baseUrl).hostname
  const publicPatterns = /^(?!127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost$)/
  if (publicPatterns.test(ocHost)) {
    console.warn(
      `[security] OPENCODE_BASE_URL (${ocCfg.baseUrl}) resolves to a potentially public address. ` +
        'Ensure network policy restricts browser-direct access to OpenCode; only this API should reach it.',
    )
  }
}

const port = Number(process.env.PORT) || 3000
serve({ fetch: app.fetch, port }, (info) => {
  const ocUrl = process.env.OPENCODE_BASE_URL?.trim()
  const ocDir = process.env.OPENCODE_DIRECTORY?.trim()
  console.log(`api listening on http://localhost:${info.port}`)
  console.log(`sandbox provider: ${currentProviderType()}`)
  console.log(`persistence: ${db ? `sqlite (${dbPath})` : 'json/memory'}`)
  console.log(`skills catalog: ${catalogRoot ?? '(none)'}`)
  console.log(`skills marketplace: ${marketplaceUrl || '(disabled)'}`)
  console.log(`cors origins: ${process.env.CORS_ALLOWED_ORIGINS?.trim() || '(default: localhost:5173)'}`)
  if (ocUrl && ocDir) {
    console.log(`opencode proxy: ${ocUrl} (directory: ${ocDir})`)
    console.log(`opencode SSE bridge: ${sseBridge ? 'active' : 'disabled'}`)
  } else {
    console.log('opencode proxy: required (set OPENCODE_BASE_URL + OPENCODE_DIRECTORY)')
  }
  console.log(`sandbox proxy: ${sandboxProxyBaseUrl ?? '(disabled)'}`)
})
