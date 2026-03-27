/**
 * Bun Proxy — sandbox gateway (:8080) (P1 §5).
 *
 * Sits between the App layer (Hono API :3000) and the Sandbox layer
 * (OpenCode :4096), providing:
 *   - CORS enforcement
 *   - Request forwarding to OpenCode
 *   - /skill/* routes for HTTP skill upload into the sandbox workspace
 *   - /health readiness probe
 *
 * Env vars:
 *   PROXY_PORT            — listen port (default 8080)
 *   OPENCODE_BASE_URL     — upstream OpenCode server (default http://127.0.0.1:4096)
 *   OPENCODE_DIRECTORY    — workspace root inside the sandbox
 *   CORS_ALLOWED_ORIGINS  — comma-separated origins (default http://localhost:3000)
 *   INTERNAL_SERVICE_TOKEN — shared secret for service-to-service auth
 *
 * Bun note: default HTTP idle timeout is 10s. OpenCode `/event` SSE can be quiet
 * longer than that; we disable per-request idle timeout for those proxied streams.
 */

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { join, dirname, basename } from 'node:path'
import { mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises'
import { timingSafeEqual } from 'node:crypto'

const app = new Hono()

function env(key: string, fallback: string): string {
  return (typeof Bun !== 'undefined' ? Bun.env[key] : process.env[key])?.trim() || fallback
}

const OPENCODE_BASE_URL = () => env('OPENCODE_BASE_URL', 'http://127.0.0.1:4096')
const OPENCODE_DIRECTORY = () => env('OPENCODE_DIRECTORY', '/tmp/sandbox')
const SERVICE_TOKEN = () => env('INTERNAL_SERVICE_TOKEN', '')
const REQUIRE_SERVICE_TOKEN = () => {
  const fallback = process.env.NODE_ENV === 'test' ? 'false' : 'true'
  const raw = env('PROXY_REQUIRE_SERVICE_TOKEN', fallback).toLowerCase()
  return raw === '1' || raw === 'true'
}

/** Strip path traversal and restrict to safe directory names. */
function sanitizeSkillRef(raw: string | undefined): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const safe = basename(trimmed)
  if (!safe || safe === '.' || safe === '..' || safe !== trimmed) return null
  if (!/^[a-zA-Z0-9._-]+$/.test(safe)) return null
  return safe
}

function sanitizePathSegments(rawPath: string): string[] | null {
  const parts = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) return null
  const safeParts: string[] = []
  for (const part of parts) {
    if (part === '.' || part === '..') return null
    const safe = part.replace(/[^a-zA-Z0-9._-]/g, '_')
    if (!safe) return null
    safeParts.push(safe)
  }
  return safeParts
}

function corsOrigins(): string[] {
  const raw = env('CORS_ALLOWED_ORIGINS', 'http://localhost:3000,http://127.0.0.1:3000')
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

app.use(
  '/*',
  cors({
    origin: corsOrigins(),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Service-Token', 'X-Service-User'],
    exposeHeaders: ['X-Trace-Id'],
  }),
)

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

app.use('/*', async (c, next) => {
  const token = c.req.header('X-Service-Token')
  const expected = SERVICE_TOKEN()
  if (REQUIRE_SERVICE_TOKEN() && !expected) {
    return c.json({ code: 'MISCONFIGURED', message: 'INTERNAL_SERVICE_TOKEN is required' }, 503)
  }
  if (expected && (!token || !constantTimeEqual(token, expected))) {
    return c.json({ code: 'UNAUTHORIZED', message: 'invalid service token' }, 401)
  }
  await next()
})

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    upstream: OPENCODE_BASE_URL(),
    workspace: OPENCODE_DIRECTORY(),
    ts: Date.now(),
  })
})

// ── Skill upload routes (/skill/*) ──

app.get('/skill/list', async (c) => {
  const skillsDir = join(OPENCODE_DIRECTORY(), '.claude/skills')
  try {
    const entries = await readdir(skillsDir, { withFileTypes: true })
    const skills: { name: string; has_skill_md: boolean }[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const mdPath = join(skillsDir, ent.name, 'SKILL.md')
      const hasMd = await stat(mdPath).then(() => true).catch(() => false)
      skills.push({ name: ent.name, has_skill_md: hasMd })
    }
    return c.json({ skills })
  } catch {
    return c.json({ skills: [] })
  }
})

app.post('/skill/upload', async (c) => {
  let body: { skill_ref: string; files: Record<string, string> }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ code: 'INVALID_BODY', message: 'invalid json' }, 400)
  }

  const rawRef = body.skill_ref?.trim()
  if (!rawRef) return c.json({ code: 'INVALID_BODY', message: 'skill_ref required' }, 400)
  if (!body.files || typeof body.files !== 'object') {
    return c.json({ code: 'INVALID_BODY', message: 'files object required' }, 400)
  }

  const ref = sanitizeSkillRef(rawRef)
  if (!ref) return c.json({ code: 'INVALID_BODY', message: 'skill_ref contains invalid characters' }, 400)

  const destDir = join(OPENCODE_DIRECTORY(), '.claude/skills', ref)
  await mkdir(destDir, { recursive: true })

  const written: string[] = []
  for (const [filename, content] of Object.entries(body.files)) {
    if (typeof content !== 'string') continue
    const safeParts = sanitizePathSegments(filename)
    if (!safeParts) continue
    const filePath = join(destDir, ...safeParts)
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(filePath, content, 'utf8')
    written.push(safeParts.join('/'))
  }

  return c.json({ ok: true, skill_ref: ref, files_written: written }, 201)
})

