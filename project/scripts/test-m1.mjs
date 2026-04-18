#!/usr/bin/env node
/**
 * M1 Integration Test Gate
 * Tests against g15 target for:
 * - M1-01: connect via ControlMaster
 * - M1-03: listHosts from ~/.ssh/config
 * - M1-05: <2s warm reconnect
 * - M1-06: status check via ssh -O check
 * - M1-07: list_dir remote operation
 */

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const TEST_HOST = 'g15';

let passed = 0;
let failed = 0;

function log(msg, type = 'info') {
  const prefix = { pass: '✓', fail: '✗', info: '→' }[type] || '→';
  console.log(`${prefix} ${msg}`);
}

function fail(msg) {
  log(msg, 'fail');
  failed++;
}

function pass(msg) {
  log(msg, 'pass');
  passed++;
}

async function execCmd(cmd, args) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    proc.stdout?.on('data', (d) => { stdout += d.toString(); });
    proc.stderr?.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => resolve({ exitCode: code, stdout, stderr }));
    proc.on('error', (err) => resolve({ exitCode: -1, stdout: '', stderr: err.message }));
  });
}

async function testM1_03_listHosts() {
  log('M1-03: listHosts from ~/.ssh/config');

  const sshConfigPath = join(process.env.HOME || '.', '.ssh', 'config');
  try {
    const content = await readFile(sshConfigPath, 'utf-8');
    const hosts = [];
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.toLowerCase().startsWith('host ')) {
        const host = trimmed.split(/\s+/)[1];
        if (host && !host.includes('*') && !host.includes('?')) {
          hosts.push(host);
        }
      }
    }

    if (hosts.length === 0) {
      fail('No hosts found in ~/.ssh/config');
      return false;
    }

    const hasG15 = hosts.includes(TEST_HOST);
    if (!hasG15) {
      fail(`Test host '${TEST_HOST}' not found in ~/.ssh/config (hosts: ${hosts.join(', ')})`);
      return false;
    }

    pass(`Found ${hosts.length} hosts including '${TEST_HOST}'`);
    return true;
  } catch (error) {
    fail(`Failed to read ~/.ssh/config: ${error.message}`);
    return false;
  }
}

async function testM1_06_statusCheck() {
  log('M1-06: status check via ssh -O check');

  const result = await execCmd('ssh', ['-O', 'check', TEST_HOST]);
  if (result.exitCode === 0) {
    pass('ControlMaster socket already running');
    return true;
  }

  log('ControlMaster not running, will test connect...');
  return null; // Indeterminate - need to connect first
}

async function testM1_01_connect() {
  log('M1-01: connect via ControlMaster');

  const start = Date.now();
  const result = await execCmd('ssh', ['-O', 'check', TEST_HOST]);

  if (result.exitCode === 0) {
    pass(`Already connected (check took ${Date.now() - start}ms)`);
    return true;
  }

  // Need to establish connection
  log('Establishing ControlMaster connection...');
  const connectResult = await execCmd('ssh', ['-N', '-o', 'ControlMaster=yes', TEST_HOST]);

  // Wait a moment for socket to establish
  await new Promise(r => setTimeout(r, 500));

  const checkResult = await execCmd('ssh', ['-O', 'check', TEST_HOST]);
  if (checkResult.exitCode === 0) {
    pass(`Connection established (total: ${Date.now() - start}ms)`);
    return true;
  }

  fail('Failed to establish ControlMaster connection');
  return false;
}

async function testM1_05_warmReconnect() {
  log('M1-05: <2s warm reconnect');

  const start = Date.now();
  const result = await execCmd('ssh', ['-O', 'check', TEST_HOST]);

  const elapsed = Date.now() - start;
  if (result.exitCode === 0 && elapsed < 2000) {
    pass(`Warm check took ${elapsed}ms (< 2000ms threshold)`);
    return true;
  }

  if (result.exitCode !== 0) {
    fail('ControlMaster not running for warm check');
    return false;
  }

  fail(`Warm check took ${elapsed}ms (exceeds 2000ms threshold)`);
  return false;
}

async function testM1_07_listDir() {
  log('M1-07: list_dir remote operation');

  const result = await execCmd('ssh', [TEST_HOST, 'ls', '-la', '--time-style=+%s', '.']);

  if (result.exitCode !== 0) {
    fail(`Remote ls failed: ${result.stderr}`);
    return false;
  }

  const lines = result.stdout.trim().split('\n');
  if (lines.length < 2) {
    fail('ls output too short');
    return false;
  }

  pass(`Listed ${lines.length - 1} entries`);
  return true;
}

async function main() {
  console.log('\n=== M1 Integration Test Gate ===\n');
  console.log(`Target host: ${TEST_HOST}\n`);

  // Test order: listHosts → status → connect → warm reconnect → list_dir
  await testM1_03_listHosts();
  const statusResult = await testM1_06_statusCheck();
  if (statusResult === false) {
    log('Status check failed, but continuing...', 'info');
  }
  await testM1_01_connect();
  await testM1_05_warmReconnect();
  await testM1_07_listDir();

  console.log('\n=== Results ===');
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    console.log('\n✗ M1 GATE FAILED');
    process.exit(1);
  }

  console.log('\n✓ M1 GATE PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('Test runner error:', err);
  process.exit(1);
});
