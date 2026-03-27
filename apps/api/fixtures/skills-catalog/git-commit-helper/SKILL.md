---
name: Git 提交信息助手
description: 根据变更内容撰写符合 Conventional Commits 的提交说明（中文项目友好）
---

# Git 提交信息助手

在用户准备提交代码、需要写 commit message 或审查他人提交说明时使用本技能。

## 工作流

1. **确认范围**：用 `git status` / `git diff`（或用户粘贴的摘要）弄清「改了什么、为什么改」。
2. **选择类型**（`type`）：从下列中选一个最贴切的；拿不准时优先 `fix` 或 `refactor`，不要为了「好看」滥用 `feat`。
   - `feat`：用户可见的新能力或新接口
   - `fix`：缺陷修复
   - `docs`：仅文档
   - `style`：格式、缺分号等不改变行为的调整
   - `refactor`：重构且无行为变化
   - `perf`：性能优化
   - `test`：测试相关
   - `chore`：构建、脚本、依赖等杂项
3. **可选 scope**：若项目有模块边界，用简短英文或 kebab-case（如 `api`、`skills-service`）。
4. **撰写 subject（第一行）**
   - 格式：`<type>(<scope>): <subject>`（无 scope 时省略括号）
   - 使用祈使语气，**不要**以句号结尾
   - 英文或中文均可，与仓库惯例保持一致；同一 PR 内风格统一
   - 总长度建议 ≤ 72 字符
5. **正文（可选）**：解释「动机、取舍、影响面」；多行时用空行与 subject 分隔。
6. **Breaking change（可选）**：若在正文末或单独段落写 `BREAKING CHANGE:`，说明不兼容点与迁移方式。

## 输出格式

先给出 **推荐的一条 subject**（可直接复制），必要时再给出 **带正文** 的完整示例。若变更混杂，建议拆成多次提交并说明拆分理由。

## 自检清单

- [ ] type 与 diff 实际内容一致  
- [ ] subject 无冗余前缀（如「修复」「update」重复 type 语义）  
- [ ] 涉及 issue 时按项目规范是否附带编号（如 `#123`）
