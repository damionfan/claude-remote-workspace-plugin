#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';
import {
  parseSshConfig,
  checkHost,
  connectHost,
  disconnectHost,
  sftpList,
  readFile,
  writeFile,
  execBash,
} from './conn.js';

interface ActiveWorkspace {
  host: string;
  cwd?: string;
}

class ToolInputError extends Error {}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const DEFAULT_TIMEOUT_MS = 300000;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;

const connectedHosts = new Set<string>();
let activeWorkspace: ActiveWorkspace | null = null;

function ok(text: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text,
      },
    ],
  };
}

function fail(message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: message,
      },
    ],
    isError: true,
  };
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolInputError(`Invalid "${key}": expected non-empty string`);
  }
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ToolInputError(`Invalid "${key}": expected string`);
  }
  return value;
}

function optionalTimeout(args: Record<string, unknown>): number {
  const value = args.timeout;
  if (value === undefined || value === null) {
    return DEFAULT_TIMEOUT_MS;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ToolInputError('Invalid "timeout": expected finite number in milliseconds');
  }
  if (value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new ToolInputError(`Invalid "timeout": expected 1-${MAX_TIMEOUT_MS} milliseconds`);
  }
  return Math.floor(value);
}

async function ensureHostConnected(host: string): Promise<void> {
  await connectHost(host);
  connectedHosts.add(host);
}

function updateActiveWorkspace(host: string, cwd?: string): void {
  if (cwd !== undefined) {
    activeWorkspace = { host, cwd };
    return;
  }

  if (activeWorkspace?.host === host) {
    return;
  }

  activeWorkspace = { host };
}

function resolveCwd(host: string, cwd?: string): string | undefined {
  if (cwd && cwd.trim() !== '') {
    return cwd;
  }
  if (activeWorkspace?.host === host && activeWorkspace.cwd) {
    return activeWorkspace.cwd;
  }
  return undefined;
}

const M1_TOOLS: Tool[] = [
  {
    name: 'remote_connect',
    description: 'Establish a ControlMaster SSH connection to a host and optionally set an active workspace path.',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        path: {
          type: 'string',
          description: 'Optional workspace directory to validate and set as active',
        },
      },
      additionalProperties: false,
      required: ['host'],
    },
  },
  {
    name: 'remote_disconnect',
    description: 'Disconnect ControlMaster session(s). If host is omitted, disconnect all tracked hosts.',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'Optional SSH host alias to disconnect',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'remote_list_dir',
    description: 'List files and directories in a remote path. Returns entries with name, size, mtime, and type (file/dir).',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        path: {
          type: 'string',
          description: 'Directory path to list (default: current directory)',
          default: '.',
        },
      },
      additionalProperties: false,
      required: ['host'],
    },
  },
  {
    name: 'remote_status',
    description: 'Check connection status for remote workspaces. Returns list of configured hosts and their connection state.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

// M2 tools (registered but not wired for M1 gate)
const M2_TOOLS: Tool[] = [
  {
    name: 'remote_file_read',
    description: 'Read a remote file\'s content. Refuses if file size exceeds 10MB.',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        path: {
          type: 'string',
          description: 'File path to read',
          minLength: 1,
        },
      },
      additionalProperties: false,
      required: ['host', 'path'],
    },
  },
  {
    name: 'remote_file_write',
    description: 'Write content to a remote file atomically (via temp file + rename).',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        path: {
          type: 'string',
          description: 'File path to write',
          minLength: 1,
        },
        content: {
          type: 'string',
          description: 'Content to write',
        },
      },
      additionalProperties: false,
      required: ['host', 'path', 'content'],
    },
  },
  {
    name: 'remote_bash',
    description: 'Execute a bash command on the remote host. Returns stdout, stderr, and exit code.',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        command: {
          type: 'string',
          description: 'Command to execute',
          minLength: 1,
        },
        cwd: {
          type: 'string',
          description: 'Working directory (optional)',
        },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 300000)',
        },
      },
      additionalProperties: false,
      required: ['host', 'command'],
    },
  },
  {
    name: 'remote_bash_stream',
    description: 'Execute a long-running bash command with streaming output. (M2 - not yet implemented)',
    inputSchema: {
      type: 'object',
      properties: {
        host: {
          type: 'string',
          description: 'SSH host alias from ~/.ssh/config',
          minLength: 1,
        },
        command: {
          type: 'string',
          description: 'Command to execute',
          minLength: 1,
        },
        cwd: {
          type: 'string',
          description: 'Working directory (optional)',
        },
        timeout: {
          type: 'number',
          description: 'Timeout in milliseconds (default: 300000)',
        },
      },
      additionalProperties: false,
      required: ['host', 'command'],
    },
  },
];

async function handleListTools() {
  // M1 gate passed: expose all tools
  return { tools: [...M1_TOOLS, ...M2_TOOLS] };
}

