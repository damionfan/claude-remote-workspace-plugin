# Claude Remote Workspace Plugin — Product Requirements Document

**Version:** 1.1  
**Date:** 2026-04-17  
**Author:** shengyu  
**Status:** Interview-refined (v1.0-draft → v1.1 via deep-interview spec at `.omc/specs/deep-interview-remote-workspace-plugin.md`, ambiguity 8.75%)  

---

## 1. Document Purpose

This PRD defines the requirements for a Claude Code plugin that enables users to treat a remote SSH-accessible machine as a first-class development workspace. The plugin bridges the gap between "local AI" (Claude Code running on the user's Mac/PC) and "remote code" (projects, toolchains, and execution environments residing on an air-gapped or internal server).

---

## 2. Problem Statement

### 2.1 Current Pain Points
1. **No native remote workspace support in Claude Code CLI**  
   Unlike VS Code Remote-SSH, Claude Code CLI cannot "connect" to a remote host and operate within its filesystem as if it were local.

2. **High-friction file operations**  
   Reading or editing a remote file requires composing `ssh host 'cat ...'` or `ssh host 'sed ...'` commands. This is error-prone, slow, and incompatible with Claude Code's native `Read`/`Edit` tools.

3. **SSH connection explosion**  
   Every `Bash` tool call that targets a remote host opens a new SSH session (unless ControlMaster is manually configured). This triggers security rate-limiting and firewall alerts.

4. **Remote offline hosts cannot run Claude Code**  
   GPU servers, secure enclaves, and embedded workstations often have no outbound internet access. Installing and authenticating Claude Code CLI on these machines is impossible.

5. **Context fragmentation**  
   stdout, stderr, logs, and stack traces produced on the remote machine do not naturally flow into the local Claude Code conversation. The user must manually copy-paste outputs, breaking the AI's reasoning loop.

### 2.2 Target Scenario
- **Local machine:** macOS / Windows / Linux running Claude Code CLI (requires internet).
- **Remote machine:** Ubuntu workstation (e.g., `g15`) accessible only via SSH, **no internet access**.
- **User goal:** Open `~/tile-v5-dse` on `g15`, ask Claude to "run tests and fix failures," and have the AI read files, edit code, run commands, and interpret errors **entirely within `g15`'s environment** while the AI itself remains on the local machine.

---

## 3. Product Vision

> **"Remote Workspace for Claude Code"** allows users to select a remote host and a working directory, after which Claude Code treats that remote environment as its active context—reading files, editing code, executing commands, and streaming output back into the local conversation, all over a single persistent SSH connection.

### 3.1 Guiding Principles
1. **Local AI, remote context.** The LLM runs locally; the filesystem and shell run remotely.
2. **Zero remote installation.** The remote host only needs an SSH server and standard UNIX tools.
3. **Single connection, multiplexed channels.** All file I/O and shell execution reuse one SSH ControlMaster connection.
4. **First-class UX.** Selecting a remote workspace should feel as natural as `cd /path`.
5. **Explicit but seamless.** The AI and the user should always know "where" the active context is, but switching contexts should be frictionless.

---

## 4. Target Users & Scenarios

| Persona | Scenario | Why this plugin matters |
|---------|----------|------------------------|
| **GPU/ML Engineer** | Training scripts and CUDA toolchains live on a headless Linux server. | Avoids copying multi-GB datasets to local disk; lets Claude fix runtime errors directly on the GPU host. |
| **Hardware/RTL Developer** | EDA tools (Verilog simulators, synthesis) are license-locked to a workstation. | Eliminates the need for local EDA installs; AI can iterate on RTL and run simulations remotely. |
| **Enterprise/Secure Developer** | Source code resides in an air-gapped network segment. | Keeps code on the secure host while the AI assistant runs on the user's laptop. |
| **Embedded Engineer** | Cross-compilation toolchains are pre-configured on a specific build server. | AI can debug build failures and flash scripts without polluting the local machine. |

---

## 5. Core Functional Requirements

### 5.1 Host Management (FR-01 — FR-04)

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-01 | **SSH Target Picker (primary):** On `/remote connect`, the plugin parses `~/.ssh/config` and presents an interactive pick-list of all `Host` entries. **`~/.ssh/config` IS the registry.** Selecting an entry is sufficient to initiate a connection — no separate registration step. | P0 |
| FR-02 | **Manual Host Entry (fallback):** The picker includes an "Other..." option that accepts an ad-hoc SSH connection string (e.g., `user@10.0.0.5`, `user@bastion:22`). Manually-entered hosts are optionally appended to `hosts.json` for quick-pick on next use. | P1 |
| FR-03 | **Host Validation:** On connection, the plugin validates SSH reachability and ControlMaster socket health (`ssh -O check`). Failures produce an actionable error pointing at `~/.ssh/config` (`ControlMaster auto`, `ControlPath`, `ControlPersist`). | P0 |
| FR-04 | **Host Persistence (M2+):** `~/.claude/plugins/claude-remote-workspace/hosts.json` stores only manually-entered hosts from FR-02 that the user chose to persist. Hosts living in `~/.ssh/config` are **not** mirrored into `hosts.json`. | P1 |

### 5.2 Workspace Selection (FR-05 — FR-08)

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-05 | **Directory Selection:** After selecting a host, the user can browse and select a remote working directory (e.g., `/home/shengyu/tile-v5-dse`). | P0 |
| FR-06 | **Quick-Open Recent:** Recently used remote workspaces appear in a quick-pick list. | P1 |
| FR-07 | **Workspace Validation:** The plugin confirms the directory exists and is readable/writable before entering the workspace. | P0 |
| FR-08 | **Git-Aware Default:** If the user's current local directory is a git repo, the plugin can suggest the same path on the remote host if it exists. | P2 |

### 5.3 Transparent File Operations (FR-09 — FR-12)

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-09 | **Remote Read:** The plugin's MCP tool `remote_file_read` reads files from the active remote workspace over SFTP (reusing the ControlMaster connection). The plugin skill instructs the AI to call `remote_file_read` instead of the native `Read` tool whenever a remote workspace is active; native `Read` continues to target the local machine. **Tool interaction model: dedicated MCP tools only — no interception or rewriting of native tools.** | P0 |
| FR-10 | **Remote Edit/Write:** The plugin's MCP tool `remote_file_write` writes files to the active remote workspace over SFTP without local file-system mounting. The skill routes the AI to call `remote_file_write` instead of native `Edit`/`Write` whenever a remote workspace is active. | P0 |
| FR-11 | **Atomic Writes:** File writes are staged remotely (e.g., `.filename.claude-tmp`) and atomically moved into place via `rename` to avoid corrupting running processes. | P0 |
| FR-12 | **Large File Refusal (V1):** Files larger than 10 MB are **refused** with a clear error ("file exceeds 10MB V1 limit; use scp manually"). Chunked/base64 streaming for large binaries is deferred to V2+. | P1 |

### 5.4 Command Execution & Output Streaming (FR-13 — FR-17, FR-23)

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-13 | **Remote Bash:** The plugin's MCP tools `remote_bash` and `remote_bash_stream` execute commands inside the remote workspace directory. The skill instructs the AI to call these instead of the native `Bash` tool whenever a remote workspace is active; native `Bash` continues to target the local machine. | P0 |
| FR-14 | **Real-Time Output Streaming:** Long-running commands (simulations, builds, tests) stream stdout/stderr back to the local Claude Code conversation in real time or near-real time. | P0 |
| FR-15 | **Exit Code Capture:** The plugin captures and returns the remote command's exit code so the AI can reason about success vs. failure. | P0 |
| FR-16 | **Environment Preservation:** The remote shell sources the user's `.bashrc`/`.zshrc` and preserves `PATH`, `CUDA_HOME`, `CONDA_DEFAULT_ENV`, etc. | P1 |
| FR-17 | **PTY Allocation (Optional):** Interactive commands that require a TTY can request PTY allocation explicitly. | P2 |
| FR-23 | **Remote Exec Slash Command:** Users can run arbitrary remote shell commands via `/remote exec <command>`. The command string is forwarded verbatim (no re-parsing, no escaping beyond shell quoting) to `remote_bash`, multiplexed over the active ControlMaster connection. Examples: `/remote exec ls -la ~/someproj`, `/remote exec cat train.py`, `/remote exec ps aux \| grep python`. Output is captured and returned inline; for long-running commands the skill may route the call to `remote_bash_stream` instead. Requires an active remote workspace; errors clearly if none. **Lands in M2** (depends on `remote_bash`). | P0 |

### 5.5 Context Awareness & UI (FR-18 — FR-22)

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-18 | **Status Indicator:** The Claude Code prompt/status line shows the active remote context, e.g., `[g15:~/tile-v5-dse]`. | P0 |
| FR-19 | **Context Switching:** Users can switch back to "local" mode or to another remote workspace with a single command. | P0 |
| FR-20 | **AI Awareness:** When a remote workspace is active, the system prompt injected to Claude includes the remote host name, OS, and workspace path so the AI knows where it is operating. | P1 |
| FR-21 | **Error Attribution:** If a remote command fails, the error message clearly states it occurred on the remote host (host name + working directory). | P1 |
| FR-22 | **Disconnect Recovery:** If the SSH connection drops, the plugin attempts to reconnect automatically and informs the user. | P2 |

---

## 6. Non-Goals (Explicitly Out of Scope)

| ID | Description | Rationale |
|----|-------------|-----------|
| NG-01 | **FUSE/sshfs mounting.** We will not mount the remote filesystem into the local OS. This avoids kernel-extension dependencies, inotify issues, and file-locking edge cases. | The plugin operates at the SSH protocol layer, not the VFS layer. |
| NG-02 | **Remote Claude Code installation.** The plugin does not install or run Claude Code CLI on the remote host. | The remote host may be air-gapped or restricted. |
| NG-03 | **Multi-user collaboration on the same host.** Concurrent editing by multiple local Claude Code instances targeting the same remote file is undefined behavior in V1. | Complexity too high for MVP. |
| NG-04 | **GUI file browser.** Directory selection is CLI-based (auto-complete or tree listing), not a graphical file manager. | Keeps the plugin aligned with Claude Code's terminal-first UX. |
| NG-05 | **Port forwarding / tunnel management.** While useful, port tunnels are out of scope for V1. | Can be added later without architectural changes. |

---

## 7. Technical Architecture

### 7.1 High-Level Diagram

```
┌─────────────────────────────────────────────────────────────────────┐
│                    Local Machine (macOS/Win/Linux)                 │
│  ┌─────────────────┐    plugin.json / skill / commands             │
│  │  Claude Code    │────────────────────────────────────────┐      │
│  │  CLI (Node.js)  │                                        │      │
│  └────────┬────────┘                                        │      │
│           │  1. MCP tool calls                              │      │
│           ▼                                                  │      │
│  ┌─────────────────┐    2. stdio/jsonrpc                     │      │
│  │  MCP Server     │────────────────────────────────────────┘      │
│  │  (Node / TS)    │                                               │
│  └────────┬────────┘                                               │
│           │  3. subprocess ssh / sftp (ControlMaster multiplex)    │
│           ▼                                                        │
│  ┌─────────────────┐                                               │
│  │  SSH Connection │◄──── persistent multiplexed channel ───────►  │
│  │  (Local Socket) │                                               │
│  └─────────────────┘                                               │
└─────────────────────────────────────────────────────────────────────┘
                                │
                                │ 4. SSH Protocol (single TCP conn)
                                ▼
┌─────────────────────────────────────────────────────────────────────┐
│                         Remote Machine (g15)                       │
│  ┌─────────────────┐                                               │
│  │  sshd           │                                               │
│  └────────┬────────┘                                               │
│           │  5. spawn shell / sftp subsystem                       │
│           ▼                                                        │
│  ┌─────────────────┐    6. file I/O + command execution            │
│  │  Workspace      │    /home/shengyu/tile-v5-dse                  │
│  │  Directory      │                                               │
│  └─────────────────┘                                               │
└─────────────────────────────────────────────────────────────────────┘
```

### 7.2 Component Breakdown

#### A. Claude Code Plugin Manifest (`plugin.json`)
- Declares the MCP server entrypoint.
- Declares a skill (`remote-workspace`) for onboarding and context-switching.
- Declares slash commands: `/remote connect`, `/remote disconnect`, `/remote status`.

#### B. MCP Server (`server.ts`)
A lightweight **Node.js process** (TypeScript source compiled to `dist/server.js`) started by Claude Code via the plugin manifest. Implemented with `@modelcontextprotocol/sdk` (first-party MCP SDK; same stack as OMC and the `claude-plugins-official` examples). It exposes the following tools:

| Tool Name | Input Schema | Behavior |
|-----------|--------------|----------|
| `remote_file_read` | `{ "host_id": "g15", "path": "rtl/foo.v", "offset": 0, "limit": 100 }` | Reads a remote file over SFTP and returns content. |
| `remote_file_write` | `{ "host_id": "g15", "path": "rtl/foo.v", "content": "..." }` | Writes (atomically) over SFTP. |
| `remote_bash` | `{ "host_id": "g15", "cwd": "~/tile-v5-dse", "command": "make sim", "timeout": 120 }` | Executes a shell command and returns stdout, stderr, exit_code. |
| `remote_bash_stream` | `{ "host_id": "g15", "cwd": "~/tile-v5-dse", "command": "make sim" }` | Returns a stream handle; local wrapper polls for chunks. |
| `remote_list_dir` | `{ "host_id": "g15", "path": "/home/shengyu" }` | Returns directory tree for workspace selection UI. |
| `remote_status` | `{ "host_id": "g15" }` | Returns connection health, OS info, and active shell environment. |

**Note on prior art:** `~/.claude/remote-exec.sh` (a user-side helper that executes remote bash via tmux + OpenSSH ControlMaster) validated the single-connection UX but is **not** imported, wrapped, or depended on by this plugin. V1 is a standalone Node/TypeScript MCP server that manages its own ControlMaster-backed connections.

#### C. SSH Connection Manager (`conn.ts`)
- Manages OpenSSH connections via Node `child_process.spawn` to the system `ssh` / `sftp` binaries; the transport reuses an existing ControlMaster socket.
- **V1: OpenSSH ControlMaster is the sole transport.** No Paramiko, no `ssh2`-as-replacement. No third-party SSH library on the connection path.
- On connect, verifies the ControlMaster socket is healthy via `ssh -O check`. If unhealthy or missing, fails fast with an explicit config hint.
- Ensures that file reads (SFTP subsystem via `sftp` subprocess or `ssh2-sftp-client` reusing the ControlPath) and shell execs multiplex over the same underlying SSH connection — strict single-connection invariant.
- **Dependency policy:** stdlib-only where practical. `@modelcontextprotocol/sdk` is the one required external dependency; `ssh2-sftp-client` is considered optional (only if subprocess `sftp` proves inadequate for atomic-write streaming).

#### D. Local State Store
- `~/.claude/plugins/claude-remote-workspace/hosts.json` — registered hosts and their connection parameters.
- `~/.claude/plugins/claude-remote-workspace/sessions.json` — currently active workspace per Claude Code session.

### 7.3 Transport Strategy

**V1: OpenSSH ControlMaster only.** No silent fallback. If the ControlMaster socket is missing or unhealthy on `/remote connect`, the plugin fails with an explicit error pointing the user at `~/.ssh/config` (`ControlMaster auto`, `ControlPath`, `ControlPersist`).

| Strategy | V1 status | When reconsidered |
|----------|-----------|-------------------|
| **OpenSSH ControlMaster** | **Required** | — |
| **Paramiko** | Deferred | When V1 expands to Windows local (no native ControlMaster) |
| **Plumbum / Fabric** | Deferred | If advanced workflow needs emerge |

**V1 decision (rationale):** macOS-only V1 has reliable native ControlMaster; a single transport simplifies connection-management code and is what lets V1 hit the strict latency budgets in §11.1. Paramiko returns when Windows local support lands.

### 7.4 Phase 0 Spike — MCP Server Lifecycle

Before implementation, a spike must resolve the known-unknown around MCP server process lifecycle in the current Claude Code build:

- **Q1:** Is the MCP server process long-lived across tool calls, or restarted between calls?
- **Q2:** If not long-lived, what's the persistence mechanism for the ControlMaster socket path and plugin state across MCP server restarts?
- **Deliverable:** A short write-up (e.g., `.omc/research/mcp-lifecycle.md`) with evidence (strace/log excerpt or docs citation) and a go/no-go decision on whether the "single persistent connection" invariant is achievable as designed. If no-go, V1 must add a connection-resume mechanism (e.g., stash `ControlPath` in `sessions.json`, reattach via `ssh -O check` on every tool call).

---

## 8. Integration with Claude Code Plugin System

Based on the official plugin directory structure (`anthropics/claude-plugins-official`), this plugin will ship as:

```
claude-remote-workspace/
├── .claude-plugin/
│   └── plugin.json          # Plugin metadata & MCP server declaration
├── commands/
│   ├── connect.json         # /remote connect
│   ├── disconnect.json      # /remote disconnect
│   ├── status.json          # /remote status
│   └── exec.json            # /remote exec <command>   (M2)
├── skills/
│   └── remote-workspace.md  # Skill prompt for onboarding & context switching
├── src/
│   ├── server.ts            # MCP server entrypoint (uses @modelcontextprotocol/sdk)
│   ├── conn.ts              # SSH connection manager (ssh/sftp subprocess)
│   ├── sftp_ops.ts          # File I/O helpers
│   └── shell_ops.ts         # Remote execution helpers
├── dist/                    # Compiled JS output (shipped to users)
│   └── server.js
├── package.json
├── tsconfig.json
└── README.md
```

### 8.1 Plugin Manifest (`plugin.json`)
```json
{
  "id": "claude-remote-workspace",
  "name": "Remote Workspace",
  "version": "0.1.0",
  "description": "Operate on remote SSH hosts as first-class Claude Code workspaces.",
  "entrypoints": {
    "mcp": {
      "command": "node",
      "args": ["${plugin_dir}/dist/server.js"]
    }
  },
  "commands": ["connect", "disconnect", "status", "exec"],
  "skills": ["remote-workspace"]
}
```

### 8.2 Skill Activation Flow
When the user types `/remote connect`, the skill:
1. Lists registered hosts (or guides the user to add one).
2. Prompts the user to pick a host.
3. Runs `remote_list_dir` to let the user browse and select a workspace directory.
4. Runs `remote_status` to validate the environment.
5. Updates the session state and instructs the system:  
   `"From now on, treat ${host}:${cwd} as the active workspace. File reads and bash commands target this remote context unless explicitly prefixed with 'local:'."`

---

## 9. User Experience Flows

### 9.1 Happy Path: Connect → Work → Disconnect

```
User: /remote connect
Claude: Which host?
        [g15] [lab-server] [Add new host...]
User: [g15]
Claude: Connecting to g15... OK.
        Select a workspace directory:
        [~/tile-v5-dse] [~/gpuCode] [~/FHESim] [Browse...]
User: [~/tile-v5-dse]
Claude: Workspace active: [g15:~/tile-v5-dse]
        Remote OS: Ubuntu 22.04 | Shell: bash | Python: 3.10 | Git: clean

User: Read rtl/TopModule.v
Claude: (runs remote_file_read on g15) ...

User: Run the simulation and fix any errors
Claude: (runs remote_bash_stream "make sim" on g15)
        <streams stdout/stderr into conversation>
        <analyzes error, runs remote_file_edit, reruns simulation>

User: /remote disconnect
Claude: Disconnected from g15. Back to local context.
```

### 9.2 Error Path: Connection Failure

```
User: /remote connect g15
Claude: ⚠️  Failed to connect to g15.
        Reason: Connection closed by remote host (port 22).
        Suggestions:
        [Check SSH config] [Retry] [Diagnose with ssh -v]
```

### 9.3 Mixed Mode: Explicit Local Override

Even when a remote workspace is active, users can still target the local machine:

```
User: local: Read ~/.bashrc
Claude: (runs local Read tool, bypassing remote context)
```

---

## 10. Security & Privacy Considerations

| Concern | Mitigation |
|---------|------------|
| **Credential storage** | Host credentials (passwords) are **never** stored. Only connection metadata (host, user, port, identity file path) is saved in `hosts.json`. Private keys remain in `~/.ssh/`. |
| **SFTP atomic writes** | All remote writes use a temp-file + rename pattern to prevent half-written files from being read by concurrent processes. |
| **Command injection** | The MCP server passes commands verbatim to the remote shell **without interpretation** (no string concatenation with user input). It is the remote shell's responsibility to handle arguments safely. |
| **Session isolation** | Each Claude Code session has its own active workspace state. One session cannot accidentally modify another session's remote context. |
| **No remote telemetry** | The remote host runs no proprietary binary; there is no outbound network traffic initiated by the plugin on the remote side. |

---

## 11. Acceptance Criteria

### 11.0 Delivery Milestones

V1 ships incrementally as two sub-milestones. **M1 must ship and be demo-able before M2 work begins.**

#### Milestone 1 — Walking Skeleton (Connect + Pick Workspace)

**Goal:** Prove the onboarding flow end-to-end without any file I/O or shell execution.

**Scope:** `/remote connect`, SSH target picker from `~/.ssh/config`, ControlMaster connection, remote folder browser, status-line update, `/remote disconnect`.

**Tools required in M1:**
- `remote_list_dir` — directory browsing for workspace picker
- `remote_status` — OS + shell environment readout after connect

**Tools NOT in M1 (deferred to M2):** `remote_file_read`, `remote_file_write`, `remote_bash`, `remote_bash_stream`

**M1 Scenario:**
1. User runs `/remote connect`.
2. Plugin parses `~/.ssh/config`; picker shows all `Host` entries (plus "Other..." for manual entry).
3. User selects `g15`.
4. Plugin verifies ControlMaster socket via `ssh -O check` — on failure, shows config hint.
5. `remote_status` runs; plugin displays remote OS, shell, and current user's `$HOME`.
6. Plugin lists top-level directories under `$HOME` via `remote_list_dir`; user navigates and selects `~/someproj`.
7. Status line shows `[g15:~/someproj]`; session state updated.
8. User runs `/remote disconnect`; status line returns to local context.

**M1 Pass Criteria (subset of V1):**

| # | Criterion | Measurement |
|---|-----------|-------------|
| M1-01 | Picker lists every `Host` entry from `~/.ssh/config` (excluding wildcards like `Host *`). | Observed against a test `~/.ssh/config` |
| M1-02 | "Other..." allows manual entry of `user@host[:port]`. | Manual test |
| M1-03 | On connect, exactly **one** SSH connection to the remote is active. | `lsof -i \| grep <remote>:22` returns 1 ESTABLISHED session |
| M1-04 | ControlMaster socket missing → actionable error citing `~/.ssh/config`. | Negative test |
| M1-05 | `/remote connect` cold-start (picker shown → workspace-active status line) **< 2 s** against `g15`. | Timed |
| M1-06 | `remote_list_dir` round-trip on a directory with ≤100 entries **< 500 ms**. | Instrumented |
| M1-07 | Status line reflects the active `[host:cwd]` while workspace is active. | Observed |
| M1-08 | `/remote disconnect` cleanly releases state; subsequent tool calls target local machine. | Observed |

**M1 ships when all M1-01..M1-08 pass on `g15`.**

#### Milestone 2 — Golden Path (File I/O + Bash Streaming + /remote exec)

Adds `remote_file_read`, `remote_file_write` (atomic), `remote_bash`, `remote_bash_stream`, and the `/remote exec <command>` slash command (FR-23). Completes the canonical acceptance scenario in §11.1.

**M2 Pass Criteria (additive on top of M1):**

| # | Criterion | Measurement |
|---|-----------|-------------|
| M2-01 | `/remote exec ls -la ~/someproj` returns directory listing via `remote_bash` within the active workspace. | Observed |
| M2-02 | `/remote exec` fails with a clear error when no remote workspace is active. | Negative test |
| M2-03 | `/remote exec` forwards the command string verbatim (shell metacharacters such as `\|`, `>`, `&&` reach the remote shell unaltered). | `/remote exec ps aux \| grep python` returns piped output |
| M2-04 | All §11.1 AC-01..AC-12 pass on `g15`. | Golden-path run |

---

### 11.1 MVP (V0.1) — Golden-Path Acceptance

V1 is accepted when the canonical **edit-and-run-Python-on-GPU-host** scenario passes end-to-end:

**Pre-conditions:**
- macOS local host with Claude Code CLI installed.
- Linux remote host (e.g., `g15`) with SSH key-based access and pre-configured OpenSSH ControlMaster in `~/.ssh/config`.
- A PyTorch project on the remote at `~/someproj` that crashes with CUDA OOM at default batch size.

**Scenario steps:**
1. User runs `/remote connect g15`.
2. User selects remote workspace `~/someproj` from a quick-pick list.
3. Status line shows `[g15:~/someproj]`; AI context includes remote OS, shell, workspace path.
4. User: *"fix the CUDA OOM crash in training and get it started."*
5. Claude calls `remote_bash_stream` → `python train.py` streams tqdm output + OOM traceback into the local conversation.
6. Claude calls `remote_file_read` on the training script, identifies the batch-size line.
7. Claude calls `remote_file_write` with an edited script (smaller batch size), atomic temp-file + rename.
8. Claude re-runs `remote_bash_stream` → training starts, tqdm progress bar streams back.
9. User runs `/remote disconnect`.

**Pass criteria (all must hold):**

| # | Criterion | Measurement |
|---|-----------|-------------|
| AC-01 | End-to-end completes with no manual `ssh`/`scp`/`cat` by the user. | Observed in transcript |
| AC-02 | Exactly **one** SSH connection to the remote is used throughout. | `lsof -i | grep <remote>:22` returns 1 ESTABLISHED session for the duration |
| AC-03 | Golden-path total wall-clock on `g15` ≤ **60 s** (excluding training warm-up). | Timed |
| AC-04 | Streaming first-byte latency (remote stdout → local display) **< 500 ms**. | Instrumented in `remote_bash_stream` |
| AC-05 | `remote_file_read` round-trip for a 100 KB file **< 300 ms**. | Instrumented |
| AC-06 | `/remote connect` cold-start (command → workspace-active status line) **< 2 s**. | Timed |
| AC-07 | `remote_bash` / `remote_bash_stream` returns correct exit code. | Non-zero on failure, zero on success |
| AC-08 | Remote shell preserves `PATH`, `CUDA_HOME`, `CONDA_DEFAULT_ENV` (via `.bashrc`/`.zshrc`). | `remote_status` + test command |
| AC-09 | Atomic write: concurrent reader from a separate SSH session never sees a half-written byte during a 1 MB `remote_file_write`. | Test harness |
| AC-10 | On remote command failure, error message explicitly names host and workspace path. | Observed in transcript |
| AC-11 | ControlMaster socket missing → `/remote connect` fails with a setup hint citing `~/.ssh/config`. | Negative test |
| AC-12 | File >10 MB → `remote_file_read` / `remote_file_write` refuses with a clear error. | Negative test |

### 11.2 V0.2
- [ ] Real-time streaming for long-running remote commands (`Monitor`-style integration).
- [ ] Auto-discovery of `~/.ssh/config` hosts.
- [ ] Recent workspace quick-pick list.
- [ ] Disconnect detection and automatic reconnection.

### 11.3 Future
- [ ] Multi-hop SSH (ProxyJump) GUI configuration.
- [ ] Remote port forwarding helper.
- [ ] Workspace-specific environment variable profiles.

---

## 12. Open Questions — Resolved in v1.1

All four original open questions are closed via the deep-interview spec (see `.omc/specs/deep-interview-remote-workspace-plugin.md`).

1. **Windows as local machine?** → **Deferred.** V1 is macOS local only. Windows + Paramiko return in a later version.
2. **Large binary files?** → **Refuse >10 MB with a clear error** in V1. Chunked/base64 streaming deferred to V2+.
3. **`sudo` on the remote host?** → **Deferred to V2+.** Requires PTY + password prompting — out of V1 scope.
4. **MCP server lifecycle?** → **Converted to Phase 0 spike** (see §7.4). Not a requirements gap; the spike runs before implementation and determines whether a connection-resume mechanism is needed.

### Remaining Unknowns (non-blocking)

- Exact MCP protocol version in the shipped Claude Code build — to be confirmed during the Phase 0 spike.
- Quick-pick UI rendering (how many recents to show, sort order) — minor UX detail, decide during implementation.

---

## 13. Next Steps

1. **Spike:** Determine the exact MCP protocol version and lifecycle expectations in the current Claude Code build.
2. **Prototype:** Build a minimal `src/server.ts` (TypeScript + `@modelcontextprotocol/sdk`) that registers `remote_list_dir` and `remote_status` — the M1 tool surface. `remote_bash` and `remote_file_read` land in the M2 iteration.
3. **Integration Test:** Install the plugin locally (`/plugin install /path/to/claude-remote-workspace`) and verify end-to-end connectivity to `g15`.
4. **Iterate:** Add `remote_file_write`, streaming support, and the skill-based onboarding flow.

---

*End of Document*
