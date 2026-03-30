# Agent Terminal 开发文档

**产品定位：** 内部金融投顾平台的智能终端（对话式 Agent + 可扩展技能与工具）  
**技术主线：** React + CopilotKit（AG-UI）+ Vite → Hono + Bun API（:3000）→ OpenCode 沙箱（Docker / MicroVM）  
**文档版本：** 0.2.2  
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
| 浏览器层 | SPA、类 Copilot 聊天（AG-UI 子集 + SSE）、技能管理 UI、会话管理 | React、Vite；（CopilotKit 集成见 §4.1） |
| 应用层 | REST 编排、AG-UI 运行时适配、SSE 桥接、技能下发、沙箱客户端 | Hono + Bun（端口 3000） |
| 沙箱层 | CORS/转发、Agent 内核、工具执行、技能与本地数据 | Bun Proxy（:8080）、OpenCode Server（:4096）、Docker/MicroVM |
| 外部依赖 | 模型与提示词网关、内网技能目录、可选统一出口 | LLM / Prompt 网关；**AI Marketplace**（内网技能安装服务，通过 `SKILLS_MARKETPLACE_URL` 配置）；**Stargate**（若采用，见 §2.2） |

### 2.2 请求与事件流（逻辑顺序）

1. 用户在浏览器输入 → 经 HTTP / AG-UI 至 Hono。
2. Hono 校验身份、解析会话、解析用户与沙箱绑定关系。
3. Hono 通过 OpenCodeClient 调用 OpenCode Server（**对话主链路**）。**实现现状（P1 书面确认）：** 当前仓库为 **Hono → OpenCode 直连**（`OPENCODE_BASE_URL`），**未** 部署独立 Bun Proxy（:8080）；与 `stru.jpg` / SVG 中的 Proxy 层仍为**目标态基线**，后续若引入 Proxy，将 OpenCode 客户端基地址与路由切至 `:8080` 即可对齐图示。
4. OpenCode 经内部 LLM 网关决策并执行工具（Bash / 文件 / MCP 等）。
5. 执行过程与结果通过 **SSE 事件流** 返回应用层，再推送至前端；对话链路不依赖 mock agent。
6. 技能变更经 Skills Service：向内网技能源 **`git clone`**（架构图中 **AI Marketplace**）→ 校验 → **`SKILL.md` 等上传**至沙箱 `.claude/skills/`，并与 `AGENTS.md` 同步策略一致；卸载则删除沙箱内对应技能产物并回写 `AGENTS.md`（与安装对称，见 §4.2）。
7. **Stargate（可选）：** 若内网要求经统一通道透出，沙箱内 **工具执行**与 **SSE 事件流**可按约定接入 Stargate（如消息、可观测或部署面能力，以实现为准）；**主路径**仍为 Bun Proxy ↔ Hono ↔ 浏览器，与 [`assets/agent-terminal-architecture.png`](../../assets/agent-terminal-architecture.png) 一致。
8. **架构图与 AI Marketplace / SSE：** 产品架构图上 **AI Marketplace** 与 **SSE 事件流**之间的连线多表示目录侧消费、可观测或运营统计等能力，**非聊天主路径必经步骤**；是否实现、对接协议以内网规范为准，避免将图示理解为「所有 SSE 必须经 Marketplace」。

### 2.3 架构示意图引用

- **权威示意图（仓库内）：** 与本节及第 4 节对照使用时，以 **[`assets/agent-terminal-architecture.svg`](../../assets/agent-terminal-architecture.svg)**（矢量，便于与产品原稿逐块对齐编辑）及导出的 **[`assets/agent-terminal-architecture.png`](../../assets/agent-terminal-architecture.png)**（位图预览）为准，标题均为 *Agent Terminal — System Architecture*，副标题与 **`assets/diagrams/stru.jpg`**（对照稿）一致：**React + CopilotKit (AG-UI) → Hono API → OpenCode Sandbox**。
- **与 `stru.jpg` 对齐要点：** 四层分色（Browser / App / Sandbox / External）；Browser 内 React SPA、CopilotChat（AG-UI 协议）、Skills/Session 管理与 Vite :5173；App 内 REST、AG-UI Runtime、EventBus、Skills 服务（git clone→upload）、OpenCodeClient；**虚线「git clone」**由 **AI Marketplace** 指向 **Skills 服务**（内网目录拉取）；**虚线「upload SKILL.md」**由 **Skills 服务** 至 **Bun Proxy**；Sandbox 内 Bun Proxy :8080、OpenCode :4096、`.claude/skills/` 与 **AGENTS.md** 双向 **sync**、LLM 调用 / 工具执行（Bash·文件·MCP）/ SSE 事件流与内核互联；External 含 LLM Gateway、Stargate（可选）、AI Marketplace。
- **拓扑摘要：** Browser → Hono（:3000）→ Sandbox（Bun Proxy :8080 → OpenCode :4096）→ External（LLM 网关、内网技能 Git、可选 Stargate）。
- **维护约定：** 改图请优先编辑 **SVG** 后重新导出 PNG（如 macOS：`qlmanage -t -s 2400 -o assets assets/agent-terminal-architecture.svg` 再覆盖 `agent-terminal-architecture.png`），并同步修订本文档第 2、3、4 节与附录 A。

