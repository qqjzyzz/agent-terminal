import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'
import { SkillRegistry } from './skill-registry.js'
import { SkillsService } from './skills-service.js'
import { McpRegistry } from './mcp-registry.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogRoot = process.env.SKILLS_LOCAL_CATALOG ?? path.join(__dirname, '../fixtures/skills-catalog')

const store = new SessionStore()
const hub = new SessionSseHub()
const skills = new SkillsService(new SkillRegistry(), catalogRoot)
const mcp = new McpRegistry()
const app = createApp(store, hub, skills, mcp)

const port = Number(process.env.PORT) || 3000
serve({ fetch: app.fetch, port }, (info) => {
  const ocUrl = process.env.OPENCODE_BASE_URL?.trim()
  const ocDir = process.env.OPENCODE_DIRECTORY?.trim()
  console.log(`api listening on http://localhost:${info.port}`)
  console.log(`skills catalog (mock): ${catalogRoot}`)
  if (ocUrl && ocDir) console.log(`opencode proxy: ${ocUrl} (directory: ${ocDir})`)
  else console.log('opencode proxy: off (set OPENCODE_BASE_URL + OPENCODE_DIRECTORY to enable)')
})
