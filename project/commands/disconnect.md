---
description: Disconnect one host or all active remote-workspace plugin connections
argument-hint: "[host]"
---

# Disconnect

This command is provided by the remote-workspace plugin.

1. Parse $ARGUMENTS as an optional host.
2. If host is provided, call `remote_disconnect` with that host.
3. If host is not provided, call `remote_disconnect` without arguments to close all tracked connections.
4. Call `remote_status` and report the resulting state.
