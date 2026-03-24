import type { OpencodeClientConfig } from './opencode-client.js'
import { opencodeJson, opencodePostEmpty } from './opencode-client.js'

export type McpServerRow = { id: string; name: string; url: string; created_at: string; opencode_status?: string }

type OcMcpEntry = { type?: string; url?: string }

function remoteUrl(entry: unknown): string {
  if (!entry || typeof entry !== 'object') return ''
  const o = entry as OcMcpEntry
  return o.type === 'remote' && typeof o.url === 'string' ? o.url : ''
}

/** Merge OpenCode /config mcp section with /mcp status map */
export async function opencodeMcpListServers(cfg: OpencodeClientConfig): Promise<McpServerRow[]> {
  const [conf, status] = await Promise.all([
    opencodeJson<Record<string, unknown>>(cfg, 'GET', '/config'),
    opencodeJson<Record<string, { status?: string }>>(cfg, 'GET', '/mcp'),
  ])
  const mcp = (conf.mcp ?? {}) as Record<string, unknown>
  const now = new Date().toISOString()
  const out: McpServerRow[] = []
  for (const name of Object.keys(mcp)) {
    const url = remoteUrl(mcp[name])
    if (!url) continue
    const st = status[name]?.status
    out.push({
      id: name,
      name,
      url,
      created_at: now,
      opencode_status: st,
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function opencodeMcpAddRemote(cfg: OpencodeClientConfig, name: string, url: string): Promise<void> {
  await opencodeJson(cfg, 'POST', '/mcp', {
    name,
    config: {
      type: 'remote',
      url,
      oauth: false,
    },
  })
}

export async function opencodeMcpDisconnect(cfg: OpencodeClientConfig, name: string): Promise<void> {
  await opencodePostEmpty(cfg, `/mcp/${encodeURIComponent(name)}/disconnect`)
}