---

## 3. 关键架构决策（摘要）

| 决策项 | 结论 | 说明 |
|--------|------|------|
| 沙箱粒度 | **每用户一个沙箱** | 用户维度绑定 `sandbox_id` / 内网访问端点；会话发生在该沙箱内；需定义创建、休眠、回收与离职处理 |
| OpenCode | **集成已定版可部署实例** | 版本锁定、变更走发布流程；不自研内核 |
| 前端协议 | **长期对齐 AG-UI** | 先对齐可用字段与事件，再持续收敛到完整协议 |
| 技能来源 | **内部 AI Marketplace + 审批发布 + 版本固定** | 技能统一经内部 AI Marketplace 安装，禁止从未验证公网源拉取；发布需可追溯（变更单、审批人、版本号） |
| 数据与模型 | **默认敏感数据不出沙箱**；**LLM 仅走内部网关** | 客户标识、持仓、合同等按数据分级处理；Hono 记录审计并与沙箱日志共用 `trace_id` |

---

## 4. 功能需求

### 4.1 浏览器层

- **CopilotChat：** 以 CopilotKit（AG-UI）为标准交互载体；若采用自研面板，其事件名与载荷字段必须与 AG-UI 形状保持等价，保证可无缝切换与共存。
- **环境变量：** `VITE_API_BASE_URL`（直连 API 时）、`VITE_AUTH_MODE`（`bearer_env`，生产/联调统一 JWT）、`VITE_DEV_ACCESS_TOKEN`（联调时提供 Bearer JWT）。详见 `apps/web/.env.example`。
- **会话管理：** 创建、切换、删除（逻辑删除）会话；会话归属当前登录用户。
- **技能管理：** 展示已安装技能；支持触发**安装 / 同步 / 更新 / 卸载**（实际 `git clone`、上传、删除沙箱内技能文件与 `AGENTS.md` 回写由后端 Skills Service 与沙箱路由执行；前端仅发起意图与展示状态）。
- **开发体验：** 本地 Vite 开发服务器（如 `:5173`），通过环境变量指向 Hono 基地址。

### 4.2 应用层（Hono）

- **REST API：** 用户会话 CRUD、消息提交；MCP 相关注册/配置属于管理面能力（非终端用户前端交互）。
- **对话执行（现状）：** `POST /api/v1/sessions/:id/messages` 强制走 OpenCode（**当前实现为直连 OpenCode Server**，非经 Bun Proxy）；OpenCode 不可用时直接返回错误并记录审计，禁止降级 mock。
- **AG-UI 运行时：** 将前端 AG-UI 消息与 OpenCode Agent 输入输出做适配（含错误码映射）。
- **EventBus：** SSE 订阅与推送；权限类事件（如工具执行前确认）的桥接与超时策略。
- **Skills Service：** 内网 `git clone` → `SKILL.md` 等校验 → **目标态**经 Bun Proxy **`/skill/*` 等路径**上传至对应用户沙箱 `.claude/skills/`；**实现现状**为服务端写入 `OPENCODE_DIRECTORY` 下用户沙箱目录（与 Proxy 上传等价能力尚未经 HTTP 路由暴露）。**卸载**时删除沙箱内技能产物并回写 `AGENTS.md`；失败可重试与告警。
- **OpenCodeClient：** 对 OpenCode（或未来 Bun Proxy）的 HTTP 客户端；**已量化**：`fetch` 统一 **30s** 超时（`AbortSignal.timeout`）、**5xx / 网络**指数退避重试 **1s / 2s / 4s**（最多 **3** 次重试）、熔断 **连续 5 次**完整调用失败 → **60s** 恢复窗口（按 `baseUrl + x-opencode-directory` 维度），实现见 `apps/api/src/opencode-client.ts`。
- **用户-沙箱编排：** 确保「当前用户」请求始终路由到其沙箱；无沙箱时走创建/排队流程（与运维能力对齐）。

### 4.3 沙箱层

