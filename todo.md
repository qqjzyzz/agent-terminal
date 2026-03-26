# Agent Terminal — 待实施清单

> 对照 `docs/project/agent-terminal-development.md` v0.2.1 §10.2 最终验收清单与仓库根目录 `stru.jpg` 架构基线。  
> **进度巡检：** 2026-03-26（PM 视角，与仓库 `apps/api` + `apps/proxy` + `apps/web` 当前实现对齐）  
> **测试基线（验证）：** 仓库根目录执行 `npm run test` → **138 passed · 1 skipped · 0 failed**（14 测试文件；`app.real-llm.test.ts` 默认 skip）  
> 状态标记：`[ ]` 未开始 · `[~]` 部分完成 / 待硬化

---

## 最终结果导向 — 执行摘要

| 交付主线（§10.1） | 当前状态 | 主要缺口 |
|------------------|----------|----------|
| **技能链路**（目录 → 安装/同步 → 沙箱 `.claude/skills` + `AGENTS.md`） | **[x] 闭环** | Bun Proxy `:8080` `/skill/*` HTTP 上传已实现；本地目录 + Marketplace + Proxy 三通道可用 |
| **治理与运维**（权限、审计、回收、多实例） | **[~] 大部分达标** | 审计已结构化落盘（SQLite `audit_log`）；MCP 已持久化；管理端点已鉴权；无 `deploy/`；`SessionSseHub` 单进程 |

**§10.2 最终验收清单（镜像）**

- [x] 分层与命名与架构图一致；Bun Proxy 层已实现（`apps/proxy/`）。
- [x] 技能安装/同步/卸载与 `AGENTS.md` 在**单工作区**模型下可用；经 Proxy HTTP 上传已实现。
- [x] 安全达标；审计结构化落盘（SQLite `audit_log`），日志留存 `LOG_RETENTION_DAYS` 可配。
- [~] **对外 HTTP 创建会话**仅走 OpenCode（`POST /api/v1/sessions` → `createOcSession`）；`createSession`（`message_source: memory`）仍保留在 `SessionStore` / `SqliteSessionStore`（测试与存储层 API 一致），与「生产对话走 OpenCode」叙事需文档化或收敛为测试专用。

---

## PM 建议：下一轮交付优先级（2026-03-26）

> 在 P0/P1 已闭环前提下，按**可验收交付**与**风险暴露面**排序。

1. **P2 §10** — 增加 `deploy/`（Compose + API/Web/Proxy 镜像或文档化启动顺序）、并为 **API 进程**补充独立就绪探针（当前 **`apps/proxy`** 已有 `GET /health`**；**`apps/api` 根路径无 `/health` `/healthz`**，不利于编排探活）。
2. **叙事收口** — 明确 `createSession(memory)` 的用途（仅测试 / 内部）或删除并调整 `SqliteSessionStore` 测试策略，消除与「无 mock 对话链」的歧义。
3. **P2 §12** — 前端 Vitest + 一条主路径 E2E + CI 固定 `npm run test`，并对 `REAL_LLM_E2E` 在 staging 策略化启用。
4. **P2 §9 / §11** — 前端重构与 `packages/shared/` 按团队痛点并行或先后排期。

---

## 基于 `stru.jpg` 的节点核对（本次巡检）

> 判定规则：按架构图中的“方块节点”逐项核对代码实现与运行路径，仅保留未完成与部分完成项。

### Sandbox Layer（Docker/MicroVM 目标态）

- [x] `.claude/skills/` 与 `AGENTS.md` 同步机制已实现（API 进程写盘 + Proxy HTTP 上传）
- [x] OpenCode Server `:4096` 已接入（通过 `OPENCODE_BASE_URL` 访问）
- [x] 独立 Bun Proxy `:8080`（CORS/转发/`/skill/*`/`/opencode/*`）已实现；**`GET /health` 在 Proxy**
- [~] 工具执行（Bash/文件/MCP）能力依赖 OpenCode，业务侧仅完成权限协商与事件编排
- [~] SSE 事件流主干已实现，但仍为单进程 Hub（未水平扩展）

