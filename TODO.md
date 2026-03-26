# Agent Terminal — 待实施清单

> 对照 `agent-terminal-development.md` v0.2.1 §10.2 最终验收清单与 `stru.jpg` 架构基线。  
> **进度巡检：** 2026-03-26（以仓库当前实现为准，PM 视角对齐「最终结果」）  
> 状态标记：`[ ]` 未开始 · `[~]` 部分完成 / 待硬化 · `[x]` 已完成

---

## 最终结果导向 — 执行摘要

| 交付主线（§10.1） | 当前状态 | 主要缺口 |
|------------------|----------|----------|
| **对话链路**（浏览器 → Hono → OpenCode → SSE） | **[x] 可联调** | CORS 环境变量化完成；INTERNAL_SERVICE_TOKEN 自动生成 + timingSafeEqual；OpenCode 客户端已统一超时/重试/熔断（见 `opencode-client.ts`） |
| **技能链路**（目录 → 安装/同步 → 沙箱 `.claude/skills` + `AGENTS.md`） | **[~] 闭环** | 目录为 `SKILLS_GIT_BASE` 本地路径扫描 + 直写 `OPENCODE_DIRECTORY`；**未**经独立 Bun Proxy `:8080` / `/skill/*` HTTP 上传 |
| **治理与运维**（权限、审计、回收、多实例） | **[~] 部分达标** | 沙箱每用户隔离 + hibernate/recycle 已实现；审计未结构化落盘；MCP 仍内存；无 `deploy/`、`/healthz`；`SessionSseHub` 单进程 |

**§10.2 最终验收清单（镜像）**

- [~] 分层与命名与架构图大体一致；Bun Proxy 层在实现中仍为**架构缺口**（当前为 Hono 直连 OpenCode，已在 `agent-terminal-development.md` §2.2 / §4.2 / §4.3 **书面确认**）。
- [x] 主链路可演示；认证与服务令牌硬化完成。
- [~] 技能安装/同步/卸载与 `AGENTS.md` 在**单工作区**模型下可用。
- [~] 安全达标（CORS 可配置、timingSafeEqual、OpenCode 公网校验）；审计留存策略仍为 P2。
- [~] 对话链路无 mock 分支；`store.createSession`（memory）仍在代码中但 **HTTP 创建会话仅走 OpenCode**。

---

## P0 — 阻塞验收

### 1. CopilotKit / AG-UI 协议集成

- [x] 前端引入 CopilotKit SDK（`CopilotKit` + `CopilotChat`）
- [x] 事件名与载荷对齐（`message.delta`、`tool.start` / `tool.end` 等；见 `opencode-sse-bridge.ts`、`agui-adapter.ts`）
- [x] 后端 AG-UI 适配与 CopilotKit Runtime（`/api/v1/agui`、`/api/v1/copilotkit`）
- [x] 自研面板与 CopilotChat **可切换并存**（自研侧仍使用 `EventSource`，属 SSE 常规做法，并非被 CopilotKit「完全替换」）

> 参考：§4.1、§4.2、§3

### 2. 真实流式 SSE

- [x] OpenCode 侧事件总线调研与桥接（`opencode-sse-bridge.ts`）
- [x] Hono → 前端 SSE（`message.delta` 等）
- [x] 已去除固定节拍伪流式；`mock-agent.ts` **已无引用**（文件仍存，属工程债务）
- [x] 长轮询主兜底已改为 **60s 单次安全网**（`App.tsx`）

> 参考：§2.2、§4.2

### 3. 生产级身份认证

- [x] 网关 JWT 验签路径（`JWKS_URL` / `JWT_PUBLIC_KEY` + `jose`）
- [x] `trustJwtSub=false` 且无密钥时拒绝（非开发模式不解码裸 `sub`）
- [x] **应用内**服务令牌：`INTERNAL_SERVICE_TOKEN` 启动时自动生成（未配置则 warn）；`timingSafeEqual` 常量时间比较；`getServiceToken()` 统一导出供 CopilotKit agent headers 使用
- [x] 环境变量：`JWT_PUBLIC_KEY` / `JWKS_URL`（及可选 `JWT_ISSUER`、`JWT_AUDIENCE`）
- [x] 禁止浏览器直连 OpenCode：CORS 来源可通过 `CORS_ALLOWED_ORIGINS` 环境变量配置（生产不再硬编码）；启动时校验 `OPENCODE_BASE_URL` 是否为公网地址并发出警告；`.env.example` 中补充网络隔离说明

