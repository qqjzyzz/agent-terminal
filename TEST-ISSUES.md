# 全项目测试 — 问题与缺口清单

**更新时间：** 2026-03-26  
**执行范围：** 根目录 `npm test`（`apps/api` Vitest）、`apps/web` 生产构建

---

## 当前结论

| 模块 | 命令 | 结果 |
|------|------|------|
| API (`apps/api`) | `npm test`（Vitest） | 通过：143 通过，1 跳过 |
| Web (`apps/web`) | `npm run build`（Vite） | 通过（有构建告警，见下） |
| Proxy (`apps/proxy`) | 无 `test` 脚本 | 未覆盖 |

---

## 问题 / 风险列表

1. **真实 LLM 联调用例默认未执行**  
   - 文件：`apps/api/src/app.real-llm.test.ts`  
   - 条件：需 `REAL_LLM_E2E=1`，且配置 `OPENCODE_BASE_URL`、`OPENCODE_DIRECTORY`、`AUTH_DEV_JWT_SUB` 等。  
   - 影响：CI 默认不验证与 OpenCode 的真实端到端链路。

2. **前端无自动化 E2E / 组件测试**  
   - `apps/web` 未安装 Playwright、Vitest 浏览器模式或 Cypress，无 `test` 脚本。  
   - 影响：UI 与用户流程仅靠手工或生产监控验证。

3. **`apps/proxy` 无单元 / 集成测试**  
   - 仅有 `dev`/`start`（Bun）。  
   - 影响：代理行为变更无回归保护。

4. **Vite 构建告警：Node 内置模块被 externalize**  
   - 与依赖链中的 `node-fetch` / `whatwg-url` 等相关，构建仍成功。  
   - 建议：评估是否应替换浏览器侧 HTTP 客户端或调整打包策略，避免运行时隐患。

5. **构建体积告警**  
   - 部分 chunk > 500 kB（Vite 提示）。  
   - 影响：首屏与缓存策略；非测试失败，属性能债。

6. **npm 配置告警**  
   - 日志中出现 `Unknown env config "devdir"`（环境级 npm 配置）。  
   - 影响：未来 major 版本可能不再兼容；需在开发者机器或 CI 的 npm 配置上处理。

7. **测试运行时的预期 stderr**  
   - 如 marketplace 502 日志、`INTERNAL_SERVICE_TOKEN` 未设置提示等，来自用例对异常路径的覆盖，**不是失败**。  
   - 若需更干净的 CI 日志，可后续对测试 logger 做 mock。

---

## 建议的下一步（可选）

- 为 `apps/web` 增加 Playwright（或 Vitest + happy-dom）冒烟用例，并在根 `package.json` 增加聚合测试脚本。  
- 为 `apps/proxy` 增加最小 Vitest/Bun test 覆盖核心路由。  
- 在独立流水线或夜间任务中启用 `REAL_LLM_E2E=1` 联调任务（需稳定 OpenCode 环境）。
