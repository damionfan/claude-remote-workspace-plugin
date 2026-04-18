---
name: remote-workspace
description: Use when working on SSH-hosted files or commands from Claude Code; provides remote-workspace namespaced slash commands and remote_* MCP tools
---

# Remote Workspace

Operate on remote SSH hosts as first-class Claude Code workspaces.

## Commands From This Plugin

- `/remote-workspace:connect <host> [workspace_path]`
- `/remote-workspace:status`
- `/remote-workspace:exec <host|--active> <command...>`
- `/remote-workspace:disconnect [host]`

Connect host selection behavior:

- Running `/remote-workspace:connect` without arguments should show numbered host options from ~/.ssh/config.
- You can then connect by index or host alias.

These commands are from the remote-workspace plugin (not Claude built-ins such as `/remote-env`).

## Recommended Flow

1. Connect with `/remote-workspace:connect`.
2. Check state with `/remote-workspace:status`.
3. Run commands with `/remote-workspace:exec`.
4. Disconnect with `/remote-workspace:disconnect` when done.

## Tooling Rules

When remote workspace operations are intended, use these tools:

- `remote_connect`
- `remote_disconnect`
- `remote_status`
- `remote_list_dir`
- `remote_file_read`
- `remote_file_write`
- `remote_bash`
- `remote_bash_stream`

Do not use local filesystem/bash tools for remote host operations.

## V1 Limits

- OpenSSH ControlMaster transport only
- 10MB max per file read/write
- Streaming command output is currently buffered fallback in `remote_bash_stream`
