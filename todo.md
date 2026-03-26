# Agent Terminal — 待办（未完成项）

**依据：** `docs/project/agent-terminal-development.md` v0.2.1（§10 验收）、根目录 `stru.jpg` 架构基线。  
**测试基线（API，`npm test`）：** 138 passed · 1 skipped（`app.real-llm.test.ts`，需 `REAL_LLM_E2E=1`）。  
**最近整理：** 2026-03-26 — 已移除全部已完成条目，仅保留缺口与债务。

标记：`[ ]` 未开始 · `[~]` 部分完成 / 待收口

---

## 收口与部分完成（优先对齐叙事与可观测）

- [~] **对话链路无 mock**：`store.createSession`（memory）仍存在，与「HTTP 仅走 OpenCode」叙事冲突 — 删除、deprecated 或仅限测试入口。
- [~] **沙箱工具执行**：Bash/文件/MCP 实际执行依赖 OpenCode；业务侧已完成权限协商与事件编排。
- [~] **SSE**：`SessionSseHub` 单进程，未做水平扩展。
- [~] **模型路由**：无独立 LLM Gateway，经 `OPENCODE_BASE_URL` 走 OpenCode。
- [ ] **API 就绪探针**：主 API 需与编排/K8s 一致的探针（如 `GET /healthz`）；`apps/proxy` 已有 `GET /health`，与 API 层需统一约定。

---

## P2 — 交付与质量

### 前端

- [ ] 组件拆分、样式体系、loading / 错误边界、虚拟滚动、响应式。
- [ ] 移除生产环境不需要的 `[perm]` 等调试入口。

### 部署与仓库结构

- [ ] `deploy/`、Compose、Dockerfile；按需 K8s/Helm。
- [ ] `packages/shared/` workspace，前后端共享类型。

### 测试与 CI

- [ ] 前端单元测试（建议 Vitest + Testing Library）。
- [ ] E2E 主路径（创建会话 → 发消息 → 收回复），Playwright 或 Cypress。
- [ ] CI 固定执行测试；staging 上策略化跑 `REAL_LLM_E2E=1` + OpenCode。
- [ ] 补测（按需）：`/api/v1/copilotkit` handler、`session-persist` 回环、`DefaultSandboxProvider` 文件系统、`skills-service` 安装正路径、CORS OPTIONS 预检。

### 审计与契约

- [ ] 结构化请求日志、`trace_id` 与沙箱侧关联、脱敏规则（与现有 SQLite `audit_log` 衔接）。
- [ ] 错误码 `code` 与 HTTP 对照写入 OpenAPI 或独立文档；补登记 `POST /api/v1/agui`、`ALL /api/v1/copilotkit`；OpenAPI 版本与实现同步并纳入 CI。

---

## P3 — 长期 / 可选

- [ ] 金融投顾场景：话术/风险提示、可解释性、人工复核（§4.4）。
- [ ] EventBus：`SessionSseHub` → Redis / NATS。
- [ ] Stargate 内网对接（可选）。
- [ ] 运行时：Node + tsx → Bun（评估、基准、脚本与文档 §2.1/§8）。

---

## 工程债务（未解决）

- [ ] per-user / per-IP 速率限制。
- [ ] `mock-agent.ts` 无引用 — 删除或移至 `fixtures/`。
- [ ] Git：产品代码与技能/配置目录的提交基线（减少大量未跟踪文件带来的漂移）。