### External Services

- [~] Prompt Engine / LLM Gateway 依赖 OpenCode 外部模型路由，项目内无独立网关实现
- [ ] Stargate 对接未实现（保持可选项）

---

## P0 — 阻塞验收（剩余）

### 4. 用户-沙箱编排

- [x] **每用户独立 MicroVM/容器** — `DockerSandboxProvider` 实现 Docker per-user 容器编排；`sandbox-provider-factory.ts` 提供工厂模式支持 `SANDBOX_PROVIDER=docker|default`；支持自定义 Provider 注册

> 参考：§4.2、§6.1、§6.2

---

## P1 — 核心补齐

### 5. Bun Proxy 沙箱层

- [x] **Bun Proxy (:8080) 已实现** — `apps/proxy/` 独立 Hono 应用，支持 Bun 运行时（Node 回退）
- [x] CORS 中间件、Service Token 鉴权、`/health` 探针
- [x] `/skill/*` 路由：`/skill/list`、`/skill/upload`（HTTP POST JSON）、`/skill/:ref` GET/DELETE
- [x] `/opencode/*` 反向代理转发至 OpenCode :4096

> 参考：§4.3、§2.2

### 7. 会话与数据持久化

- [x] **SQLite 选型** — `better-sqlite3`（WAL 模式、外键约束）
- [x] `database.ts` — 自动迁移、5 版本 schema（sessions/messages/sandbox_bindings/mcp_servers/audit_log）
- [x] `SqliteSessionStore` — Session/Message 关系型存储 + 审计字段；`DB_PATH` 环境变量启用
- [x] 日志留存 `LOG_RETENTION_DAYS`（默认 90 天），每 6h 自动清理 `audit_log`
- [x] 向后兼容：不设 `DB_PATH` 时仍使用 JSON/内存模式

> 参考：§5.2、§6.1

### 8. MCP 注册持久化与鉴权

- [x] `SqliteMcpRegistry` — SQLite 持久化 MCP 服务器注册；`DB_PATH` 环境变量启用
- [x] 管理端点 `GET /api/v1/admin/mcp/servers`、`/admin/sandboxes`、`/admin/audit` — `isAdmin` 中间件（`X-Service-User: admin` + Service Token）
- [x] `GET /api/v1/mcp/consistency` — 沙箱侧 MCP 配置一致性校验（missing_local / missing_sandbox / url_mismatch）

> 参考：§7.4

---

## P2 — 交付完善

### 9. 前端重构

- [ ] 组件拆分、样式体系、loading/错误边界、虚拟滚动、响应式

### 10. 部署与运维

- [ ] `deploy/`、Compose、Dockerfile、K8s/Helm
- [ ] **API** 就绪探针：`GET /healthz`（或等价），与 **`apps/proxy` 已有 `/health`** 区分职责并在文档中写清探活策略

> 参考：§8

### 11. 共享类型层

- [ ] `packages/shared/` workspace 与前后端共享类型

> 参考：§8

### 12. 测试覆盖

- [~] `app.real-llm.test.ts` 需 `REAL_LLM_E2E=1`，CI 中策略化运行
- [ ] 前端单元测试
- [ ] E2E（Playwright / Cypress）
- [ ] CI 流水线固定执行测试

### 13. 审计日志落盘

- [ ] 结构化请求日志、`trace_id` 与沙箱侧关联、脱敏规则（当前响应已带 `trace_id`；全链路关联与脱敏策略仍待产品化）

> 参考：§5.2

### 14. 错误码表与 OpenAPI

- [ ] `code` 与 HTTP 对照表写入 OpenAPI 或独立文档
- [ ] 补登记 `POST /api/v1/agui`、`ALL /api/v1/copilotkit`

> 参考：§7.3

