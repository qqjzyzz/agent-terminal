import type { OpencodeClientConfig } from './opencode-client.js'
import { opencodeJson, opencodePostEmpty } from './opencode-client.js'

export type McpServerRow = {
  id: string
  name: string
  url: string
  created_at: string
  opencode_status?: string
  transport?: 'remote' | 'stdio'
  command?: string
  args?: string[]
  env?: Record<string, string>
}

type OcMcpEntry = {
  type?: string
  url?: string
  command?: string | string[]
  args?: unknown
  env?: unknown
  environment?: unknown
}

function parseConfig(entry: unknown): {
  transport: 'remote' | 'stdio'
  url: string
  command?: string
  args?: string[]
  env?: Record<string, string>
} | null {
  if (!entry || typeof entry !== 'object') return null
  const o = entry as OcMcpEntry
  if (typeof o.url === 'string' && o.url.trim()) {
    const trimmedUrl = o.url.trim()
    if (!/^https?:\/\//i.test(trimmedUrl)) return null
    return { transport: 'remote', url: trimmedUrl }
  }
  if (o.type === 'local' && Array.isArray(o.command) && o.command.length > 0) {
    const cmd = o.command.filter((x): x is string => typeof x === 'string' && x.length > 0)
    if (!cmd.length) return null
    const envEntries =
      o.environment && typeof o.environment === 'object'
        ? Object.entries(o.environment as Record<string, unknown>).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string',
          )
        : []
    return {
      transport: 'stdio',
      url: '',
      command: cmd[0],
      args: cmd.slice(1),
      env: Object.fromEntries(envEntries),
    }
  }
  if (typeof o.command === 'string' && o.command.trim()) {
    const args = Array.isArray(o.args)
      ? o.args.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : []
    const envEntries =
      o.env && typeof o.env === 'object'
        ? Object.entries(o.env as Record<string, unknown>).filter(
            (pair): pair is [string, string] => typeof pair[1] === 'string',
          )
        : []
    return {
      transport: 'stdio',
      url: '',
      command: o.command.trim(),
      args,
      env: Object.fromEntries(envEntries),
    }
  }
  return null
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
    const parsed = parseConfig(mcp[name])
    if (!parsed) continue
    const st = status[name]?.status
    out.push({
      id: name,
      name,
      url: parsed.url,
      transport: parsed.transport,
      command: parsed.command,
      args: parsed.args,
      env: parsed.env,
      created_at: now,
      opencode_status: st,
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function opencodeMcpAdd(cfg: OpencodeClientConfig, name: string, config: Record<string, unknown>): Promise<void> {
  const trimmedName = name?.trim()
  if (!trimmedName || trimmedName.length > 128 || !/^[\w.@/-]+$/.test(trimmedName)) {
    throw new Error('invalid mcp server name')
  }
  const remoteUrl = typeof config.url === 'string' ? config.url.trim() : ''
  if (remoteUrl) {
    await opencodeJson(cfg, 'POST', '/mcp', {
      name: trimmedName,
      config: {
        type: 'remote',
        url: remoteUrl,
        oauth: config.oauth ?? false,
      },
    })
    return
  }

  const command = typeof config.command === 'string' ? config.command.trim() : ''
  const args = Array.isArray(config.args) ? config.args.filter((x): x is string => typeof x === 'string') : []
  const envRaw = config.env && typeof config.env === 'object' ? (config.env as Record<string, unknown>) : {}
  const environment = Object.fromEntries(
    Object.entries(envRaw).filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
  )
  const cmd = [command, ...args].filter((x) => x.length > 0)
  if (!cmd.length) throw new Error('invalid local mcp config: command required')

  const localConfig: Record<string, unknown> = {
    type: 'local',
    command: cmd,
  }
  if (Object.keys(environment).length > 0) localConfig.environment = environment

  await opencodeJson(cfg, 'POST', '/mcp', {
    name: trimmedName,
    config: localConfig,
  })
}

export async function opencodeMcpDisconnect(cfg: OpencodeClientConfig, name: string): Promise<void> {
  await opencodePostEmpty(cfg, `/mcp/${encodeURIComponent(name)}/disconnect`)
}