async function handleCallTool(name: string, args: unknown) {
  const parsedArgs = asObject(args);

  try {
    switch (name) {
      case 'remote_connect': {
        const host = requiredString(parsedArgs, 'host');
        const path = optionalString(parsedArgs, 'path');

        await ensureHostConnected(host);

        if (path && path.trim() !== '') {
          await sftpList(host, path);
          updateActiveWorkspace(host, path);
        } else {
          updateActiveWorkspace(host);
        }

        return ok(
          JSON.stringify(
            {
              connected: true,
              host,
              activeWorkspace,
            },
            null,
            2
          )
        );
      }

      case 'remote_disconnect': {
        const host = optionalString(parsedArgs, 'host');

        if (host && host.trim() !== '') {
          await disconnectHost(host);
          connectedHosts.delete(host);
          if (activeWorkspace?.host === host) {
            activeWorkspace = null;
          }

          return ok(
            JSON.stringify(
              {
                disconnected: [host],
                activeWorkspace,
              },
              null,
              2
            )
          );
        }

        const disconnectedHosts = [...connectedHosts];
        await Promise.allSettled(
          disconnectedHosts.map(async (h) => {
            await disconnectHost(h);
          })
        );
        connectedHosts.clear();
        activeWorkspace = null;

        return ok(
          JSON.stringify(
            {
              disconnected: disconnectedHosts,
              activeWorkspace,
            },
            null,
            2
          )
        );
      }

      case 'remote_list_dir': {
        const host = requiredString(parsedArgs, 'host');
        const path = optionalString(parsedArgs, 'path') ?? '.';

        await ensureHostConnected(host);
        const entries = await sftpList(host, path);
        updateActiveWorkspace(host, path);

        return ok(JSON.stringify(entries, null, 2));
      }

      case 'remote_status': {
        const hosts = await parseSshConfig();
        const statusChecks = await Promise.all(
          hosts.map(async (h) => ({
            ...h,
            connected: await checkHost(h.name),
          }))
        );

        for (const status of statusChecks) {
          if (status.connected) {
            connectedHosts.add(status.name);
          } else {
            connectedHosts.delete(status.name);
          }
        }

        return ok(
          JSON.stringify(
            {
              activeWorkspace,
              hosts: statusChecks,
            },
            null,
            2
          )
        );
      }

      case 'remote_file_read': {
        const host = requiredString(parsedArgs, 'host');
        const path = requiredString(parsedArgs, 'path');

        await ensureHostConnected(host);
        updateActiveWorkspace(host);

        const result = await readFile(host, path);
        return ok(result.content);
      }

      case 'remote_file_write': {
        const host = requiredString(parsedArgs, 'host');
        const path = requiredString(parsedArgs, 'path');
        const content = optionalString(parsedArgs, 'content');

        if (content === undefined) {
          throw new ToolInputError('Invalid "content": expected string');
        }

        const byteSize = Buffer.byteLength(content, 'utf8');
        if (byteSize > MAX_FILE_SIZE) {
          throw new ToolInputError(`Invalid "content": exceeds 10MB limit (${byteSize} bytes)`);
        }

        await ensureHostConnected(host);
        updateActiveWorkspace(host);
        await writeFile(host, path, content);

        return ok(`Successfully wrote ${path} (${byteSize} bytes)`);
      }

      case 'remote_bash': {
        const host = requiredString(parsedArgs, 'host');
        const command = requiredString(parsedArgs, 'command');
        const cwd = optionalString(parsedArgs, 'cwd');
        const timeout = optionalTimeout(parsedArgs);

        await ensureHostConnected(host);

        const effectiveCwd = resolveCwd(host, cwd);
        const result = await execBash(host, command, {
          cwd: effectiveCwd,
          timeout,
        });

        updateActiveWorkspace(host, effectiveCwd);

        return ok(
          JSON.stringify(
            {
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
            },
            null,
            2
          )
        );
      }

      case 'remote_bash_stream': {
        // M2 streaming - for V1, delegate to remote_bash with note
        const host = requiredString(parsedArgs, 'host');
        const command = requiredString(parsedArgs, 'command');
        const cwd = optionalString(parsedArgs, 'cwd');
        const timeout = optionalTimeout(parsedArgs);

        await ensureHostConnected(host);

        const effectiveCwd = resolveCwd(host, cwd);
        const result = await execBash(host, command, {
          cwd: effectiveCwd,
          timeout,
        });

        updateActiveWorkspace(host, effectiveCwd);

        return ok(
          JSON.stringify(
            {
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
              note: 'Streaming not yet implemented; using buffered execution',
            },
            null,
            2
          )
        );
      }

      default:
        return fail(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const prefix = error instanceof ToolInputError ? 'Invalid tool arguments' : 'Tool execution failed';
    const message = (error as Error).message;
    return fail(`${prefix}: ${message}`);
  }
}

async function main() {
  const server = new Server(
    {
      name: 'claude-remote-workspace',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, handleListTools);
  server.setRequestHandler(CallToolRequestSchema, (req) =>
    handleCallTool(req.params.name, req.params.arguments)
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    await Promise.allSettled(
      [...connectedHosts].map(async (host) => {
        await disconnectHost(host);
      })
    );

    await server.close();
  };

  // Graceful shutdown
  process.on('SIGINT', async () => {
    await shutdown();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await shutdown();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error('Server error:', err);
  process.exit(1);
});