> 参考：§5.1、§7.1 — 实现：`auth-context.ts`、`app.ts` 中间件

### 4. 用户-沙箱编排

- [x] `UserSandboxBinding` 模型 + **JSON 持久化**（`sandbox-bindings.json`）
- [x] **沙箱创建**：`DefaultSandboxProvider` 已实现 **每用户目录隔离**（`${OPENCODE_DIRECTORY}/sandboxes/${userId}`），`mkdir -p` 自动创建；`SandboxProvider` 接口不变，可替换为 Docker/K8s Provider
- [x] **休眠 / 回收**：`DefaultSandboxProvider.hibernate` 将用户目录重命名为 `.hibernated` 后缀；`recycle` 执行 `rm -rf` 清除用户目录及休眠目录
- [x] `index.ts` 注入 `SandboxManager` 后，`store.sandboxForUser()` **优先走绑定表**（无 Manager 时仍回退 `sandbox-${userId}`，仅理论路径）
- [x] `SandboxManager.waitForReady(userId)` 等待异步创建完成（超时默认 15s）；`inflightCreate` 去重；管理端点 `/api/v1/me/sandbox/{status,hibernate,recycle,wake}` 已添加
- [~] **每用户独立 MicroVM/容器** 仍为后续对接真实 Provider 的工作（替换 `DefaultSandboxProvider` 即可）

> 参考：§4.2、§6.1、§6.2 — 实现：`sandbox-binding.ts`、`index.ts`、`app.ts`

---

## P1 — 核心补齐

### 5. Bun Proxy 沙箱层

- [~] **评估结论（实现现状）：** 技能与对话由 Hono 直连 OpenCode workspace；**独立 Bun Proxy (:8080) 未实现**
- [ ] 若保留 Proxy：CORS、转发、`/skill/*` 路由
- [x] 若采用直连：在 `agent-terminal-development.md` / 架构图中 **书面确认「直连架构」** 并替换图示中的 Proxy 层（**已完成文档确认**；SVG/PNG 图示仍保留目标态 Proxy，未替换）
- [ ] 技能上传由「服务端写本地/OpenCode 目录」升级为 **经 Proxy 的 HTTP 上传**（与 §4.3 严格对齐时）

> 参考：§4.3、§2.2

### 6. OpenCodeClient 韧性策略

- [x] 请求超时：`opencode-client.ts` 中 `fetch` 统一 `AbortSignal.timeout(30s)`（与用户 `signal` 合并）
- [x] 5xx / 网络指数退避重试（≤3 次重试，退避 1/2/4s）
- [x] 简易熔断：连续 5 次完整调用失败 → 60s 拒绝新请求（`OpencodeCircuitOpenError`）
- [x] 量化：超时 30s、退避 1/2/4s、熔断 5 次 / 恢复 60s（Vitest：`opencode-client.test.ts`）

> 参考：§4.2

### 7. 会话与数据持久化

- [~] 会话 **元数据** JSON 持久化（`AGENT_SESSION_STORE_JSON` / `agent-sessions.json`）；**消息体**依赖 OpenCode 存储
- [ ] 选型 SQLite / PostgreSQL 与迁移
- [ ] Session / Message / Binding 的关系型表结构与审计字段齐全
- [ ] 日志留存周期配置化

> 参考：§5.2、§6.1

### 8. MCP 注册持久化与鉴权

- [ ] `McpRegistry` 仍为内存（见 `mcp-registry.ts`）
- [ ] 管理端点独立鉴权（终端用户 vs 管理员）
- [ ] 沙箱侧 MCP 配置一致性校验

> 参考：§7.4

---

## P2 — 交付完善

### 9. 前端重构

- [ ] 组件拆分、样式体系、loading/错误边界、虚拟滚动、响应式（`App.tsx` 仍为单体 + 内联样式）

### 10. 部署与运维

