# Agent Terminal

基于 **OpenCode** 链路的智能体终端：Monorepo 内含 Web 控制台、API 与沙箱代理。前端使用 **React 19 + Vite**（fetch + EventSource/SSE），API 使用 **Hono 4**（Node + `tsx` + better-sqlite3），Proxy 使用 **Hono**（Bun）。

## 仓库结构

| 路径 | 说明 |
|------|------|
| `apps/web` | 前端 SPA（React 19 + Vite 6） |
| `apps/api` | HTTP / SSE 后端（Hono + Node + SQLite） |
| `apps/proxy` | 沙箱网关（Bun Proxy, :8080 — CORS / 转发 / 技能上传） |
| `scripts/` | 根目录开发辅助脚本 |
| `docs/` | 开发文档与 OpenAPI 契约 |
| `assets/` | 架构图等资源 |

更细的目录约定见 [`docs/PROJECT_STRUCTURE.md`](docs/PROJECT_STRUCTURE.md)。

## 环境要求

- **Node.js**（建议当前 LTS）
- **npm**（workspace 根目录安装依赖）

## 快速开始

```bash
# 安装依赖（在仓库根目录）
npm install

# 参考示例配置环境变量（勿提交真实密钥）
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local   # 按需
```

### 开发

```bash
# 同时启动 API + Web（见根 package.json）
npm run dev
```

其他脚本：

| 命令 | 说明 |
|------|------|
| `npm run dev:api` | 仅 API |
| `npm run dev:web` | 仅前端 |
| `npm run dev:all` | 多进程 dev（见 `scripts/`） |
| `npm test` | API 单元测试 |
| `npm run test:all` | API + Web + Proxy 测试 |

## 接口契约

- OpenAPI：`docs/api/agent-terminal-openapi.yaml`

## 许可证

私有项目（`package.json` 中 `"private": true`）。如需开源再补充 LICENSE 文件。