- **Bun Proxy（:8080）（目标态）：** CORS、请求转发、路由（含 `/skill/*` 等约定路径）。**实现现状：** 本仓库尚未部署该进程；应用层 OpenCode 与技能落盘均按直连 / 服务端写目录方式工作，见 §2.2、§4.2「实现现状」说明。
- **OpenCode Server（:4096）：** Agent 内核；经内网调用 **LLM / Prompt 网关**；工具执行（Bash / 文件 / MCP）与 **SSE 输出**。
- **Stargate（可选）：** 与架构图一致时，工具链路与 SSE 可**额外**接入 Stargate；不替代 Hono 对前端的 SSE 订阅，具体接口与开关由内网规范定稿。
- **存储约定：** `.agent/` 用户数据；`.claude/skills/` 技能文件；`AGENTS.md` 与技能集合同步规则需在实现中写明。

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

### 6.1 核心实体（逻辑）

- **User：** 与内部账号体系对齐（工号/域账号/SSO `sub` 等，以实现为准）。
- **SandboxInstance：** `sandbox_id`、状态、内网 Base URL、OpenCode 版本、创建/最后活跃时间。
- **UserSandboxBinding：** `user_id` → `sandbox_id`（一对一，若业务要求一对多需在 ADR 中说明）。
- **Session：** `session_id`、`user_id`、`sandbox_id`、标题、创建时间、软删标记。
- **Message：** `message_id`、`session_id`、角色、内容或引用、时间戳；是否落库全文由合规决定。

### 6.2 沙箱生命周期（建议）

- **创建：** 用户首次使用或管理员预开通（二选一或并存，需产品定稿）。
- **休眠/停止：** 长期无访问降低成本（可选）。
- **回收：** 离职、权限吊销、合规要求；需清理沙箱内数据流程。

---

## 7. API 设计草案

以下路径与字段为**开发起点**；**版本化契约**见 [`docs/api/agent-terminal-openapi.yaml`](../api/agent-terminal-openapi.yaml)（含技能/MCP/权限扩展）。路径前缀 `/api/v1` 可调整。OpenAPI 与下表冲突时以 OpenAPI 为准（见 §12）。

### 7.1 REST

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/v1/sessions` | 创建会话，返回 `session_id` |
| `GET` | `/api/v1/sessions` | 当前用户会话列表 |
| `GET` | `/api/v1/sessions/:id` | 会话详情与消息摘要/分页 |
| `DELETE` | `/api/v1/sessions/:id` | 逻辑删除 |
| `POST` | `/api/v1/sessions/:id/messages` | 提交用户消息，触发 Agent（异步，结果走 SSE） |
| `GET` | `/api/v1/me/sandbox` | 查询当前用户沙箱状态（编排用，可合并至用户信息接口） |

**通用请求头：** `Authorization`（网关签发 JWT，必填）、`X-Request-Id` 或服务端生成 `trace_id` 并回传（响应头 `X-Trace-Id`）。

**身份解析（实现）：** 生产与联调统一以网关 JWT 身份为准；开发/预发仅允许 `AUTH_DEV_JWT_SUB=true` 的 JWT `sub` 解析模式（不验签，仅内网受控环境），不再保留 `Bearer mock-*` 或 `X-User-Id` 兜底身份路径。

### 7.4 接口实现现状（2026-03）

| 接口域 | 当前主实现 | 说明 |
|------|------|------|
| 会话与消息（`/sessions*`） | **OpenCode-only** | 对话链路（消息提交 + SSE 回传）固定走 OpenCode，不提供 mock 分支 |
| 权限确认（`/sessions/:id/permissions/resolve`） | OpenCode-only | 回写 OpenCode pending permission；OpenCode 不可用时返回错误并记录审计 |
| 技能目录/安装/同步（`/skills*`） | AI Marketplace + 本地目录 | 主路径为内部 AI Marketplace（`SKILLS_MARKETPLACE_URL`），备用为本地 `SKILLS_GIT_BASE`；安装/同步/卸载均落到沙箱 `.claude/skills/` 与 `AGENTS.md` 同步 |
| MCP 注册（`/mcp/servers*`） | 生产化实现中 | 当前可联调，需补齐鉴权、持久化与沙箱侧一致性策略（不引入模拟数据） |

### 7.2 SSE

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/v1/sessions/:id/events` | 订阅该会话事件流；事件体向 AG-UI 事件形状靠拢；身份由登录态与会话归属校验（本地联调可用 `access_token` 查询参数透传 Bearer JWT，不再使用 `user_id` 模拟参数） |

**建议事件类型（示例）：** `message.delta`、`message.done`、`tool.start`、`tool.end`、`error`、`permission.request`（若启用人工确认）。

