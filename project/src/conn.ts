import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile as fsReadFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const SSH_CONFIG_PATH = join(homedir(), '.ssh', 'config');
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const CONTROLMASTER_HINT = 'Ensure ~/.ssh/config includes ControlMaster auto, ControlPath, and ControlPersist.';

export interface SshHost {
  name: string;
  hostname?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
}

export interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function hasWildcard(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

function formatSshFailure(stderr: string, fallback: string): string {
  const message = stderr.trim() || fallback;
  return `${message}. ${CONTROLMASTER_HINT}`;
}

/**
 * Parse ~/.ssh/config to extract Host entries.
 * Simple parser: extracts Host names and basic directives.
 */
export async function parseSshConfig(): Promise<SshHost[]> {
  try {
    const content = await fsReadFile(SSH_CONFIG_PATH, 'utf-8');
    const hostMap = new Map<string, SshHost>();
    let currentHosts: Array<Partial<SshHost>> = [];

    const flushHosts = () => {
      for (const host of currentHosts) {
        if (!host.name) {
          continue;
        }
        hostMap.set(host.name, host as SshHost);
      }
      currentHosts = [];
    };

    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const parts = trimmed.split(/\s+/);
      const key = parts[0];
      if (!key) continue;
      const value = parts.slice(1).join(' ');

      if (key.toLowerCase() === 'host') {
        flushHosts();
        const aliases = parts.slice(1).filter((alias) => alias && !hasWildcard(alias));
        currentHosts = aliases.map((alias) => ({ name: alias }));
      } else if (currentHosts.length > 0) {
        switch (key.toLowerCase()) {
          case 'hostname':
            for (const host of currentHosts) {
              host.hostname = value;
            }
            break;
          case 'user':
            for (const host of currentHosts) {
              host.user = value;
            }
            break;
          case 'port':
            for (const host of currentHosts) {
              host.port = parseInt(value, 10);
            }
            break;
          case 'proxyjump':
            for (const host of currentHosts) {
              host.proxyJump = value;
            }
            break;
        }
      }
    }

    flushHosts();

    return [...hostMap.values()];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

/**
 * Check if a ControlMaster socket exists and is running.
 * Uses `ssh -O check <host>` which exits 0 if master is running.
 */
export async function checkHost(host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('ssh', ['-O', 'check', host], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.on('close', (code) => {
      // Exit 0 means master is running
      resolve(code === 0);
    });

    proc.on('error', () => {
      resolve(false);
    });
  });
}

/**
 * Ensure a ControlMaster connection exists.
 * If not connected, spawns a persistent ssh connection.
 */
export async function connectHost(host: string, timeoutMs: number = 30000): Promise<void> {
  const alreadyRunning = await checkHost(host);
  if (alreadyRunning) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let stderr = '';

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      fn();
    };

    const proc = spawn('ssh', ['-MNf', host], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      finish(() => {
        reject(new Error(`SSH connect to ${host} timed out after ${timeoutMs}ms. ${CONTROLMASTER_HINT}`));
      });
    }, timeoutMs);

    proc.stderr?.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', async (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        finish(() => {
          reject(new Error(`SSH connect to ${host} failed: ${formatSshFailure(stderr, `exit ${code}`)}`));
        });
        return;
      }

      const healthy = await checkHost(host);
      if (!healthy) {
        finish(() => {
          reject(new Error(`SSH connect to ${host} completed but no healthy ControlMaster was found. ${CONTROLMASTER_HINT}`));
        });
        return;
      }

      finish(resolve);
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      finish(() => reject(err));
    });
  });
}

/**
 * Disconnect a ControlMaster session.
 * Uses `ssh -O stop <host>`.
 */