---

## P3 — 长期增强

### 15. 金融投顾场景增强

- [ ] 话术/风险提示、可解释性、人工复核（§4.4）

### 16. EventBus 水平扩展

- [ ] Redis / NATS 替代进程内 `SessionSseHub`

### 17. Stargate 对接（可选）

- [ ] 按内网规范

### 18. 运行时迁移

- [ ] Node + tsx → Bun：评估、基准、脚本与部署对齐文档 §2.1/§8

---

## 工程债务

| 项目 | 说明 |
|------|------|
| 无速率限制 | 缺 per-user / per-IP 限流 |
| 工作区与基线 | 大量未跟踪文件时，先固化产品代码提交基线 |
| `mock-agent.ts` | 当前仓库内 **无 TS/TSX 引用**（可删除或移至 `fixtures/`） |
| `createSession`（memory） | 未用于 `POST /api/v1/sessions`；与「全链路 OpenCode」表述易混淆 — 建议文档化、deprecated 或测试隔离 |
| 消息中的 `[perm]` 片段 | `apps/api/src/app.ts` 在 `POST .../messages` 中 **从用户正文 strip** `[perm]`（开发期便利）；若保留需产品说明，若上线应移除或改为显式调试开关 |
| OpenAPI 版本号 | 与实现同步 bump，纳入 CI 校验 |

---

## QA 待优化清单（2026-03-26）

> 测试基线：**138 passed · 1 skipped · 0 failed**（`npm run test`，monorepo 根目录）

| # | 严重度 | 问题描述 | 建议 |
|---|--------|---------|------|
| 1 | P2 | `app.real-llm.test.ts` 默认 skip — CI 缺少真实 OpenCode E2E 策略 | 配置 `REAL_LLM_E2E=1` + staging OpenCode 定期跑 |
| 2 | P2 | 前端零测试覆盖 | 引入 Vitest + @testing-library/react |
| 3 | P2 | E2E 测试缺失 | 至少覆盖「创建会话→发送消息→收到回复」主路径 |
| 4 | P3 | `/api/v1/copilotkit` 端点未被单元测试直接覆盖 | mock CopilotRuntime 后验证 handler |
| 5 | P3 | `session-persist.ts` 缺少独立持久化回环测试 | 补 temp file 写入→读取→验证 |
| 6 | P3 | `DefaultSandboxProvider` 文件系统操作未被测试 | 补 tmpdir 级集成测试 |
| 7 | P3 | `skills-service.ts` 缺少正路径集成测试 | mock SKILL.md 验证完整安装流 |
| 8 | P3 | CORS 无 OPTIONS 预检专项测试 | 补 OPTIONS 请求断言 |
| 9 | P3 | `createSession`（memory）仍存在于双 Store | 与 PM「叙事收口」项联动：测试专用或删除路径 |

---

## 修订记录

| 日期 | 说明 |
|------|------|
| 2026-03-26 | 初版：P0/P1/P2/P3 全量梳理 |
| 2026-03-26 | P0 §1/§2/§3 开发完成 + 硬化；P1 §6 韧性策略完成 |
| 2026-03-26 | **整理清档**：移除已完成且测试通过的 §1 CopilotKit/AG-UI、§2 流式 SSE、§3 身份认证、§6 韧性策略；精简执行摘要与工程债务；QA 报告仅保留待优化项 |
| 2026-03-26 | **P0 §4 + P1 §5/§7/§8 开发完成**：DockerSandboxProvider + 工厂模式；Bun Proxy :8080；SQLite 持久化（Session/Message/Binding/MCP/Audit）；管理端点鉴权；MCP 一致性校验；138 测试全通过 |
| 2026-03-26 | **PM 同步仓库**：统一测试数字与验证命令；区分 Proxy `/health` 与 API 缺省探针；修正 `createSession` / `[perm]` / `mock-agent` 与代码一致；新增「下一轮交付优先级」 |
