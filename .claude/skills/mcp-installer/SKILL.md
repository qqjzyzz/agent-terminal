---
name: mcp-installer
description: Install, list, and manage MCP servers via conversational commands. Use when the user wants to add, remove, or check MCP tool services.
category: tools
---

# MCP Server Installer

When the user asks to install, add, remove, or manage an MCP server, follow this skill.

## Trigger Conditions

Activate when the user's message matches any of:
- Asks to install/add/connect an MCP server or tool service
- Provides MCP configuration JSON (contains `mcpServers`, `command`, or MCP-related URLs)
- Asks to list, check status, disconnect, or remove an MCP server
- Mentions specific MCP packages (e.g. `@amap/amap-maps-mcp-server`, `@modelcontextprotocol/*`)

## Environment

OpenCode HTTP API runs locally. Determine the base URL:

```bash
OC_PORT="${OPENCODE_PORT:-4096}"
OC_BASE="http://localhost:${OC_PORT}"
OC_DIR="${OPENCODE_DIRECTORY:-/workspace}"
```

All `curl` calls MUST include:
```
-H "Content-Type: application/json"
-H "x-opencode-directory: ${OC_DIR}"
```

If basic auth is configured, also include:
```
-u "${OPENCODE_BASIC_USER}:${OPENCODE_BASIC_PASS}"
```

## Operations

### 1. Install — Remote URL

For MCP servers accessible via HTTP/SSE URL:

```bash
curl -sf -X POST "${OC_BASE}/mcp" \
  -H "Content-Type: application/json" \
  -H "x-opencode-directory: ${OC_DIR}" \
  -d '{
    "name": "<server-name>",
    "config": {
      "type": "remote",
      "url": "<server-url>",
      "oauth": false
    }
  }'
```

### 2. Install — Local (stdio / command)

For MCP servers that run as local processes (npx, node, python, etc.):

```bash
curl -sf -X POST "${OC_BASE}/mcp" \
  -H "Content-Type: application/json" \
  -H "x-opencode-directory: ${OC_DIR}" \
  -d '{
    "name": "<server-name>",
    "config": {
      "type": "local",
      "command": ["<executable>", "<arg1>", "<arg2>"],
      "environment": {
        "ENV_KEY": "env_value"
      }
    }
  }'
```

**CRITICAL**: The `command` field is an **array** — the executable and all arguments are elements.
For example, `npx -y @amap/amap-maps-mcp-server` becomes `["npx", "-y", "@amap/amap-maps-mcp-server"]`.

### 3. List servers and status

```bash
curl -sf "${OC_BASE}/mcp" -H "x-opencode-directory: ${OC_DIR}"
```

Returns `{ "<name>": { "status": "connected" | "disconnected" | ... } }`.

### 4. Disconnect a server

```bash
curl -sf -X POST "${OC_BASE}/mcp/<server-name>/disconnect" \
  -H "x-opencode-directory: ${OC_DIR}"
```

## Input Parsing

Users may provide MCP config in many forms. Normalize to `(name, type, url|command, environment)`:

| User input format | How to parse |
|---|---|
| `mcpServers` JSON wrapper: `{"mcpServers":{"name":{...}}}` | Extract the single key as `name`, inner object as config |
| Flat JSON: `{"name":"x","command":"npx","args":[...]}` | Map directly; merge `command`+`args` into command array |
| URL only: `https://mcp.example.com/sse` | Ask user for a name, set `type: "remote"` |
| Natural language: "install the AMap maps MCP" | Search for the package, infer config, confirm with user |
| Package name only: `@amap/amap-maps-mcp-server` | Infer `command: ["npx", "-y", "<package>"]`, ask for env vars |

## Execution Flow

1. **Parse** — Extract name, type (remote/local), connection info, and env vars from user message
2. **Validate** — Check required fields are present:
   - `name` is required (no spaces, lowercase recommended)
   - Remote: `url` is required
   - Local: `command` array must have at least one element
3. **Confirm missing info** — If API keys or env vars seem required but are missing, ask the user. Common patterns:
   - Package name contains `amap` → needs `AMAP_MAPS_API_KEY`
   - Package name contains `github` → may need `GITHUB_TOKEN`
   - Any `env` field with placeholder like `your_key_here` → ask user for real value
4. **Install** — Run the appropriate `curl` command (remote or local)
5. **Verify** — Wait 2 seconds, then call `GET /mcp` to check the server status
6. **Report** — Tell the user:
   - Success: server name + status (connected/connecting)
   - Failure: error message + suggestion (check API key, network, package name)

## Example Conversations

**User**: 帮我安装高德地图的 MCP 服务，配置如下：
```json
{"mcpServers":{"amap-maps":{"command":"npx","args":["-y","@amap/amap-maps-mcp-server"],"env":{"AMAP_MAPS_API_KEY":"abc123"}}}}
```

**Agent action**:
```bash
curl -sf -X POST "http://localhost:4096/mcp" \
  -H "Content-Type: application/json" \
  -H "x-opencode-directory: ${OPENCODE_DIRECTORY}" \
  -d '{"name":"amap-maps","config":{"type":"local","command":["npx","-y","@amap/amap-maps-mcp-server"],"environment":{"AMAP_MAPS_API_KEY":"abc123"}}}'
```

---

**User**: Install an MCP server at https://mcp.weather.io/sse

**Agent action**: Ask for a name → user says "weather" →
```bash
curl -sf -X POST "http://localhost:4096/mcp" \
  -H "Content-Type: application/json" \
  -H "x-opencode-directory: ${OPENCODE_DIRECTORY}" \
  -d '{"name":"weather","config":{"type":"remote","url":"https://mcp.weather.io/sse","oauth":false}}'
```

---

**User**: 查看当前已安装的 MCP 服务

**Agent action**:
```bash
curl -sf "http://localhost:4096/mcp" -H "x-opencode-directory: ${OPENCODE_DIRECTORY}"
```

## Error Handling

| Error | Cause | Action |
|---|---|---|
| `curl` returns non-zero / empty | OpenCode API unreachable | Check if OpenCode is running: `curl -sf http://localhost:4096/health` |
| Response contains `"error"` | Invalid config | Review the request body; common issues: empty command array, missing url |
| Status stays `disconnected` after install | Server failed to start | Check if the package exists (`npx -y <pkg> --help`), verify env vars are correct |
| `SQLITE_CONSTRAINT` in response | Duplicate name | The server already exists; ask user if they want to remove and re-add |

## Security Notes

- NEVER commit real API keys to files; use environment variables
- If a user provides an API key in chat, use it in the `environment` field of the curl command only — do not write it to disk
- Warn the user if their API key appears to be a placeholder or test value
