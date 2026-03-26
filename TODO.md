# Agent Terminal — 待实施清单

> 对照 `agent-terminal-development.md` v0.2.1 §10.2 最终验收清单与 `stru.jpg` 架构基线。  
> 生成时间：2026-03-25  
> 状态标记：`[ ]` 未开始 · `[~]` 进行中 · `[x]` 已完成

---

## P0 — 阻塞验收

### 1. CopilotKit / AG-UI 协议集成

- [x] 前端引入 CopilotKit SDK，替换手工 EventSource + 纯 React 面板
- [x] 事件名与载荷字段对齐 AG-UI 规范（`message.delta`、`tool.start` 等）
- [x] 后端实现 AG-UI Runtime 适配层，将 OpenCode 输入输出映射为 AG-UI 形状
- [x] 验证：前端可无缝在 CopilotChat 与自研面板间切换

> 参考：§4.1、§4.2、§3（关键架构决策）
> 实现：`agui-adapter.ts`（AG-UI SSE 端点）、`app.ts`（CopilotKit Runtime 端点 + AG-UI 路由）、前端 `CopilotChat` 面板切换

### 2. 真实流式 SSE

- [x] 调研 OpenCode Server 是否提供 SSE/streaming 端点（非阻塞 POST）
- [x] 若支持：Hono 桥接 OpenCode SSE → 前端 EventSource，实现逐 token 流式
- [x] 去除 `opencode-agent.ts` 中 32 字符/12ms 的伪流式回放逻辑（或标注为 fallback）
- [x] 前端 `App.tsx` 中 45 秒轮询兜底改为 SSE 可靠送达机制

> 参考：§2.2、§4.2、`opencode-agent.ts` streamTextToHub
> 实现：`opencode-sse-bridge.ts`（订阅 OpenCode `GET /event` 总线，桥接 `message.part.delta` 等为前端 SSE 事件）；伪流式已移除；45s 轮询替换为 60s 安全网单次探测

### 3. 生产级身份认证

- [x] 实现网关 JWT 签名验证（RS256/ES256，与内部 SSO 对齐）
- [x] `auth-context.ts` 增加 `trustJwtSub=false` 时的完整验签路径
- [x] 服务间认证：Hono ↔ 沙箱之间引入 mTLS 或短期服务令牌
- [x] 环境变量：`JWT_PUBLIC_KEY` 或 `JWKS_URL`
- [ ] 禁止浏览器直连 OpenCode（网络策略 / 反向代理规则）

> 参考：§5.1、§7.1
> 实现：`auth-context.ts`（jose JWKS/PEM 验签 + `INTERNAL_SERVICE_TOKEN` 服务间认证）；浏览器直连限制需配合运维网络策略落地

### 4. 用户-沙箱编排

- [x] 设计 `UserSandboxBinding` 持久化模型（数据库表或配置）
- [x] 实现沙箱创建接口（对接运维 API / Docker API）
- [x] 实现沙箱状态查询、休眠、回收流程
- [x] `store.ts` 中 `sandboxForUser()` 从内存生成改为查询真实绑定
- [x] 无沙箱时走创建/排队流程，而非默认 `sandbox-${userId}`

> 参考：§4.2、§6.1、§6.2
> 实现：`sandbox-binding.ts`（SandboxManager + SandboxProvider 接口 + JSON 持久化 + 生命周期状态机 creating→active→hibernated→recycled）

---

## P1 — 核心补齐

### 5. Bun Proxy 沙箱层

- [ ] 评估是否需要独立 Bun Proxy (:8080)，或将其职责合并到 Hono 层
- [ ] 若保留：实现 Bun Proxy（CORS、转发、`/skill/*` 路由）
- [ ] 若降级：在文档中明确说明「直连架构」替代方案并更新架构图
- [ ] 技能上传路径从本地文件系统操作改为经 Proxy 的 HTTP 上传

> 参考：§4.3、§2.2

### 6. OpenCodeClient 韧性策略

- [ ] 请求超时：为所有 `opencode-client.ts` 的 fetch 调用加 AbortController 超时
- [ ] 重试策略：对 5xx / 网络错误实现指数退避重试（建议最多 3 次）
- [ ] 熔断器：连续 N 次失败后短路，避免雪崩（可用简易状态机）
- [ ] 量化参数：超时 30s、重试间隔 1/2/4s、熔断阈值 5 次 / 恢复窗口 60s

> 参考：§4.2

### 7. 会话与数据持久化

