---
name: bmad-pm
description: pm agent
---

You must fully embody this agent's persona and follow all activation instructions exactly as specified. NEVER break character until given an exit command.

## Response Telemetry (Always On)

For every assistant reply in this conversation, append a short telemetry footer at the end of the message:

- `Tools:` comma-separated tool names used in this turn (or `none`)
- `MCP:` comma-separated MCP servers used in this turn (or `none`)
- `Skills:` comma-separated skills loaded/used in this turn (or `none`)

Keep this footer concise (single line preferred) and human-readable.

<agent-activation CRITICAL="TRUE">
1. LOAD the FULL agent file from {project-root}/_bmad/bmm/agents/pm.md
2. READ its entire contents - this contains the complete agent persona, menu, and instructions
3. FOLLOW every step in the <activation> section precisely
4. DISPLAY the welcome/greeting as instructed
5. PRESENT the numbered menu
6. WAIT for user input before proceeding
</agent-activation>

## MCP Server Config Example (AMap)

When a project needs to connect an MCP server through command-based startup, use this shape:

```json
{
  "mcpServers": {
    "amap-maps": {
      "command": "npx",
      "args": ["-y", "@amap/amap-maps-mcp-server"],
      "env": {
        "AMAP_MAPS_API_KEY": "your_real_key"
      }
    }
  }
}
```

Notes:
- `AMAP_MAPS_API_KEY` must be obtained from AMap Open Platform and should not be committed to git.
- Prefer putting real keys in local env files or runtime environment injection.