app.delete('/skill/:ref', async (c) => {
  const ref = sanitizeSkillRef(c.req.param('ref'))
  if (!ref) return c.json({ code: 'INVALID_BODY', message: 'skill ref required or contains invalid characters' }, 400)

  const dir = join(OPENCODE_DIRECTORY(), '.claude/skills', ref)
  try {
    await rm(dir, { recursive: true, force: true })
    return c.json({ ok: true, removed: ref })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return c.json({ code: 'DELETE_FAILED', message: msg }, 500)
  }
})

app.get('/skill/agents-md', async (c) => {
  const file = join(OPENCODE_DIRECTORY(), 'AGENTS.md')
  try {
    const content = await readFile(file, 'utf8')
    return c.json({ content })
  } catch {
    return c.json({ content: '' })
  }
})

app.put('/skill/agents-md', async (c) => {
  let body: { content?: unknown }
  try {
    body = await c.req.json()
  } catch {
    return c.json({ code: 'INVALID_BODY', message: 'invalid json' }, 400)
  }
  if (typeof body.content !== 'string') {
    return c.json({ code: 'INVALID_BODY', message: 'content string required' }, 400)
  }
  const file = join(OPENCODE_DIRECTORY(), 'AGENTS.md')
  try {
    await writeFile(file, body.content, 'utf8')
    return c.json({ ok: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return c.json({ code: 'WRITE_FAILED', message: msg }, 500)
  }
})

app.get('/skill/:ref', async (c) => {
  const ref = sanitizeSkillRef(c.req.param('ref'))
  if (!ref) return c.json({ code: 'INVALID_BODY', message: 'skill ref required or contains invalid characters' }, 400)

  const mdPath = join(OPENCODE_DIRECTORY(), '.claude/skills', ref, 'SKILL.md')
  try {
    const content = await readFile(mdPath, 'utf8')
    return c.json({ skill_ref: ref, skill_md: content })
  } catch {
    return c.json({ code: 'NOT_FOUND', message: 'SKILL.md not found' }, 404)
  }
})

// ── Proxy forwarding to OpenCode ──

app.all('/opencode/*', async (c) => {
  const upstreamPath = c.req.path.replace(/^\/opencode/, '')
  const upstream = `${OPENCODE_BASE_URL()}${upstreamPath}`

  const headers = new Headers()
  headers.set('x-opencode-directory', OPENCODE_DIRECTORY())
  const ct = c.req.header('Content-Type')
  if (ct) headers.set('Content-Type', ct)
  const auth = c.req.header('Authorization')
  if (auth) headers.set('Authorization', auth)

  try {
    const upstreamRes = await fetch(upstream, {
      method: c.req.method,
      headers,
      body: ['GET', 'HEAD'].includes(c.req.method) ? undefined : await c.req.arrayBuffer(),
      signal: AbortSignal.timeout(30_000),
    })

    const resHeaders = new Headers()
    upstreamRes.headers.forEach((v, k) => resHeaders.set(k, v))
    resHeaders.set('X-Proxied-By', 'bun-proxy')

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: resHeaders,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return c.json({ code: 'UPSTREAM_ERROR', message: msg }, 502)
  }
})

export { app }

/** OpenCode SSE and similar long-lived streams must not hit Bun's default 10s idle close. */
function isLikelySseProxyRequest(req: Request): boolean {
  const url = new URL(req.url)
  const path = url.pathname
  if (path.includes('/event')) return true
  const accept = req.headers.get('accept')?.toLowerCase() ?? ''
  return accept.includes('text/event-stream')
}

// ── Start (only when executed directly, not when imported for testing) ──

const isMainModule =
  typeof Bun !== 'undefined' ||
  (typeof process !== 'undefined' && process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/')))

if (isMainModule) {
  const port = Number(env('PROXY_PORT', '8080'))
  if (typeof Bun !== 'undefined') {
    const server = Bun.serve({
      port,
      fetch(req, srv) {
        if (isLikelySseProxyRequest(req)) {
          srv.timeout(req, 0)
        }
        return app.fetch(req)
      },
    })
    console.log(`[bun-proxy] listening on http://localhost:${server.port}`)
    console.log(`[bun-proxy] upstream: ${OPENCODE_BASE_URL()}`)
    console.log(`[bun-proxy] workspace: ${OPENCODE_DIRECTORY()}`)
  } else {
    const { serve } = await import('@hono/node-server')
    serve({ fetch: app.fetch, port }, (info) => {
      console.log(`[proxy] listening on http://localhost:${info.port} (node fallback)`)
    })
  }
}