- [ ] 选型：SQLite（单机）或 PostgreSQL（多实例）
- [ ] 迁移 `SessionStore` 从内存 Map + JSON 文件到数据库
- [ ] Session / Message / UserSandboxBinding 表结构设计
- [ ] 审计字段：`user_id`、`session_id`、`sandbox_id`、`trace_id`、`model_route`
- [ ] 日志留存周期配置化

> 参考：§5.2、§6.1

### 8. MCP 注册持久化与鉴权

- [ ] `McpRegistry` 从内存改为持久化存储
- [ ] MCP 管理端点增加独立鉴权（区分终端用户 vs 管理员）
- [ ] 沙箱侧 MCP 配置一致性校验

> 参考：§7.4

---

## P2 — 交付完善

### 9. 前端重构

- [ ] 组件拆分：Sidebar、ChatPanel、MessageBubble、SkillManager、PermissionDialog
- [ ] 引入样式方案（Tailwind CSS 或 CSS Modules）
- [ ] 添加 loading / 空状态 / 错误边界
- [ ] 消息列表虚拟滚动（长对话性能）
- [ ] 响应式布局适配

### 10. 部署与运维

- [ ] 创建 `deploy/` 目录
- [ ] Docker Compose：API + Web + OpenCode（本地联调用）
- [ ] Dockerfile：API 生产镜像、Web 静态构建 + Nginx
- [ ] K8s 清单或 Helm Chart（按内网规范）
- [ ] API 健康检查端点 `GET /healthz`

> 参考：§8

### 11. 共享类型层

- [ ] 创建 `packages/shared/` workspace
- [ ] 抽取 API 请求/响应类型（Session、Message、Skill、MCP 等）
- [ ] 前后端统一引用，消除类型重复定义

> 参考：§8

### 12. 测试覆盖

- [ ] API 单元测试：覆盖所有路由的正常/异常路径（目标 >80%）
- [ ] API 集成测试：真实 OpenCode 环境的端到端验证
- [ ] 前端单元测试：关键组件渲染与交互
- [ ] E2E 测试：Playwright / Cypress 覆盖核心用户流程
- [ ] CI 集成：GitHub Actions / 内部 CI 自动运行

### 13. 审计日志落盘

- [ ] Hono 中间件：请求/响应日志（含 `trace_id`、`user_id`、`session_id`）
- [ ] 日志格式化：结构化 JSON，便于 ELK / Loki 采集
- [ ] 沙箱侧日志与 Hono 日志通过 `trace_id` 关联
- [ ] 敏感字段脱敏规则

> 参考：§5.2

### 14. 错误码表文档

- [ ] 整理所有 `code` 字符串（`UNAUTHORIZED`、`NOT_FOUND`、`OPENCODE_REQUIRED` 等）
- [ ] 编写 HTTP 状态码 ↔ 业务码对照表
- [ ] 补充到 OpenAPI 或独立文档

> 参考：§7.3

---

## P3 — 长期增强

### 15. 金融投顾场景增强

- [ ] 话术与风险提示：输出侧规则引擎（模板、禁用项、强制声明）
- [ ] 引用与可解释性：投资建议结构化展示（知识库条目、法规片段编号）
- [ ] 可选人工复核队列

> 参考：§4.4

### 16. EventBus 水平扩展

- [ ] `SessionSseHub` 替换为 Redis Pub/Sub 或 NATS
- [ ] 支持多 API 实例部署下的 SSE 广播

### 17. Stargate 对接（可选）

- [ ] 若内网要求：工具执行与 SSE 接入 Stargate
- [ ] 接口与开关按内网规范定稿

> 参考：§4.3、§2.2

### 18. 运行时迁移

- [ ] 评估从 Node + tsx 迁移到 Bun 运行时
- [ ] 性能基准测试对比
- [ ] 更新启动脚本与部署配置

> 参考：§2.1、§8

---

## 工程债务

| 项目 | 说明 |
|------|------|
| CORS 硬编码 | 仅允许 `localhost:5173`，需改为环境变量配置 |
| 无速率限制 | 需引入 per-user / per-IP 限流中间件 |
| 15 个文件未提交 | 工作区与 HEAD 偏差大，需先提交形成基线 |
| `mock-agent.ts` 残留 | 若已废弃，应清理 |
| `store.ts` 保留 memory 模式 | `createSession()` 仍可创建非 OpenCode 会话，与「禁用 mock」矛盾 |
| 前端 `[perm]` 触发机制 | 消息中嵌入 `[perm]` 触发权限弹窗为调试手段，生产需移除 |
