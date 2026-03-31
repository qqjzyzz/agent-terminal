# Agent Terminal 开发文档

**产品定位：** 内部金融投顾平台的智能终端（对话式 Agent + 可扩展技能与工具）  
**技术主线：** React 19 + Vite（fetch + EventSource/SSE）→ Hono + Node API（@hono/node-server, :3000）→ OpenCode 沙箱（Docker / MicroVM）  
**文档版本：** 0.3.0  
**状态：** 以 `assets/diagrams/stru.jpg` 为标准架构基线推进实现（禁用 mock/fixtures）；

## 目录

1. [背景与目标](#1-背景与目标)  
2. [系统架构概览](#2-系统架构概览)  
3. [关键架构决策（摘要）](#3-关键架构决策摘要)  
4. [功能需求](#4-功能需求)  
5. [非功能需求](#5-非功能需求)  
6. [数据与标识模型](#6-数据与标识模型)  
7. [API 设计草案](#7-api-设计草案)  
8. [模块与仓库结构建议](#8-模块与仓库结构建议)  
9. [环境与配置](#9-环境与配置)  
10. [交付主线与最终验收](#10-交付主线与最终验收)  
11. [风险与依赖](#11-风险与依赖)  
12. [文档维护](#12-文档维护)  
- [附录 A：名词对照](#附录-a名词对照)  
- [附录 B：修订记录](#附录-b修订记录)

---

## 1. 背景与目标

### 1.1 背景

投顾业务需要统一入口：顾问在受控环境中使用大模型辅助展业，同时满足**权限隔离、审计留痕、话术与数据合规**。本系统在前端提供类 Copilot 的交互，在后端通过应用层编排会话与技能，在隔离沙箱中执行 Agent 内核（OpenCode）及工具调用。

### 1.2 目标

- 为**已认证内部用户**提供可会话的 Agent 终端，支持流式反馈（SSE）。
- **每用户独立沙箱**，降低交叉访问客户数据与投研材料的风险。
- 技能（Skills）来自**内网受控源**，经审批与版本固定后下发至沙箱。
- 大模型调用**仅通过内部 Prompt / LLM 网关**，全链路可关联 `trace_id` 审计。

### 1.3 非目标（当前版本不做）

- 不自研 Agent 内核替代 OpenCode（以集成已定版能力为主）。
- 不接入不可信的公网技能市场作为默认来源；技能安装统一经内部 AI Marketplace 服务。
- 不在本文档中承诺具体供应商或牌照表述（由合规与法务单独定稿）。

---

## 2. 系统架构概览

### 2.1 分层说明

| 层级 | 职责 | 主要技术 |
|------|------|----------|
| 浏览器层 | SPA 聊天界面（fetch + EventSource/SSE）、技能管理 UI、MCP 配置、会话管理 | React 19、Vite 6（无 CopilotKit，纯 fetch + EventSource） |
| 应用层 | REST 编排、SSE 桥接（OpencodeSseBridge → SessionSseHub）、技能下发、MCP 注册、沙箱编排、审计日志 | Hono 4 + Node（@hono/node-server + tsx，端口 3000）、better-sqlite3、jose（JWT） |
| 沙箱层 | CORS/转发、Agent 内核、工具执行、技能与本地数据 | Bun Proxy（apps/proxy, :8080）、OpenCode Server（:4096）、Docker/MicroVM |
| 外部依赖 | 模型与提示词网关、内网技能目录、可选统一出口 | LLM / Prompt 网关；**AI Marketplace**（内网技能安装服务，通过 `SKILLS_MARKETPLACE_URL` 配置）；**Stargate**（若采用，见 §2.2） |

### 2.2 请求与事件流（逻辑顺序）

1. 用户在浏览器输入 → 经 HTTP / AG-UI 至 Hono。
2. Hono 校验身份、解析会话、解析用户与沙箱绑定关系。
3. Hono 通过 OpenCodeClient 调用 OpenCode Server（**对话主链路**）。**实现现状：** Bun Proxy（`apps/proxy`）已实现并可部署于 `:8080`；推荐配置 `OPENCODE_BASE_URL=http://127.0.0.1:8080/opencode` 经由 Proxy 转发（与 `stru.jpg` 架构图对齐）。也支持直连 OpenCode（`OPENCODE_BASE_URL=http://127.0.0.1:4096`）。
4. OpenCode 经内部 LLM 网关决策并执行工具（Bash / 文件 / MCP 等）。
5. 执行过程与结果通过 **SSE 事件流** 返回应用层，再推送至前端；对话链路不依赖 mock agent。
6. 技能变更经 Skills Service：向内网 AI Marketplace（`SKILLS_MARKETPLACE_URL`）或本地目录（`SKILLS_GIT_BASE`）获取技能 → 校验 → 经 Bun Proxy `/skill/upload` 上传至沙箱 `.claude/skills/`（或当无 Proxy 时直写 `OPENCODE_DIRECTORY`）→ 同步 `AGENTS.md`；卸载则删除沙箱内对应技能产物并回写 `AGENTS.md`（与安装对称，见 §4.2）。
7. **Stargate（可选）：** 若内网要求经统一通道透出，沙箱内 **工具执行**与 **SSE 事件流**可按约定接入 Stargate（如消息、可观测或部署面能力，以实现为准）；**主路径**仍为 Bun Proxy ↔ Hono ↔ 浏览器，与 [`assets/agent-terminal-architecture.png`](../../assets/agent-terminal-architecture.png) 一致。
8. **架构图与 AI Marketplace / SSE：** 产品架构图上 **AI Marketplace** 与 **SSE 事件流**之间的连线多表示目录侧消费、可观测或运营统计等能力，**非聊天主路径必经步骤**；是否实现、对接协议以内网规范为准，避免将图示理解为「所有 SSE 必须经 Marketplace」。

### 2.3 架构示意图引用

- **权威示意图（仓库内）：** 与本节及第 4 节对照使用时，以 **[`assets/agent-terminal-architecture.svg`](../../assets/agent-terminal-architecture.svg)**（矢量，便于与产品原稿逐块对齐编辑）及导出的 **[`assets/agent-terminal-architecture.png`](../../assets/agent-terminal-architecture.png)**（位图预览）为准，标题均为 *Agent Terminal — System Architecture*，副标题与 **`assets/diagrams/stru.jpg`**（对照稿）一致：**React + CopilotKit (AG-UI) → Hono API → OpenCode Sandbox**。
- **与 `stru.jpg` 对齐要点：** 四层分色（Browser / App / Sandbox / External）；Browser 内 React 19 SPA（fetch + EventSource/SSE）、Skills/Session/MCP 管理与 Vite :5173；App 内 REST + SSE、SessionSseHub + OpencodeSseBridge、Skills 服务（Marketplace/本地目录→Proxy upload）、OpenCodeClient、SQLite 持久化（会话/MCP/沙箱绑定/审计）；Sandbox 内 Bun Proxy :8080、OpenCode :4096、`.claude/skills/` 与 **AGENTS.md** 双向 **sync**、LLM 调用 / 工具执行（Bash·文件·MCP）/ SSE 事件流与内核互联；External 含 LLM Gateway、Stargate（可选）、AI Marketplace。
- **拓扑摘要：** Browser → Hono（:3000）→ Sandbox（Bun Proxy :8080 → OpenCode :4096）→ External（LLM 网关、AI Marketplace、可选 Stargate）。
- **维护约定：** 改图请优先编辑 **SVG** 后重新导出 PNG（如 macOS：`qlmanage -t -s 2400 -o assets assets/agent-terminal-architecture.svg` 再覆盖 `agent-terminal-architecture.png`），并同步修订本文档第 2、3、4 节与附录 A。

---

## 3. 关键架构决策（摘要）

| 决策项 | 结论 | 说明 |
|--------|------|------|
| 沙箱粒度 | **每用户一个沙箱** | 用户维度绑定 `sandbox_id` / 内网访问端点；会话发生在该沙箱内；需定义创建、休眠、回收与离职处理 |
| OpenCode | **集成已定版可部署实例** | 版本锁定、变更走发布流程；不自研内核 |
| 前端协议 | **REST + SSE（自定义事件）** | 前端通过 fetch 调用 REST API、EventSource 订阅 SSE 事件流；事件类型含 `message.delta`/`message.done`/`agent.error`/`permission.request`/`session.title_updated` 等 |
| 技能来源 | **内部 AI Marketplace + 审批发布 + 版本固定** | 技能统一经内部 AI Marketplace 安装，禁止从未验证公网源拉取；发布需可追溯（变更单、审批人、版本号） |
| 数据与模型 | **默认敏感数据不出沙箱**；**LLM 仅走内部网关** | 客户标识、持仓、合同等按数据分级处理；Hono 记录审计并与沙箱日志共用 `trace_id` |

---

## 4. 功能需求

### 4.1 浏览器层

- **聊天界面：** 纯 React 19 SPA（`apps/web/src/App.tsx` 单文件），通过 `fetch` 调用 REST API、`EventSource` 订阅 SSE 事件流。不依赖 CopilotKit/AG-UI，使用原生浏览器 API。
- **环境变量：** `VITE_API_BASE_URL`（直连 API 时，留空则走 Vite 代理同源 `/api`）、`VITE_AUTH_MODE`（`bearer_env`，生产/联调统一 JWT）、`VITE_DEV_ACCESS_TOKEN`（联调时提供 Bearer JWT）。详见 `apps/web/.env.example`。
- **会话管理：** 创建、切换、重命名（PATCH）、删除（逻辑删除）会话；会话归属当前登录用户；首条消息自动生成标题。
- **技能管理：** 展示已安装技能；支持触发**安装 / 同步 / 卸载**；支持 AI Marketplace 技能搜索。前端仅发起意图与展示状态，实际落盘由后端 Skills Service 与沙箱 Proxy 执行。
- **MCP 管理：** 前端支持 MCP 服务器的**列表 / 添加（remote URL 或 stdio command）/ 删除**，支持 Claude Desktop 风格 `mcpServers` JSON 格式输入。
- **开发体验：** 本地 Vite 开发服务器（`:5173`），`vite.config.ts` 将 `/api` 代理到 `http://127.0.0.1:3000`。

### 4.2 应用层（Hono + Node）

- **REST API：** 用户会话 CRUD（含 PATCH 重命名）、消息提交（202 异步）、权限确认、会话中止/总结/撤回、沙箱状态管理、技能与 MCP 管理、管理员接口。完整路由见 §7。
- **对话执行：** `POST /api/v1/sessions/:id/messages` 强制走 OpenCode（可经 Bun Proxy 或直连）；OpenCode 不可用时直接返回错误并记录审计，禁止降级 mock。每会话同时仅一个 turn（`inFlightTurns` 并发控制）。首条消息自动生成标题（`generateSessionTitle`）。
- **SSE 桥接：** `OpencodeSseBridge` 订阅上游 OpenCode SSE → `SessionSseHub` 分发至前端 EventSource。支持 SQLite 轮询式事件总线（`SSE_BUS_MODE=sqlite`）或内存模式。事件类型含 `ready`、`message.delta`、`message.done`、`agent.error`、`permission.request`、`session.title_updated`、`heartbeat`（15s）。
- **持久化：** 设置 `DB_PATH` 时使用 **better-sqlite3**（SQLiteSessionStore + SqliteMcpRegistry + 审计日志 + 沙箱绑定），否则降级为 JSON 文件 / 内存。Schema 迁移自动执行（见 `database.ts`）。
- **Skills Service：** AI Marketplace（`SKILLS_MARKETPLACE_URL`）搜索/安装 + 本地目录（`SKILLS_GIT_BASE`）补充。安装路径：优先经 Bun Proxy `/skill/upload`（`SANDBOX_PROXY_BASE_URL`）上传至沙箱 `.claude/skills/`，无 Proxy 时直写 `OPENCODE_DIRECTORY`。**卸载**时删除沙箱内技能产物并回写 `AGENTS.md`；失败可重试与告警。
- **MCP 注册：** 用户可通过 API 添加/列表/删除 MCP 服务器（remote URL 或 stdio command）。当 OpenCode 可用时，同步写入 OpenCode 配置（`opencodeMcpAdd`/`opencodeMcpDisconnect`）；本地 shadow 记录持久化于 SQLite（`SqliteMcpRegistry`）或内存（`McpRegistry`）。支持一致性检查（`GET /api/v1/mcp/consistency`）。
- **OpenCodeClient：** 对 OpenCode（或经 Bun Proxy）的 HTTP 客户端；**已量化**：`fetch` 统一 **30s** 超时（`AbortSignal.timeout`）、**5xx / 网络**指数退避重试 **1s / 2s / 4s**（最多 **3** 次重试）、熔断 **连续 5 次**完整调用失败 → **60s** 恢复窗口（按 `baseUrl + x-opencode-directory` 维度），实现见 `apps/api/src/opencode-client.ts`。
- **身份认证：** JWT 验证通过 `jose` 库（支持 JWKS / 公钥 / 开发环境 sub 信任模式）；服务间认证使用 `X-Service-Token` + `INTERNAL_SERVICE_TOKEN`；管理员权限由 `ADMIN_USER_IDS` 环境变量控制。
- **用户-沙箱编排：** `SandboxManager` 维护每用户沙箱绑定（支持 hibernate/recycle/wake 生命周期）；绑定信息持久化于 SQLite 或 JSON。

### 4.3 沙箱层

- **Bun Proxy（:8080）（已实现）：** `apps/proxy` — Hono 应用，默认运行在 Bun（可 Node 回退）。功能：CORS 强制、服务间 `X-Service-Token` 认证、`/opencode/*` 请求转发（含 SSE 无超时处理）、`/skill/upload` + `/skill/:ref`（GET/DELETE）+ `/skill/list` + `/skill/agents-md`（GET/PUT）等技能管理路由、`/health` 探活。
- **OpenCode Server（:4096）：** Agent 内核；经内网调用 **LLM / Prompt 网关**；工具执行（Bash / 文件 / MCP）与 **SSE 输出**。
- **Stargate（可选）：** 与架构图一致时，工具链路与 SSE 可**额外**接入 Stargate；不替代 Hono 对前端的 SSE 订阅，具体接口与开关由内网规范定稿。
- **存储约定：** `.agent/` 用户数据；`.claude/skills/` 技能文件；`AGENTS.md` 与技能集合同步（SkillsService 安装/卸载时自动维护）。

### 4.4 金融投顾场景增强（与产品/合规共建）

- **话术与风险提示：** 输出侧规则（模板、禁用项、强制声明）与可选人工复核队列，由业务方定义验收标准。
- **引用与可解释性：** 对投资建议类回复建议结构化展示依据（内部知识库条目、法规片段编号等），具体数据源对接另立接口说明。

---

## 5. 非功能需求

### 5.1 安全

- 全站 HTTPS；Hono 与沙箱之间建议 **内网隔离 + 服务间认证**（如 mTLS 或短期服务令牌），禁止浏览器直连 OpenCode。
- 工具白名单：Bash / 文件 / MCP 的能力按角色与数据分级开放。
- 密钥与网关地址仅存服务端与密钥管理系统，不得写入前端构建产物。

### 5.2 合规与审计

- 每次用户消息与 Agent 关键步骤携带 **`trace_id`**，在 Hono 访问日志与沙箱侧日志中可关联。
- 日志留存周期、是否存全文/仅摘要，由合规定稿；文档预留字段：`user_id`、`session_id`、`sandbox_id`、`skill_versions`、`model_route`。

### 5.3 可用性与性能

- SSE 断线重连策略、心跳间隔、最大并发连接数需在联调阶段给出建议值。
- 单用户沙箱资源上限（CPU/内存/磁盘）由运维与成本模型定义。

---

## 6. 数据与标识模型

### 6.1 SQLite Schema（`apps/api/src/database.ts`）

设置 `DB_PATH` 环境变量时使用 better-sqlite3 持久化（WAL 模式、外键约束），schema 通过 `_migrations` 表自动迁移。未设 `DB_PATH` 时降级为 JSON 文件 / 内存。

| 表 | 主要字段 | 说明 |
|------|------|------|
| **sessions** | `session_id`(PK), `user_id`, `sandbox_id`, `title`, `created_at`, `deleted`, `opencode_session_id`, `message_source`, `updated_at` | 用户会话；`deleted` 软删除；`opencode_session_id` 关联 OpenCode 会话 |
| **messages** | `message_id`(PK), `session_id`(FK), `role`(`user`/`assistant`), `content`, `created_at` | 消息记录；OpenCode 模式下消息由 OpenCode 持有，此表为备用 |
| **sandbox_bindings** | `sandbox_id`(PK), `user_id`(UNIQUE), `status`, `opencode_base_url`, `opencode_directory`, `created_at`, `last_active_at`, `error_message`, `provider_type` | 每用户沙箱绑定 |
| **mcp_servers** | `id`(PK), `user_id`, `name`, `url`, `transport`(`remote`/`stdio`), `command`, `args_json`, `env_json`, `created_at`, `updated_at` | 每用户 MCP 服务器注册；`(user_id, name)` 唯一 |
| **audit_log** | `id`(AUTO PK), `trace_id`, `user_id`, `action`, `resource_type`, `resource_id`, `detail`, `created_at` | 审计日志；按 `LOG_RETENTION_DAYS`（默认 90 天）定期清理 |
| **_meta** | `key`(PK), `value` | Schema 版本元数据 |
| **_migrations** | `version`(PK), `applied_at` | 迁移记录 |

### 6.2 核心实体（逻辑）

- **User：** 与内部账号体系对齐（JWT `sub`、SSO 等）；开发环境可通过 `AUTH_DEV_JWT_SUB=true` 信任未验签 JWT。
- **SandboxBinding：** `user_id` → `sandbox_id`（一对一）、状态（active/hibernated/recycled）、OpenCode 连接参数。
- **Session：** `session_id`、归属用户与沙箱、标题（首条消息自动生成）、OpenCode 会话映射。
- **Message：** `message_id`、角色、内容、时间戳；OpenCode 模式下消息优先从 OpenCode 拉取。

### 6.3 沙箱生命周期（已实现）

- **创建/唤醒：** `POST /api/v1/me/sandbox/wake` — SandboxManager 分配并等待就绪。
- **休眠：** `POST /api/v1/me/sandbox/hibernate` — 停止沙箱以降低成本。
- **回收：** `POST /api/v1/me/sandbox/recycle` — 释放沙箱绑定与资源。
- **状态查询：** `GET /api/v1/me/sandbox/status` — 返回绑定详情与 OpenCode 连接状态。

---

## 7. API 设计草案

以下路径与字段反映 `apps/api/src/app.ts` 的**实际实现**；**版本化契约**见 [`docs/api/agent-terminal-openapi.yaml`](../api/agent-terminal-openapi.yaml)。OpenAPI 与下表冲突时以 **`app.ts` 代码为最全清单**，并回写 OpenAPI。

### 7.1 会话与消息

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/v1/sessions` | 创建会话（同步创建 OpenCode 会话），返回 201 |
| `GET` | `/api/v1/sessions` | 当前用户会话列表 |
| `GET` | `/api/v1/sessions/:id` | 会话详情与消息（支持 `?limit=` `?before=` 分页） |
| `PATCH` | `/api/v1/sessions/:id` | 修改会话标题 |
| `DELETE` | `/api/v1/sessions/:id` | 逻辑删除（同步删除 OpenCode 侧会话） |
| `POST` | `/api/v1/sessions/:id/messages` | 提交用户消息，触发 Agent（202 异步，结果走 SSE）；每会话并发限 1 turn |
| `POST` | `/api/v1/sessions/:id/abort` | 中止当前会话的 Agent 执行 |
| `POST` | `/api/v1/sessions/:id/summarize` | 压缩长上下文（OpenCode summarize） |
| `POST` | `/api/v1/sessions/:id/messages/revert` | 撤回最后一轮消息 |
| `POST` | `/api/v1/sessions/:id/messages/unrevert` | 恢复已撤回的消息 |

### 7.2 权限

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/v1/sessions/:id/permissions/resolve` | 回复权限请求（`request_id` + `allow` boolean） |
| `GET` | `/api/v1/sessions/:id/permissions/pending` | 列出当前会话的待处理权限请求 |

### 7.3 沙箱

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/me/sandbox` | 查询沙箱状态与 OpenCode 连通性 |
| `GET` | `/api/v1/me/sandbox/status` | 沙箱详细状态（绑定信息、错误、最后活跃时间） |
| `POST` | `/api/v1/me/sandbox/hibernate` | 休眠沙箱 |
| `POST` | `/api/v1/me/sandbox/recycle` | 回收沙箱 |
| `POST` | `/api/v1/me/sandbox/wake` | 唤醒/创建沙箱并等待就绪 |

### 7.4 技能

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/skills/catalog` | 技能目录（本地 + Marketplace） |
| `GET` | `/api/v1/skills/marketplace/search?q=&limit=` | AI Marketplace 搜索（q >= 2 字符，limit <= 10） |
| `GET` | `/api/v1/skills` | 当前沙箱已安装技能列表 |
| `POST` | `/api/v1/skills/install` | 安装技能（`skill_ref` + `source`: local/marketplace） |
| `POST` | `/api/v1/skills/sync` | 同步沙箱内技能与 `AGENTS.md` |
| `DELETE` | `/api/v1/skills/:skillId` | 卸载技能 |

### 7.5 MCP

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/mcp/servers` | 当前用户 MCP 服务器列表（合并 OpenCode 侧与 shadow 记录） |
| `POST` | `/api/v1/mcp/servers` | 添加 MCP 服务器（remote URL 或 stdio command；支持 `mcpServers` 单条目格式） |
| `DELETE` | `/api/v1/mcp/servers/:id` | 移除 MCP 服务器（同步断开 OpenCode 侧） |
| `GET` | `/api/v1/mcp/consistency` | MCP 一致性检查（需 SQLite + OpenCode） |

### 7.6 管理员接口（需 `ADMIN_USER_IDS`）

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/admin/mcp/servers` | 全量 MCP 服务器列表（需 SQLite） |
| `GET` | `/api/v1/admin/sandboxes` | 全量沙箱绑定列表 |
| `GET` | `/api/v1/admin/audit?limit=&offset=` | 审计日志查询（limit <= 1000） |

### 7.7 健康检查

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/healthz` | 健康检查（无需认证） |
| `GET` | `/api/v1/healthz` | 同上（带 API 前缀） |

### 7.8 SSE

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/sessions/:id/events` | 订阅该会话事件流；身份由 JWT 与会话归属校验（本地联调可用 `access_token` 查询参数透传 Bearer JWT） |

**事件类型：** `ready`（连接建立）、`message.delta`（流式文本片段）、`message.done`（完整回复）、`agent.error`（Agent 错误）、`permission.request`（工具执行前确认）、`session.title_updated`（标题变更）、`heartbeat`（15s 心跳）。

**通用请求头：** `Authorization: Bearer <JWT>`（必填）或 `X-Service-Token`（服务间调用）；`X-Request-Id`（可选，服务端自动生成 `trace_id` 并通过 `X-Trace-Id` 响应头回传）。

### 7.9 错误约定

- JSON 错误体：`{ code, message, trace_id }`；常见 code 包括 `UNAUTHORIZED`、`NOT_FOUND`、`OPENCODE_REQUIRED`、`TURN_IN_PROGRESS`、`INVALID_BODY` 等。

### 7.10 接口实现现状（2026-03）

| 接口域 | 当前主实现 | 说明 |
|------|------|------|
| 会话与消息（`/sessions*`） | **OpenCode-only** | 对话链路（消息提交 + SSE 回传）固定走 OpenCode，不提供 mock 分支 |
| 权限确认（`/permissions/*`） | **OpenCode-only** | 回写 OpenCode pending permission；本地 `resolvePermissionDecision` 作为快速路径 |
| 沙箱管理（`/me/sandbox*`） | **SandboxManager** | 支持 hibernate/recycle/wake 生命周期；持久化于 SQLite 或 JSON |
| 技能（`/skills*`） | **AI Marketplace + 本地目录** | 主路径为 AI Marketplace（`SKILLS_MARKETPLACE_URL`），备用为本地 `SKILLS_GIT_BASE`；安装/同步/卸载均落到沙箱 `.claude/skills/` 与 `AGENTS.md` |
| MCP 注册（`/mcp/*`） | **已就绪** | SQLite 持久化 + OpenCode 同步 + 一致性检查；支持 remote / stdio 两种传输；支持 Claude Desktop `mcpServers` 格式 |
| 管理员（`/admin/*`） | **已实现** | `ADMIN_USER_IDS` 环境变量配置管理员身份 |

---

## 8. 模块与仓库结构

```
agent-terminal/
├── docs/
│   ├── project/      # 本开发文档
│   └── api/          # `agent-terminal-openapi.yaml`（API 契约）
├── assets/
│   ├── diagrams/     # `stru.jpg` 等示意/对照图
│   ├── agent-terminal-architecture.svg   # 架构图矢量源（与 stru.jpg 对齐）
│   └── agent-terminal-architecture.png   # 同上导出位图（与 §2.3 对应）
├── vendor/           # 上游完整仓库副本（BMAD-METHOD、opencode-dev）；非 npm workspace 构建依赖
├── _bmad/            # BMad 运行时配置与工作流（安装器落地路径）
├── .cursor/skills/   # Cursor 侧技能（含 BMAD 等）
├── .claude/skills/   # Claude Code 侧技能
├── .opencode/        # OpenCode CLI 示例配置（非 npm workspace）
├── scripts/          # 多进程 dev 等辅助脚本
├── apps/
│   ├── web/          # React 19 + Vite 6（前端 SPA）
│   ├── api/          # Hono 4 + Node（@hono/node-server + better-sqlite3 + jose）
│   └── proxy/        # Bun Proxy — 沙箱网关（Hono, :8080）
└── AGENTS.md         # 沙箱 id + 已装技能元数据
```

包管理：仓库根使用 npm workspaces（`apps/*`）。API 运行时为 **Node + tsx**（因 better-sqlite3 为 Node 原生 addon），Proxy 运行时为 **Bun**（可 Node 回退）。未来持久化迁至网络数据库后，API 可迁至 Bun。

---

## 9. 环境与配置

### 9.1 环境变量

#### API（`apps/api/.env`）

| 变量 | 说明 |
|------|------|
| `PORT` | API 监听端口（默认 3000） |
| `DB_PATH` | SQLite 数据库路径；设置后启用 SQLite 持久化（会话/MCP/沙箱绑定/审计），不设则降级 JSON/内存 |
| `OPENCODE_BASE_URL` | OpenCode 服务地址（推荐经 Proxy：`http://127.0.0.1:8080/opencode`，或直连：`http://127.0.0.1:4096`） |
| `OPENCODE_DIRECTORY` | OpenCode 工作目录（两者同时设置才启用真实链路） |
| `LLM_GATEWAY_BASE_URL` | 可选，设置后覆盖 `OPENCODE_BASE_URL`（架构对齐 LLM 网关入口） |
| `SANDBOX_PROXY_BASE_URL` | Bun Proxy 基地址（如 `http://127.0.0.1:8080`），用于技能上传等沙箱操作 |
| `OPENCODE_SERVER_USERNAME` / `OPENCODE_SERVER_PASSWORD` | OpenCode Basic Auth（启用服务认证时使用；本地可留空） |
| `INTERNAL_SERVICE_TOKEN` | 服务间共享密钥（Hono ↔ Proxy）；未设时启动自动生成 |
| `OPENCODE_SERVICE_USER` | 服务标识（默认 `api`），随 `X-Service-User` 传递给 Proxy/OpenCode |
| `SKILLS_GIT_BASE` | 内网技能仓库基地址（本地目录补充来源）；与 `SKILLS_MARKETPLACE_URL` 至少设一个 |
| `SKILLS_MARKETPLACE_URL` | 内网 AI Marketplace URL（技能搜索/安装主路径） |
| `AUTH_DEV_JWT_SUB` | 为 `true`/`1` 时解析 JWT `sub`（**不验签**，仅非生产） |
| `JWKS_URL` / `JWT_PUBLIC_KEY` / `JWT_ALG` / `JWT_ISSUER` / `JWT_AUDIENCE` | 生产 JWT 验证参数 |
| `ADMIN_USER_IDS` | 逗号分隔的管理员用户 ID 列表 |
| `CORS_ALLOWED_ORIGINS` | 逗号分隔的 CORS 允许来源（默认 `localhost:5173`） |
| `SSE_BUS_MODE` | SSE 事件总线模式：`memory`（默认）或 `sqlite`（需 `DB_PATH`） |
| `SSE_BUS_POLL_MS` / `SSE_BUS_TTL_MS` | SQLite 总线轮询间隔与事件 TTL |
| `LOG_RETENTION_DAYS` | 审计日志保留天数（默认 90） |
| `AGENT_SESSION_STORE_JSON` | 未启用 SQLite 时的 JSON 持久化路径 |
| `KIMI_API_KEY` | Moonshot/Kimi 凭证（由 OpenCode 读取；建议放在本地 `.env`） |

#### Proxy（`apps/proxy`）

| 变量 | 说明 |
|------|------|
| `PROXY_PORT` | 监听端口（默认 8080） |
| `OPENCODE_BASE_URL` | 上游 OpenCode 地址（默认 `http://127.0.0.1:4096`） |
| `OPENCODE_DIRECTORY` | 沙箱内工作目录 |
| `INTERNAL_SERVICE_TOKEN` | 服务间共享密钥（与 API 一致） |
| `PROXY_REQUIRE_SERVICE_TOKEN` | 是否强制校验服务令牌（默认 `true`，测试为 `false`） |
| `CORS_ALLOWED_ORIGINS` | 允许来源（默认 `localhost:3000`） |

#### 前端（`apps/web/.env`）

| 变量 | 说明 |
|------|------|
| `VITE_API_BASE_URL` | 指向 Hono 根 URL；留空则走 Vite 代理同源 `/api` |
| `VITE_AUTH_MODE` | 认证模式（`bearer_env`） |
| `VITE_DEV_ACCESS_TOKEN` | 联调用 Bearer JWT（SSE 场景自动追加为 `access_token` 查询参数） |
| `VITE_DEV_USER` | 开发用户标识 |

### 9.2 本地开发

- 启动 OpenCode（默认 `http://127.0.0.1:4096`），可选启动 Proxy（`:8080`），再启动 API 与 Web：`npm run dev`（并行启动 API + Web）。
- API 通过 `apps/api/.env` 中 `OPENCODE_BASE_URL` + `OPENCODE_DIRECTORY` 启用真实链路；推荐设置 `DB_PATH` 启用 SQLite 持久化。联调与验收仅接受 OpenCode 链路，不提供 mock/fixture 路径。
- 若使用 Moonshot，可在项目根新增 `.opencode/opencode.jsonc` 配置自定义 provider（`baseURL: https://api.moonshot.cn/v1`，`apiKey: {env:KIMI_API_KEY}`）。
- 联调前先验证：`GET /api/v1/me/sandbox` 返回 `status: "opencode"` 且 `opencode_reachable: true`；若不可达，检查 OpenCode 服务是否启动、地址与 Basic Auth。
- 启动日志会输出持久化模式（sqlite/json/memory）、SSE 总线模式、技能源、CORS 配置等关键信息。

---

## 10. 交付主线与最终验收

### 10.1 交付主线（按 `stru.jpg`）

| 主线 | 目标 | 验收要点 |
|------|------|----------|
| **对话链路** | 登录用户 → 会话 → 消息 → 用户专属沙箱 → SSE 回前端 | 端到端演示；`trace_id` 贯穿；仅允许真实 OpenCode 链路 |
| **技能链路** | Skills Service 完成目录读取、安装/同步/卸载与 `AGENTS.md` 一致性 | 技能目录、沙箱文件与 API 返回状态一致；失败可重试并可追踪 |
| **治理与运维** | 权限确认、审计可观测、资源回收与稳定性 | 压测与故障演练可复现；与运维 SLA 对齐 |

### 10.2 最终验收清单（唯一基线：`stru.jpg`）

- [ ] **分层一致：** Browser / App / Sandbox / External 四层结构、关键组件命名与连接关系与图示一致。  
- [ ] **主链路闭环：** 浏览器输入 → Hono API → Bun Proxy → OpenCode Server → SSE 回前端，全程可观测、可复现。  
- [ ] **技能链路闭环：** Skills Service 完成目录读取、安装/同步/卸载，沙箱 `.claude/skills/` 与 `AGENTS.md` 保持一致。  
- [ ] **外部依赖口径一致：** LLM 调用仅走内部网关；AI Marketplace 按内部服务口径实现（`SKILLS_MARKETPLACE_URL`）；Stargate 为可选增强链路。  
- [ ] **安全与审计达标：** 身份鉴权、权限确认、`trace_id` 贯穿、关键日志可追溯。  
- [ ] **禁用兜底分支：** 验收环境不允许 mock/fixture 对话链路与绕过鉴权路径。  

---

## 11. 风险与依赖

- **OpenCode 版本与接口稳定性：** 需锁定版本并订阅变更说明。
- **每用户沙箱成本：** 与财务/运维评估上限与休眠策略。
- **身份体系对接：** SSO/JWT 字段与沙箱创建时序若未定时，阻塞联调。
- **LLM 网关能力：** 流式、限流、内容安全策略需提前对齐。

---

## 12. 文档维护

- 架构或合规策略变更时，同步更新第 3 节与第 5 节，并新增 ADR 文件记录「变更原因 / 替代方案 / 影响面」。
- OpenAPI 与本文档第 7 节冲突时，**以版本化 OpenAPI 为准**，并回写本节。
- 架构示意图路径以 **§2.3** 为准；移动或重命名 `assets/` 下文件时须同步更新 §2.3、§8 与 §2.2 中的引用。

---

## 附录 A：名词对照

| 名词 | 含义 |
|------|------|
| MCP | Model Context Protocol，工具与上下文扩展机制；本项目支持 remote（URL）与 stdio（command）两种传输 |
| OpenCode | 沙箱内 AI Agent 内核服务（具体产品名以实现为准） |
| Bun Proxy | 沙箱网关进程（`apps/proxy`，:8080）；CORS、请求转发、技能上传/管理等 |
| AI Marketplace | 内网技能安装服务，通过 `SKILLS_MARKETPLACE_URL` 配置；提供技能搜索、详情与下载 API |
| SessionSseHub | API 内的 SSE 发布订阅中心，按 session_id 维度分发事件给前端 EventSource |
| OpencodeSseBridge | 订阅上游 OpenCode SSE 事件并桥接到 SessionSseHub 的组件 |
| SandboxManager | 每用户沙箱绑定管理器，维护沙箱的创建/休眠/回收/唤醒生命周期 |
| Stargate | 内网可选组件；沙箱侧工具执行与 SSE 可按规范接入，用于消息/可观测/统一出口等（以实现为准） |

---

## 附录 B：修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.3.0 | 2026-03-31 | 对齐实际代码：去除 CopilotKit/AG-UI 引用（前端为纯 React 19 + fetch/EventSource）；API 运行时更正为 Node + tsx（因 better-sqlite3）；补全全量 API 路由（abort/summarize/revert/sandbox 管理/MCP/admin 等）；更新数据模型为实际 SQLite schema；Proxy 标注为已实现；环境变量补齐 DB_PATH/SERVICE_TOKEN/ADMIN_USER_IDS/SSE_BUS 等；更新仓库结构 |
| 0.2.2 | 2026-03-26 | 仓库目录整理：开发文档与 TODO 迁至 `docs/project/`；OpenAPI 迁至 `docs/api/`；`stru.jpg` 迁至 `assets/diagrams/`；BMAD-METHOD / opencode-dev 迁至 `vendor/` |
| 0.2.1 | 2026-03-25 | 优化开发文档：目录与章节命名统一为“交付主线与最终验收”；补充以 `stru.jpg` 为唯一基线的最终验收清单；继续收敛去阶段化表述 |
| 0.2.0 | 2026-03-25 | 取消 M1/M2/M3 阶段口径，统一以 `stru.jpg` 为目标架构与交付主线 |
| 0.1 | 2026-03-24 | 初稿：对齐架构图 + 投顾场景 + 已确认决策（含每用户一沙箱） |
| 0.1.1 | 2026-03-24 | 开发文档移至仓库根目录 `agent-terminal-development.md` |
| 0.1.2 | 2026-03-24 | 对齐 `stru.jpg`：图示引用、Stargate 接法、AI Marketplace 与内网 Git 用语、环境变量与附录名词 |
| 0.1.3 | 2026-03-24 | 图示落盘至 `assets/agent-terminal-architecture.png` 并全文改引用；目录（TOC）；技能安装/卸载/同步与 Skills Service、`AGENTS.md` 对称说明；架构图 Marketplace↔SSE 连线释义 |
| 0.1.4 | 2026-03-25 | 对齐实现：Node+Hono 运行时说明；早期身份方案说明（mock / 可选 JWT `sub` / `X-User-Id`）；`docs/api/agent-terminal-openapi.yaml`（现路径）；前端 `VITE_*` 与 SSE 兜底；架构图资产就位说明 |
| 0.1.5 | 2026-03-25 | 架构图升级：`agent-terminal-architecture.svg` 与 `stru.jpg` 四层与数据流细节对齐；PNG 由 SVG 导出；§2.3 维护说明更新 |
| 0.1.6 | 2026-03-25 | 对齐当前实现：明确对话链路 OpenCode-first；补充接口实现现状矩阵；收敛文档中 mock 语义为“兜底/过渡” |
| 0.1.7 | 2026-03-25 | 按架构图收敛为真实流程：禁用 mock/fixtures；认证、会话消息、SSE、技能目录与本地联调统一为 OpenCode + 内网 Git 主路径 |
| 0.1.8 | 2026-03-25 | 明确以 `stru.jpg` 为架构标准：技术主线、应用层运行时与前端 CopilotKit（AG-UI）口径统一到图示表达 |
| 0.1.9 | 2026-03-25 | 收敛前端展示边界：下线终端用户侧 MCP 登记交互，MCP 定位为沙箱内部工具能力与管理面配置 |