### 7.3 错误约定

- JSON 错误体：`code`、`message`、`trace_id`；HTTP 状态码与业务码表在实现阶段补全。

---

## 8. 模块与仓库结构建议

```
agent-terminal/
├── docs/
│   ├── project/      # 本开发文档、TODO 等
│   └── api/          # `agent-terminal-openapi.yaml`（API 契约）
├── assets/
│   ├── diagrams/     # `stru.jpg` 等示意/对照图
│   ├── agent-terminal-architecture.svg   # 架构图矢量源（与 stru.jpg 对齐）
│   └── agent-terminal-architecture.png   # 同上导出位图（与 §2.3 对应）
├── vendor/           # 上游完整仓库副本（BMAD-METHOD、opencode-dev）；非 npm workspace 构建依赖
├── _bmad/            # BMad 运行时配置与工作流（安装器落地路径）
├── .cursor/skills/   # Cursor 侧技能（含 BMAD 等）
├── .claude/skills/   # Claude Code 侧技能
├── apps/
│   ├── web/          # React + Vite + CopilotKit（AG-UI）
│   └── api/          # Hono + Bun
├── packages/         # 可选：共享类型、AG-UI 适配层
└── deploy/           # Docker Compose / K8s 清单（视内网规范）
```

包管理：仓库根使用 npm workspaces（`apps/*`）；团队亦可统一为 `pnpm`。后端运行时以 Bun 为标准，启动脚本与部署清单需与之保持一致。

---

## 9. 环境与配置

### 9.1 环境变量（示例）

| 变量 | 说明 |
|------|------|
| `VITE_API_BASE_URL` | 前端（Vite）指向 Hono 根 URL；留空则走同源 `/api` 代理 |
| `VITE_AUTH_MODE` / `VITE_DEV_ACCESS_TOKEN` | 见 `apps/web/.env.example`（联调使用真实 JWT，不使用 mock token） |
| `AUTH_DEV_JWT_SUB` | API：为 `true`/`1` 时解析 JWT `sub`（**不验签**，仅非生产） |
| `PORT` | API 监听端口（默认 3000） |
| `API_BASE_URL` | 文档泛称；实现上对应 `VITE_API_BASE_URL` 或反向代理前缀 |
| `OPENCODE_BASE_URL` / `OPENCODE_DIRECTORY` | API 直连 OpenCode 服务地址与工作目录（两者同时设置才启用真实链路） |
| `OPENCODE_SERVER_USERNAME` / `OPENCODE_SERVER_PASSWORD` | OpenCode Basic Auth（启用服务认证时使用；本地可留空） |
| `KIMI_API_KEY` | Moonshot/Kimi 凭证（由 OpenCode 读取；建议放在本地 `.env`） |
| `LLM_GATEWAY_URL` | 仅沙箱或 OpenCode 配置侧可见，不暴露给浏览器 |
| `SKILLS_GIT_BASE` | 内网技能仓库基地址（只读克隆；本地目录补充来源，主路径为 `SKILLS_MARKETPLACE_URL`） |
| `STARGATE_*`（示例） | 若启用 Stargate，按内网规范配置端点与认证；未启用则可忽略 |

### 9.2 本地开发

- 启动 OpenCode（默认 `http://127.0.0.1:4096`）后，再启动 API 与 Web。
- API 通过 `apps/api/.env` 中 `OPENCODE_BASE_URL` + `OPENCODE_DIRECTORY` 启用真实链路；联调与验收仅接受该链路，不提供 mock/fixture 路径。
- 若使用 Moonshot，可在项目根新增 `.opencode/opencode.jsonc` 配置自定义 provider（`baseURL: https://api.moonshot.cn/v1`，`apiKey: {env:KIMI_API_KEY}`）。
- 联调前先验证：`GET /api/v1/me/sandbox` 返回 `status: "opencode"` 且 `base_url` 指向有效沙箱端点；若非 `opencode` 状态，应阻断提测。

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
| AG-UI | 与 CopilotKit 配合的 Agent 交互协议形态（实现以所选 SDK 版本为准） |
| MCP | Model Context Protocol，工具与上下文扩展机制 |
| OpenCode | 沙箱内 AI Agent 内核服务（具体产品名以实现为准） |
| AI Marketplace | 内网技能安装服务，通过 `SKILLS_MARKETPLACE_URL` 配置；提供技能搜索、详情与下载 API |
| Stargate | 内网可选组件；沙箱侧工具执行与 SSE 可按规范接入，用于消息/可观测/统一出口等（以实现为准） |

---

## 附录 B：修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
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
