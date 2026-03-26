本目录存放**完整上游仓库副本**，便于离线对照、打补丁或贡献回原项目；**不参与**根目录 `package.json` 的 npm workspaces 构建。

默认情况下，以下子目录被 `.gitignore` 忽略（常为嵌套 Git 仓库或体积过大），请在本地按需克隆：

```bash
git clone https://github.com/bmad-code-org/BMAD-METHOD.git vendor/BMAD-METHOD
# OpenCode：请使用你内网/团队约定的上游地址，例如官方 monorepo
```

- `BMAD-METHOD/` — BMad Method 文档与安装器源码
- `opencode-dev/` — OpenCode monorepo（与运行时 `OPENCODE_BASE_URL` 指向的进程对应，**不是**本路径自动生效）

产品应用代码在 `apps/`；BMad 已安装到仓库的配置在 `_bmad/` 与 `.cursor/skills/`。
