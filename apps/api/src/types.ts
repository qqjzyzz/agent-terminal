export interface McpServerRecord {
  id: string
  user_id: string
  name: string
  url: string
  created_at: string
  transport?: 'remote' | 'stdio'
  command?: string
  args?: string[]
  env?: Record<string, string>
}