export async function disconnectHost(host: string): Promise<void> {
  return new Promise((resolve) => {
    const proc = spawn('ssh', ['-O', 'stop', host], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.on('close', () => { resolve(); });
    proc.on('error', () => { resolve(); });
  });
}

/**
 * Execute a bash command on the remote host.
 * Returns stdout, stderr, and exit code.
 */
export async function execBash(
  host: string,
  cmd: string,
  options: {
    cwd?: string;
    timeout?: number;
    env?: Record<string, string>;
  } = {}
): Promise<ExecResult> {
  const { cwd, timeout = 300000, env } = options;
  const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 300000;

  const commandParts: string[] = [];
  if (cwd) {
    commandParts.push(`cd ${shellEscape(cwd)}`);
  }

  if (env) {
    const exports: string[] = [];
    for (const [key, value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(`Invalid environment variable name: ${key}`);
      }
      exports.push(`${key}=${shellEscape(value)}`);
    }
    if (exports.length > 0) {
      commandParts.push(`export ${exports.join(' ')}`);
    }
  }

  commandParts.push(cmd);
  const remoteScript = commandParts.join(' && ');

  return new Promise((resolve, reject) => {
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const proc = spawn('ssh', ['-T', host, `bash -lc ${shellEscape(remoteScript)}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      finish(() => {
        reject(new Error(`Command timed out after ${timeoutMs}ms`));
      });
    }, timeoutMs);

    let stdout = '';
    let stderr = '';

    proc.stdout?.on('data', (d) => { stdout += d.toString(); });
    proc.stderr?.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => {
      finish(() => {
        resolve({ exitCode: code, stdout, stderr });
      });
    });

    proc.on('error', (err) => {
      finish(() => reject(err));
    });
  });
}

/**
 * List files in a remote directory via sftp.
 * Returns entries with name, size, mtime, and type.
 */
export async function sftpList(
  host: string,
  path: string = '.'
): Promise<Array<{ name: string; size: number; mtime: number; type: 'file' | 'dir' }>> {
  // Use ls with time-style for epoch seconds, then parse
  const cmd = `LC_ALL=C ls -la --time-style=+%s -- ${shellEscape(path)}`;
  const result = await execBash(host, cmd);

  if (result.exitCode !== 0) {
    throw new Error(`sftpList failed: ${result.stderr}`);
  }

  const entries: Array<{ name: string; size: number; mtime: number; type: 'file' | 'dir' }> = [];
  const rawLines = result.stdout.split('\n').filter((line) => line.trim().length > 0);
  const lines = rawLines[0]?.startsWith('total ') ? rawLines.slice(1) : rawLines;

  for (const line of lines) {
    // Parse: -rw-r--r-- 1 user group 1234 1711234567 filename
    const match = line.match(/^([bcdlps-])[rwxStTs-]{9}[.+@]?\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (match && match[1] && match[2] && match[3] && match[4]) {
      const [, kind, size, mtime, name] = match;
      const type = kind === 'd' ? 'dir' : 'file';
      // Skip . and ..
      if (name !== '.' && name !== '..') {
        const sizeNum = parseInt(size, 10);
        const mtimeNum = parseInt(mtime, 10);
        if (Number.isFinite(sizeNum) && Number.isFinite(mtimeNum)) {
          entries.push({ name, size: sizeNum, mtime: mtimeNum * 1000, type });
        }
      }
    }
  }

  return entries;
}

/**
 * Read a remote file's content.
 * Refuses if file size exceeds MAX_FILE_SIZE.
 */
export async function readFile(
  host: string,
  path: string
): Promise<{ content: string; size: number }> {
  // First check size
  const escapedPath = shellEscape(path);
  const statCmd = `stat -f%z -- ${escapedPath} 2>/dev/null || stat -c%s -- ${escapedPath} 2>/dev/null`;
  const statResult = await execBash(host, statCmd);

  if (statResult.exitCode !== 0) {
    throw new Error(`Failed to stat file: ${statResult.stderr}`);
  }

  const size = parseInt(statResult.stdout.trim(), 10);
  if (!Number.isFinite(size) || size < 0) {
    throw new Error(`Failed to parse file size for ${path}`);
  }
  if (size > MAX_FILE_SIZE) {
    throw new Error(`File size ${(size / 1024 / 1024).toFixed(2)}MB exceeds limit of 10MB`);
  }

  const catResult = await execBash(host, `cat -- ${escapedPath}`);
  if (catResult.exitCode !== 0) {
    throw new Error(`Failed to read file: ${catResult.stderr}`);
  }

  return { content: catResult.stdout, size };
}

/**
 * Write content to a remote file atomically.
 * Uses temp-file + rename pattern.
 */
export async function writeFile(
  host: string,
  path: string,
  content: string
): Promise<void> {
  const byteSize = Buffer.byteLength(content, 'utf8');
  if (byteSize > MAX_FILE_SIZE) {
    throw new Error(`File size ${(byteSize / 1024 / 1024).toFixed(2)}MB exceeds limit of 10MB`);
  }

  const tmpPath = `${path}.claude-tmp-${randomUUID().replace(/-/g, '')}`;
  const escapedPath = shellEscape(path);
  const escapedTmpPath = shellEscape(tmpPath);

  let delimiter = `CLAUDE_EOF_${randomUUID().replace(/-/g, '')}`;
  while (content.includes(delimiter)) {
    delimiter = `CLAUDE_EOF_${randomUUID().replace(/-/g, '')}`;
  }

  // Write to temp file
  const writeCmd = `cat > ${escapedTmpPath} <<'${delimiter}'\n${content}\n${delimiter}`;
  const writeResult = await execBash(host, writeCmd);

  if (writeResult.exitCode !== 0) {
    throw new Error(`Failed to write temp file: ${writeResult.stderr}`);
  }

  // Atomic rename
  const mvResult = await execBash(host, `mv -f -- ${escapedTmpPath} ${escapedPath}`);
  if (mvResult.exitCode !== 0) {
    await execBash(host, `rm -f -- ${escapedTmpPath}`).catch(() => undefined);
    throw new Error(`Failed to rename file: ${mvResult.stderr}`);
  }
}
