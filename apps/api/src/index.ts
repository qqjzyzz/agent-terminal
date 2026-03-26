import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { config as loadEnv } from 'dotenv'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import { McpRegistry } from './mcp-registry.js'
import { readOpencodeConfig } from './opencode-client.js'
import { OpencodeSseBridge } from './opencode-sse-bridge.js'
import { SandboxManager } from './sandbox-binding.js'
import { ensureServiceToken } from './auth-context.js'
import { MarketplaceClient } from './marketplace-client.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
loadEnv({ path: path.join(__dirname, '../.env') })
const catalogRoot = process.env.SKILLS_GIT_BASE?.trim() || null
const marketplaceUrl = process.env.SKILLS_MARKETPLACE_URL?.trim() || 'https://agentskillhub.dev'
if (!catalogRoot && !marketplaceUrl) {
  throw new Error('SKILLS_GIT_BASE or SKILLS_MARKETPLACE_URL is required')
}

ensureServiceToken()

const ocCfg = readOpencodeConfig()
const defaultPersist = ocCfg ? path.join(__dirname, '../data/agent-sessions.json') : undefined
const persistPath = process.env.AGENT_SESSION_STORE_JSON?.trim() || defaultPersist

const store = new SessionStore(persistPath)
await store.hydrate()

const sandboxPersist = persistPath
  ? persistPath.replace(/agent-sessions\.json$/, 'sandbox-bindings.json')
  : undefined
const sandboxManager = new SandboxManager({ persistPath: sandboxPersist })
await sandboxManager.hydrate()
store.setSandboxManager(sandboxManager)

const hub = new SessionSseHub()
const sseBridge = ocCfg ? new OpencodeSseBridge(ocCfg, hub) : null
sseBridge?.start()

const marketplace = marketplaceUrl ? new MarketplaceClient(marketplaceUrl) : null
const skills = new SkillsService(new SkillRegistry(), catalogRoot, ocCfg?.directory ?? null, marketplace, ocCfg)
const mcp = new McpRegistry()
const app = createApp(store, hub, skills, mcp, sseBridge, {
  selfBaseUrl: `http://localhost:${Number(process.env.PORT) || 3000}`,
}, sandboxManager)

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
  console.log(`skills catalog: ${catalogRoot ?? '(none)'}`)
  console.log(`skills marketplace: ${marketplaceUrl || '(disabled)'}`)
  console.log(`cors origins: ${process.env.CORS_ALLOWED_ORIGINS?.trim() || '(default: localhost:5173)'}`)
  if (ocUrl && ocDir) {
    console.log(`opencode proxy: ${ocUrl} (directory: ${ocDir})`)
    console.log(`opencode SSE bridge: ${sseBridge ? 'active' : 'disabled'}`)
    if (persistPath) console.log(`session metadata persist: ${persistPath}`)
  } else {
    console.log('opencode proxy: required (set OPENCODE_BASE_URL + OPENCODE_DIRECTORY)')
  }
})
