---
description: Connect to a remote host; when host is omitted, list selectable hosts from ~/.ssh/config
argument-hint: "[host_or_index] [workspace_path]"
---

# Connect

This command is provided by the remote-workspace plugin.

1. Parse $ARGUMENTS:
- First token is `host_or_index` (optional).
- Remaining text is optional workspace path.
2. Always call `remote_status` first and extract hosts from `hosts` field.
3. If `host_or_index` is missing:
- Print a numbered host list as selectable options.
- Format each option as: `index. host_name (connected/disconnected)`.
- Ask the user to run `/remote-workspace:connect <index>` or `/remote-workspace:connect <host>`.
- Stop without connecting.
4. If `host_or_index` is a positive integer, resolve it to the corresponding host in the displayed list.
- If index is out of range, show valid options and stop.
5. If `host_or_index` is not an integer, treat it as host alias directly.
6. Call `remote_connect` with resolved host and optional path.
7. If a path is provided, call `remote_list_dir` with the same host/path to verify access.
8. Call `remote_status` and summarize active workspace and connection state.
9. Remind the user to use `/remote-workspace:status`, `/remote-workspace:exec`, and `/remote-workspace:disconnect` next.
