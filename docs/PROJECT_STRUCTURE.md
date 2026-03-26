# 仓库目录说明（agent-terminal）

## 产品代码（主交付）

| 路径 | 说明 |
|------|------|
| `apps/web` | React + Vite 前端 |
| `apps/api` | Hono API |
| `scripts/` | 根目录开发辅助脚本（如多进程 dev） |

## 文档与契约

| 路径 | 说明 |
|------|------|
| `docs/project/` | 开发说明、TODO、验收对照 |
| `docs/api/` | OpenAPI 等接口契约 |
| `assets/` | 架构图导出与示意图片（含 `diagrams/stru.jpg`） |

## AI 辅助 / 方法论（非构建依赖）

| 路径 | 说明 |
|------|------|
| `_bmad/` | BMad 运行时配置、agent 与 workflow（安装器默认落地路径） |
| `.cursor/skills/` | Cursor Agent Skills（含 BMAD 工作流副本） |
| `.claude/skills/` | Claude Code 同步的技能 |
| `vendor/BMAD-METHOD/` | BMAD 上游完整仓库（本地参考/贡献时可在此目录操作） |
| `vendor/opencode-dev/` | OpenCode 上游 monorepo 副本（本地对照实现；**非** npm workspace 成员） |

**Superpowers** 等全局技能若安装在 `~/.agents/skills/`，不在本仓库内；与 Cursor/Claude 技能并存即可。

## 配置与本地数据

| 路径 | 说明 |
|------|------|
| `.opencode/` | OpenCode CLI 本地配置示例 |
| `apps/api/data/` | API 运行时 JSON 数据（按实现而定） |
