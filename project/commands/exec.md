---
description: Execute a shell command on a remote host via the remote-workspace plugin
argument-hint: "<host|--active> <command...>"
---

# Exec

This command is provided by the remote-workspace plugin.

1. Parse $ARGUMENTS.
2. If no arguments are provided, ask for usage and stop.
3. If first token is `--active`:
- Call `remote_status`.
- Read `activeWorkspace.host` (and `activeWorkspace.cwd` if present).
- Use the remaining text as the command.
4. Otherwise:
- First token is `host`.
- Remaining text is the command.
5. If command text is empty, ask the user for a command and stop.
6. Call `remote_bash` with resolved host/command, and pass `cwd` when available.
7. Return exit code, stdout, and stderr clearly.
