# Claude Remote Workspace Plugin

这个仓库最重要的是安装流程。下面是给使用者的最短可执行步骤。

## 快速安装

本项目代码在 `project/` 目录，安装源也必须指向 `project/`。

### 1. 准备环境

- macOS 或 Linux
- Node.js >= 20
- 本机可用 `claude` 命令
- 本机可用 `ssh` 命令
- `~/.ssh/config` 至少有一个可连接的 Host

可选检查：

```bash
claude --version
node -v
ssh -V
```

### 2. 拉取代码并构建

```bash
git clone https://github.com/damionfan/claude-remote-workspace-plugin.git
cd claude-remote-workspace-plugin/project
npm install
npm run typecheck
npm run build
```

### 3. 注册本地 marketplace

```bash
cd ..
claude plugins marketplace add "$(pwd)/project" --scope user
```

### 4. 安装插件

```bash
claude plugins install remote-workspace@remote-workspace-local --scope user
```

### 5. 验证安装

```bash
claude plugins list
claude mcp list
```

看到 `remote-workspace` 就表示安装成功。

## 使用命令

在 Claude Code 中使用以下命令：

- `/remote-workspace:connect`
- `/remote-workspace:status`
- `/remote-workspace:exec`
- `/remote-workspace:disconnect`

注意：必须使用带命名空间前缀的命令，不是 `/connect`。

## 更新与卸载

更新：

```bash
claude plugins update remote-workspace@remote-workspace-local --scope user
```

卸载：

```bash
claude plugins uninstall remote-workspace --scope user
```

## 常见问题

### 看不到命令

1. 确认 `claude plugins list` 里有 `remote-workspace`
2. 确认你输入的是 `/remote-workspace:connect`
3. 更新后重启 Claude 会话

### 提示找不到插件源

通常是路径不对。请确认 marketplace add 指向的是仓库下的 `project/`。
