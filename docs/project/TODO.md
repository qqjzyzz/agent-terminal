# Agent Terminal — 待实施清单

> 对照同目录 `agent-terminal-development.md` v0.2.1 §10.2 最终验收清单与 `assets/diagrams/stru.jpg` 架构基线。  
> **进度巡检：** 2026-03-26（以仓库当前实现为准，PM 视角对齐「最终结果」）  
> 状态标记：`[ ]` 未开始 · `[~]` 部分完成 / 待硬化 · `[x]` 已完成

---

## 最终结果导向 — 执行摘要

| 交付主线（§10.1） | 当前状态 | 主要缺口 |
|------------------|----------|----------|
| **对话链路**（浏览器 → Hono → OpenCode → SSE） | **[x] 已验收** | — |
| **技能链路**（目录 → 安装/同步 → 沙箱 `.claude/skills` + `AGENTS.md`） | **[~] 闭环** | 目录为 `SKILLS_GIT_BASE` 本地路径扫描 + 直写 `OPENCODE_DIRECTORY`；**未**经独立 Bun Proxy `:8080` / `/skill/*` HTTP 上传 |
| **治理与运维**（权限、审计、回收、多实例） | **[~] 部分达标** | 审计未结构化落盘；MCP 仍内存；无 `deploy/`、`/healthz`；`SessionSseHub` 单进程 |

**§10.2 最终验收清单（镜像）**

- [~] 分层与命名与架构图大体一致；Bun Proxy 层在实现中仍为**架构缺口**。
- [x] 主链路可演示；认证与服务令牌硬化完成。
- [~] 技能安装/同步/卸载与 `AGENTS.md` 在**单工作区**模型下可用。
- [~] 安全达标；审计留存策略仍为 P2。
- [~] 对话链路无 mock 分支；`store.createSession`（memory）仍在代码中但 HTTP 创建会话仅走 OpenCode。

---

## P0 — 阻塞验收（剩余）

### 4. 用户-沙箱编排

- [x] `UserSandboxBinding` 模型 + JSON 持久化
- [x] 沙箱创建：每用户目录隔离 + `SandboxProvider` 接口
- [x] 休眠 / 回收：hibernate + recycle 完整实现
- [x] `SandboxManager.waitForReady` + 管理端点
- [~] **每用户独立 MicroVM/容器** 仍为后续对接真实 Provider 的工作

> 参考：§4.2、§6.1、§6.2

---

## P1 — 核心补齐

### 5. Bun Proxy 沙箱层

- [~] **评估结论：** 技能与对话由 Hono 直连 OpenCode workspace；**独立 Bun Proxy (:8080) 未实现**
- [ ] 若保留 Proxy：CORS、转发、`/skill/*` 路由
- [x] 若采用直连：文档已书面确认「直连架构」（SVG/PNG 图示仍保留目标态 Proxy，未替换）
- [ ] 技能上传由「服务端写本地/OpenCode 目录」升级为 **经 Proxy 的 HTTP 上传**

> 参考：§4.3、§2.2

### 7. 会话与数据持久化

- [~] 会话元数据 JSON 持久化；消息体依赖 OpenCode 存储
- [ ] 选型 SQLite / PostgreSQL 与迁移
- [ ] Session / Message / Binding 关系型表结构与审计字段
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

- [ ] 组件拆分、样式体系、loading/错误边界、虚拟滚动、响应式

### 10. 部署与运维

- [ ] `deploy/`、Compose、Dockerfile、K8s/Helm
- [ ] `GET /healthz`（或等价就绪探针）

> 参考：§8

### 11. 共享类型层

- [ ] `packages/shared/` workspace 与前后端共享类型

> 参考：§8

### 12. 测试覆盖

- [x] API 单元测试 96 通过（8 个测试文件）
- [~] `app.real-llm.test.ts` 需 `REAL_LLM_E2E=1`，CI 中策略化运行
- [ ] 前端单元测试
- [ ] E2E（Playwright / Cypress）
- [ ] CI 流水线固定执行测试

### 13. 审计日志落盘

- [ ] 结构化请求日志、`trace_id` 与沙箱侧关联、脱敏规则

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
| `mock-agent.ts` | 无引用，可删除或移至 `fixtures/` |
| `store.createSession`（memory） | 与「禁用 mock」叙事冲突；可删或仅限测试入口 |
| 前端 `[perm]` | 调试手段，生产需移除 |
| OpenAPI 版本号 | 与实现同步 bump，纳入 CI 校验 |

---

## QA 待优化清单（2026-03-26）

> 测试基线：96 passed · 1 skipped · 0 failed（8 测试文件）

| # | 严重度 | 问题描述 | 建议 |
|---|--------|---------|------|
| 1 | P2 | `app.real-llm.test.ts` 始终 skip — CI 缺少真实 OpenCode E2E 策略 | 配置 `REAL_LLM_E2E=1` + staging OpenCode 定期跑 |
| 2 | P2 | 前端零测试覆盖 | 引入 Vitest + @testing-library/react |
| 3 | P2 | E2E 测试缺失 | 至少覆盖「创建会话→发送消息→收到回复」主路径 |
| 4 | P3 | `/api/v1/copilotkit` 端点未被单元测试直接覆盖 | mock CopilotRuntime 后验证 handler |
| 5 | P3 | `session-persist.ts` 缺少独立持久化回环测试 | 补 temp file 写入→读取→验证 |
| 6 | P3 | `DefaultSandboxProvider` 文件系统操作未被测试 | 补 tmpdir 级集成测试 |
| 7 | P3 | `skills-service.ts` 缺少正路径集成测试 | mock SKILL.md 验证完整安装流 |
| 8 | P3 | CORS 无 OPTIONS 预检专项测试 | 补 OPTIONS 请求断言 |
| 9 | P3 | `store.createSession` 仍在代码中 | 标记 deprecated 或限定测试调用 |

---

## 修订记录

| 日期 | 说明 |
|------|------|
| 2026-03-26 | 初版：P0/P1/P2/P3 全量梳理 |
| 2026-03-26 | P0 §1/§2/§3 开发完成 + 硬化；P1 §6 韧性策略完成 |
| 2026-03-26 | QA 巡检：96 passed / 0 failed；P0 §1-§4 + P1 §6 全量验证通过 |
| 2026-03-26 | **整理清档**：移除已完成且测试通过的 §1 CopilotKit/AG-UI、§2 流式 SSE、§3 身份认证、§6 韧性策略；精简执行摘要与工程债务；QA 报告仅保留待优化项 |
