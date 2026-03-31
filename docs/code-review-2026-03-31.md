# Code Review 评审报告

- **日期:** 2026-03-31
- **分支:** `agent-code`
- **范围:** 16 个文件，+1549 / -238 行（未提交变更）
- **模式:** no-spec（无 spec 文件，Acceptance Auditor 跳过）
- **评审层:** Blind Hunter + Edge Case Hunter

---

## Patch — 已全部修复 ✓

P1-P16 共 16 项已修复并通过测试，详见 git log。

---

## Defer — 既有问题，非本次变更引入（4 项）

### D1. 环境变量（API 密钥/密码）以明文 JSON 存储在 SQLite

- **来源:** blind
- **位置:** `apps/api/src/sqlite-mcp-registry.ts`（`env_json` 列）
- **描述:** MCP 服务器环境变量以未加密明文存储。这是整体架构选型问题，非本次变更特有。

### D2. Smithery skill detail 返回硬编码/空元数据

- **来源:** blind
- **位置:** `apps/api/src/marketplace-client.ts` ~第 272-286 行
- **描述:** `description: ''`、`default_branch: 'main'` 等为硬编码值。这是外部 CLI 能力限制的已知折衷。

### D3. `checkConsistency` 静默排除 stdio 服务器

- **来源:** blind+edge
- **位置:** `apps/api/src/sqlite-mcp-registry.ts` ~第 197 行
- **描述:** stdio 服务器为本地运行，不部署到沙箱，排除出一致性检查是合理设计。但缺少对 stdio 服务器健康状态的独立检查机制。

### D4. SSE `message.done` 事件中 `content` 类型未校验

- **来源:** edge
- **位置:** `apps/web/src/App.tsx` ~第 237-262 行
- **描述:** 如果上游序列化异常导致 content 为非字符串值，渲染可能出错。属于防御性编码范畴。

---

## 评审统计

| 类别 | 数量 | 状态 |
|------|------|------|
| **Patch**（可修复的代码问题） | **16** | **已全部修复** |
| **Defer**（既有/架构问题） | **4** | 待后续迭代 |
| **Reject**（噪音/误报） | **3** | — |
