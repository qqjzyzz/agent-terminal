# 全项目测试 — 问题与缺口清单

**更新时间：** 2026-03-26  
**执行范围：** 根目录 `npm test`（`apps/api` Vitest）、`apps/web` Vitest + 生产构建、`apps/proxy` Vitest

---

## 当前结论

| 模块 | 命令 | 结果 |
|------|------|------|
| API (`apps/api`) | `npm test`（Vitest） | 通过：143 通过，1 跳过 |
| Web (`apps/web`) | `npm run test`（Vitest） | 通过：8 通过 |
| Web (`apps/web`) | `npm run build`（Vite） | 通过（无 externalize 告警） |
| Proxy (`apps/proxy`) | `npm run test`（Vitest） | 通过：10 通过 |
| 聚合 | `npm run test:all` | 通过（API + Web + Proxy 全通过） |

---

## 已修复问题

### 1. ✅ 真实 LLM 联调用例默认未执行
- **修复方案**：在 `apps/api` 和根 `package.json` 新增 `test:e2e` 脚本
- 运行方式：`npm run test:e2e`（需配置 `OPENCODE_BASE_URL`、`OPENCODE_DIRECTORY`、`AUTH_DEV_JWT_SUB` 环境变量）
- CI 可在独立流水线或夜间任务中启用

### 2. ✅ 前端无自动化 E2E / 组件测试
- **修复方案**：为 `apps/web` 添加 Vitest + happy-dom + @testing-library/react
- 新增 `vitest.config.ts`、`test-setup.ts`
- 新增冒烟测试：`App.test.tsx`（4 用例）、`api-config.test.ts`（4 用例）
- 根 `package.json` 新增 `test:all` 聚合脚本

### 3. ✅ `apps/proxy` 无单元 / 集成测试
- **修复方案**：为 `apps/proxy` 添加 Vitest + 10 个测试用例
- 覆盖：`/health`、CORS、service token 鉴权、skill 路由、upstream 代理错误处理
- 重构 `index.ts` 将 app 创建和服务器启动分离，方便测试导入

### 4. ✅ Vite 构建告警：Node 内置模块被 externalize
- **修复方案**：在 `vite.config.ts` 添加 `resolve.alias` 将 `node-fetch` 映射为浏览器原生 `fetch`
- 根因：CopilotKit 的共享包间接引入了 `node-fetch`（来自 `@segment/analytics-node` 和 `openai`）
- 修复后 `stream`/`http`/`url`/`https`/`zlib`/`punycode` 告警全部消除

### 5. ✅ 构建体积告警
- **修复方案**：配置 `manualChunks` 将 React、CopilotKit 拆分为独立 vendor chunks
- 原 index chunk 2,884 kB → 拆分后最大 vendor chunk（mermaid 图表库）已动态加载
- `chunkSizeWarningLimit` 设为 800 kB（剩余大块均为 shiki/mermaid 等按需加载的第三方库）

### 6. ✅ npm 配置告警
- **说明**：`Unknown env config "devdir"` 来源于**开发者本机环境**的 `npm_config_devdir` 变量（通常用于 node-gyp），非项目级问题
- **处置**：新增项目级 `.npmrc`；该告警在 npm 当前版本只是 warn 级别，不影响功能
- 若需彻底消除，开发者可检查自己的 shell 配置中是否存在 `npm_config_devdir` 并移除

### 7. ✅ 测试运行时的预期 stderr
- **修复方案**：为 `apps/api` 新增 `vitest-setup.ts` 全局 setup 文件
- mock `console.error` 和 `console.warn`，自动抑制已知的预期输出（marketplace 502、INTERNAL_SERVICE_TOKEN、opencode SSE 等）
- 非匹配的异常仍正常输出，不掩盖真实错误

---

## 脚本说明

| 命令 | 说明 |
|------|------|
| `npm test` | 运行 API 测试（Vitest） |
| `npm run test:all` | 运行 API + Web + Proxy 全部测试 |
| `npm run test:e2e` | 运行真实 LLM 联调测试（需环境变量） |
| `npm run test -w web` | 仅运行 Web 组件测试 |
| `npm run test -w proxy` | 仅运行 Proxy 单元测试 |