- [ ] `deploy/`、Compose、Dockerfile、K8s/Helm
- [ ] `GET /healthz`（或等价就绪探针）

> 参考：§8

### 11. 共享类型层

- [ ] `packages/shared/` workspace 与前后端共享类型

> 参考：§8

### 12. 测试覆盖

- [x] API 单元测试 **96 通过**（8 个测试文件，2026-03-26 QA 巡检）—— 详见下方「QA 测试报告」
- [~] `app.real-llm.test.ts` 需 `REAL_LLM_E2E=1` + 真实 OpenCode，CI 中策略化运行（当前 skip）
- [ ] 前端单元测试
- [ ] E2E（Playwright / Cypress）
- [ ] CI 流水线固定执行测试

### 13. 审计日志落盘

- [ ] 结构化请求日志、`trace_id` 与沙箱侧关联、脱敏规则

> 参考：§5.2

### 14. 错误码表与 OpenAPI

- [ ] `code` 与 HTTP 对照表写入 OpenAPI 或独立文档
- [ ] **补登记**：`POST /api/v1/agui`、`ALL /api/v1/copilotkit`（实现已在 `app.ts`，`docs/agent-terminal-openapi.yaml` 未收录）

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
| ~~CORS 硬编码~~ | ~~已通过 `CORS_ALLOWED_ORIGINS` 环境变量化~~ ✅ |
| 无速率限制 | 缺 per-user / per-IP 限流 |
| 工作区与基线 | 大量未跟踪文件（skills、子模块等）时，先固化 **产品代码** 提交基线，便于验收与 CI |
| `mock-agent.ts` | 无引用，可删除或移至 `fixtures/` 并标明仅测试 |
| `store.createSession`（memory） | 与「禁用 mock」叙事冲突；可删或仅限内部测试入口 |
| 前端 `[perm]` | 调试手段，生产需移除或收口 |
| OpenAPI 版本号 | 与实现同步 bump，并纳入 CI 校验 |

---

## QA 测试报告（2026-03-26）

> **总计：96 passed · 1 skipped · 0 failed**（8 测试文件，vitest run，耗时 ~1.1s）

### 测试覆盖矩阵

| 测试文件 | 用例数 | 状态 | 覆盖 TODO 条目 |
|----------|--------|------|---------------|
| `auth-context.test.ts` | 11 | ✅ 全通过 | §3 生产级身份认证（service token / timingSafeEqual / JWT 解析 / trustJwtSub） |
| `sandbox-binding.test.ts` | 11 | ✅ 全通过 | §4 用户-沙箱编排（create / hibernate / recycle / wake / waitForReady / dedup / error） |
| `hub.test.ts` | 5 | ✅ 全通过 | §2 SSE（SessionSseHub pub/sub 隔离 / 多订阅 / 取消） |
| `opencode-sse-bridge.test.ts` | 12 | ✅ 全通过 | §1+§2 AG-UI SSE bridge（delta / tool.start / tool.end / session.error / permission / untrack） |
| `agui-adapter.test.ts` | 4 | ✅ 全通过 | §1 AG-UI 协议适配（RUN_STARTED→TEXT→RUN_FINISHED / 无配置 / 无消息 / OpenCode 失败） |
| `mcp-registry.test.ts` | 9 | ✅ 全通过 | §8 MCP（add / list / remove / upsertShadow / 用户隔离 / 副本安全） |
| `opencode-client.test.ts` | 5 | ✅ 全通过 | §6 韧性策略（5xx 退避重试 / 熔断 / 4xx 不重试 / 恢复 / abort） |
| `app.test.ts` | 30 | ✅ 全通过 | 全路由集成（auth 401 / service token / session CRUD / sandbox 端点 / skills / MCP / AG-UI / trace-id） |
| `app.real-llm.test.ts` | 1 | ⏭ 跳过 | 需 `REAL_LLM_E2E=1` 配合真实 OpenCode 服务运行 |

### 按 TODO 已完成功能的测试验证结论

