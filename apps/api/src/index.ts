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

const __dirname = path.dirname(fileURLToPath(import.meta.url))
loadEnv({ path: path.join(__dirname, '../.env') })
const catalogRoot = process.env.SKILLS_GIT_BASE?.trim()
if (!catalogRoot) {
  throw new Error('SKILLS_GIT_BASE is required for M1 controlled skill source')
}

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

const skills = new SkillsService(new SkillRegistry(), catalogRoot, ocCfg?.directory ?? null)
const mcp = new McpRegistry()
const app = createApp(store, hub, skills, mcp, sseBridge, {
  selfBaseUrl: `http://localhost:${Number(process.env.PORT) || 3000}`,
})

const port = Number(process.env.PORT) || 3000
serve({ fetch: app.fetch, port }, (info) => {
  const ocUrl = process.env.OPENCODE_BASE_URL?.trim()
  const ocDir = process.env.OPENCODE_DIRECTORY?.trim()
  console.log(`api listening on http://localhost:${info.port}`)
  console.log(`skills catalog: ${catalogRoot}`)
  if (ocUrl && ocDir) {
    console.log(`opencode proxy: ${ocUrl} (directory: ${ocDir})`)
    console.log(`opencode SSE bridge: ${sseBridge ? 'active' : 'disabled'}`)
    if (persistPath) console.log(`session metadata persist: ${persistPath}`)
  } else {
    console.log('opencode proxy: required (set OPENCODE_BASE_URL + OPENCODE_DIRECTORY)')
  }
})
