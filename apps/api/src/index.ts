import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { SessionStore } from './store.js'
import { SessionSseHub } from './hub.js'

const store = new SessionStore()
const hub = new SessionSseHub()
const app = createApp(store, hub)

const port = Number(process.env.PORT) || 3000
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`api listening on http://localhost:${info.port}`)
})