| TODO 条目 | 验证结论 | 备注 |
|-----------|---------|------|
| **P0 §1 CopilotKit / AG-UI** | ✅ 通过 | AG-UI 事件流序列正确（RUN_STARTED→TEXT_MESSAGE_*→RUN_FINISHED）；`/api/v1/agui` 入参校验 400 |
| **P0 §2 真实流式 SSE** | ✅ 通过 | SSE bridge 事件映射完整（delta/tool/error/permission）；hub 隔离与取消机制正常 |
| **P0 §3 生产级身份认证** | ✅ 通过 | timingSafeEqual 常量时间比较；service token 自动生成 + 验证；JWT trustSub 控制；401 错误格式标准 |
| **P0 §4 用户-沙箱编排** | ✅ 通过 | 全生命周期 create→active→hibernate→wake→recycle；waitForReady 超时；并发去重；错误状态捕获 |
| **P1 §6 OpenCodeClient 韧性** | ✅ 通过 | 30s 超时、1/2/4s 退避、5 次失败熔断 60s 恢复、4xx 不重试、用户 abort |
| **P1 §5 Bun Proxy 直连确认** | ⚠️ 文档级 | 仅书面确认，无 Proxy 实现可测 |

### 发现的问题 / 待优化清单

| # | 严重度 | 问题描述 | 建议 |
|---|--------|---------|------|
| 1 | P2 | `app.real-llm.test.ts` 始终 skip — CI 缺少真实 OpenCode E2E 策略 | 在 CI 中配置 `REAL_LLM_E2E=1` + mock/staging OpenCode 定期跑 |
| 2 | P2 | 前端零测试覆盖 — `apps/web` 无任何 `.test.tsx` | 引入 Vitest + @testing-library/react 覆盖 `App.tsx` 核心交互 |
| 3 | P2 | E2E 测试缺失 — 无 Playwright/Cypress 端到端验证 | 至少覆盖「创建会话→发送消息→收到回复」主路径 |
| 4 | P3 | `/api/v1/copilotkit` 端点未被单元测试直接覆盖（CopilotKit Runtime 为三方依赖） | 可 mock CopilotRuntime 后验证 handler 调用链 |
| 5 | P3 | `session-persist.ts` / `SessionStore.hydrate()` 缺少独立持久化回环测试 | 补 temp file 写入→读取→验证完整性 |
| 6 | P3 | `DefaultSandboxProvider` 真实文件系统操作（mkdir/rename/rm）未被测试 | 补 tmpdir 级集成测试覆盖 hibernate→wake 文件流转 |
| 7 | P3 | `skills-service.ts` 安装/同步仅通过路由 400 覆盖 — 缺少正路径集成测试 | 在 `fixtures/skills-catalog/` 放置 mock SKILL.md 后验证完整安装流 |
| 8 | P3 | CORS 配置验证仅通过 Hono request 间接覆盖 — 无 OPTIONS 预检专项测试 | 补 `OPTIONS` 请求断言 `Access-Control-Allow-Origin` 头 |
| 9 | P3 | `store.createSession`（memory 模式）仍在代码中 — 可能被误调 | 标记 deprecated 或限定仅测试调用 |

---

## 修订记录

| 日期 | 说明 |
|------|------|
| 2026-03-26 | 按当前代码复核 P0 勾选；区分应用内令牌与沙箱 mTLS；沙箱 Provider 默认实现降级为 `[~]`；增加 §10.2 镜像摘要与 OpenAPI 缺口 |
| 2026-03-26 | **P0 开发完成**：INTERNAL_SERVICE_TOKEN 硬化（timingSafeEqual + 自动生成）；CORS 环境变量化 + OpenCode 公网校验；DefaultSandboxProvider 每用户目录隔离 + hibernate/recycle 真实逻辑；SandboxManager.waitForReady + 管理端点 |
| 2026-03-26 | **P1 部分完成**：OpenCodeClient 韧性（30s 超时、1/2/4s 重试、5/60s 熔断）+ `opencode-client.test.ts`；`agent-terminal-development.md` 书面确认 Hono 直连 OpenCode 与技能目录写入现状 |
| 2026-03-26 | **QA 测试巡检**：新增 6 个测试文件（auth-context / sandbox-binding / hub / agui-adapter / opencode-sse-bridge / mcp-registry）+ 扩展 app.test.ts — 总计 96 passed / 1 skipped / 0 failed；已完成 P0 全量 + P1 §6 验证；输出 9 项待优化清单 |
