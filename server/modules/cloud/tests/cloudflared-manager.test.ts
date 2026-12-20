/**
 * Criterion file for the cloudflared process manager + best-effort disconnect (M2-2).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-manager.test.ts
 *
 * The child is a deterministic fake binary written into a temp dir: it records
 * its own argv, echoes the token it receives through the environment (so the
 * redaction arm has a real raw control), crashes a configurable number of times
 * and then stays alive until SIGTERM. Covers start, crash/restart with backoff,
 * stop, idempotent stop, credentials-file mode, and a failing/204/hanging
 * disconnect that must never block local shutdown.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  createCloudflaredManager,
  type CloudflaredManager,
  type CloudflaredManagerOptions,
} from '../cloudflared/cloudflared-manager.service.js';

const TOKEN = 'tunnel-token-do-not-leak-123456';
const SECRET = 'instance-secret-do-not-leak-abcdef';

const FAKE_BINARY_SOURCE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_CLOUDFLARED_DIR;
const token = process.env.TUNNEL_TOKEN || '';
fs.appendFileSync(path.join(dir, 'argv.jsonl'), JSON.stringify({ argv: process.argv.slice(2), tokenInEnv: token.length > 0 }) + '\\n');
const counterFile = path.join(dir, 'starts.txt');
let started = 1;
try { started = Number(fs.readFileSync(counterFile, 'utf8')) + 1; } catch {}
fs.writeFileSync(counterFile, String(started));
const raw = 'fake-cloudflared start=' + started + ' token=' + token + '\\n';
fs.appendFileSync(path.join(dir, 'raw-child-output.log'), raw);
process.stdout.write(raw);
process.stderr.write('fake-cloudflared stderr token=' + token + '\\n');
const crashTimes = Number(process.env.FAKE_CLOUDFLARED_CRASH_TIMES || '0');
if (started <= crashTimes) {
  setTimeout(() => process.exit(42), 20);
} else {
  process.on('SIGTERM', () => {
    fs.appendFileSync(path.join(dir, 'stops.log'), 'SIGTERM ' + started + '\\n');
    process.exit(0);
  });
  setInterval(() => {}, 1000);
  fs.appendFileSync(path.join(dir, 'ready.log'), 'ready ' + started + '\\n');
}
`;

type FetchCall = { url: string; init: RequestInit | undefined };

type Harness = {
  dir: string;
  manager: CloudflaredManager;
  fetchCalls: FetchCall[];
  starts(): number;
  ready(): number;
  argv(): Array<{ argv: string[]; tokenInEnv: boolean }>;
  rawChildOutput(): string;
  logsText(): string;
};

async function waitFor<T>(
  label: string,
  read: () => T | null | undefined | false,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setup(
  t: TestContext,
  overrides: Partial<CloudflaredManagerOptions> = {},
  options: { crashTimes?: number } = {},
): Harness {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloudflared-manager-'));
  const binaryPath = path.join(dir, 'fake-cloudflared.cjs');
  writeFileSync(binaryPath, FAKE_BINARY_SOURCE, { mode: 0o755 });
  const fetchCalls: FetchCall[] = [];
  const manager = createCloudflaredManager({
    binaryPath,
    tunnelToken: TOKEN,
    instanceId: 'instance-1',
    instanceSecret: SECRET,
    connectorBaseUrl: 'http://127.0.0.1:8788/api/connector',
    env: {
      ...process.env,
      FAKE_CLOUDFLARED_DIR: dir,
      FAKE_CLOUDFLARED_CRASH_TIMES: String(options.crashTimes ?? 0),
    },
    restart: { initialDelayMs: 5, maxDelayMs: 20, factor: 1, jitterRatio: 0 },
    stopTimeoutMs: 3000,
    disconnectTimeoutMs: 100,
    fetchImpl: async (input, init) => {
      fetchCalls.push({ url: String(input), init });
      return new Response(null, { status: 204 });
    },
    ...overrides,
  });
  t.after(async () => {
    await manager.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const readLines = (name: string): string =>
    (() => {
      try {
        return readFileSync(path.join(dir, name), 'utf8');
      } catch {
        return '';
      }
    })();
  return {
    dir,
    manager,
    fetchCalls,
    starts: () => Number(readLines('starts.txt') || '0'),
    ready: () => readLines('ready.log').split('\n').filter(Boolean).length,
    argv: () =>
      readLines('argv.jsonl')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { argv: string[]; tokenInEnv: boolean }),
    rawChildOutput: () => readLines('raw-child-output.log'),
    logsText: () => manager.getLogs().map((entry) => entry.line).join('\n'),
  };
}

test('start, crash/restart with backoff, stop and idempotent stop keep the token out of argv and logs', async (t) => {
  const harness = setup(t, {}, { crashTimes: 2 });
  harness.manager.start();
  await waitFor('two restarts and then a ready surviving child', () => {
    const state = harness.manager.getState();
    return state.state === 'running' && state.restarts === 2 && harness.starts() === 3 && harness.ready() >= 1
      ? state
      : null;
  });
  assert.equal(harness.starts(), 3, 'two crashes and one surviving start');

  const argv = harness.argv();
  assert.equal(argv.length, 3);
  for (const entry of argv) {
    assert.deepEqual(entry.argv, ['--no-autoupdate', 'tunnel', 'run']);
    assert.ok(entry.tokenInEnv, 'the token must reach the child through TUNNEL_TOKEN');
    assert.ok(!entry.argv.some((argument) => argument.includes(TOKEN)));
  }
  // Positive control: the child really did echo the token, so the log arm below
  // is proving redaction rather than the absence of the secret.
  assert.match(harness.rawChildOutput(), new RegExp(TOKEN));
  assert.ok(harness.logsText().includes('[REDACTED]'));
  assert.ok(!harness.logsText().includes(TOKEN), 'tunnel token leaked into the manager logs');
  assert.ok(!harness.logsText().includes(SECRET), 'instance secret leaked into the manager logs');

  await harness.manager.stop();
  const stopped = harness.manager.getState();
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.pid, null);
  assert.match(readFileSync(path.join(harness.dir, 'stops.log'), 'utf8'), /SIGTERM 3/);
  assert.equal(stopped.lastDisconnect?.ok, true);
  assert.equal(stopped.lastDisconnect?.status, 204);
  assert.equal(harness.fetchCalls.length, 1);
  const call = harness.fetchCalls[0];
  assert.equal(
    call.url,
    'http://127.0.0.1:8788/api/connector/instances/instance-1/disconnect',
  );
  assert.equal(call.init?.method, 'POST');
  const headers = call.init?.headers as unknown as Record<string, string>;
  assert.equal(headers['Connector-API-Version'], '1');
  assert.equal(headers.authorization, `Bearer ${SECRET}`);
  assert.deepEqual(JSON.parse(String(call.init?.body)), { reason: 'shutdown' });
  assert.ok(!String(call.init?.body).includes(SECRET));
  assert.ok(!call.url.includes(SECRET));

  await harness.manager.stop();
  assert.equal(harness.fetchCalls.length, 1, 'an idempotent second stop must not disconnect again');
  assert.equal(harness.manager.getState().state, 'stopped');
  assert.ok(!harness.logsText().includes(TOKEN));
  assert.ok(!harness.logsText().includes(SECRET));
});

test('credentials-file mode passes only the file path and never TUNNEL_TOKEN', async (t) => {
  const credsDir = mkdtempSync(path.join(os.tmpdir(), 'cloudflared-creds-'));
  t.after(() => rmSync(credsDir, { recursive: true, force: true }));
  const credentialsFile = path.join(credsDir, 'credentials.json');
  writeFileSync(credentialsFile, '{}');
  const harness = setup(t, { tunnelToken: undefined, credentialsFile });
  harness.manager.start();
  await waitFor('the credentials-file child to be ready', () =>
    harness.manager.getState().state === 'running' && harness.argv().length >= 1 && harness.ready() >= 1
      ? true
      : null,
  );
  const [entry] = harness.argv();
  assert.deepEqual(entry.argv, ['--no-autoupdate', 'tunnel', '--credentials-file', credentialsFile, 'run']);
  assert.equal(entry.tokenInEnv, false);
  assert.ok(!entry.argv.includes(TOKEN));
  await harness.manager.stop();
  assert.equal(harness.manager.getState().state, 'stopped');
});

test('start is idempotent: a second start does not spawn a second child', async (t) => {
  const harness = setup(t);
  harness.manager.start();
  harness.manager.start();
  await waitFor('the child to be ready', () =>
    harness.manager.getState().state === 'running' && harness.ready() >= 1 ? true : null,
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(harness.starts(), 1);
  await harness.manager.stop();
});

test('stop before start is a no-op and sends no disconnect', async (t) => {
  const harness = setup(t);
  await harness.manager.stop();
  assert.equal(harness.manager.getState().state, 'stopped');
  assert.equal(harness.fetchCalls.length, 0);
});

test('a failing disconnect does not throw or block local shutdown', async (t) => {
  await t.test('a 500 response is recorded as an ok:false result', async (t2) => {
    const harness = setup(t2, { fetchImpl: async () => new Response('nope', { status: 500 }) });
    harness.manager.start();
    await waitFor('the child to be ready', () =>
      harness.manager.getState().state === 'running' && harness.ready() >= 1 ? true : null,
    );
    await harness.manager.stop();
    const state = harness.manager.getState();
    assert.equal(state.state, 'stopped');
    assert.equal(state.lastDisconnect?.ok, false);
    assert.equal(state.lastDisconnect?.status, 500);
    assert.match(readFileSync(path.join(harness.dir, 'stops.log'), 'utf8'), /SIGTERM/);
  });

  await t.test('a thrown error is recorded with the instance secret redacted', async (t2) => {
    const harness = setup(t2, {
      fetchImpl: async () => {
        throw new Error(`network down for ${SECRET}`);
      },
    });
    harness.manager.start();
    await waitFor('the child to be ready', () =>
      harness.manager.getState().state === 'running' && harness.ready() >= 1 ? true : null,
    );
    await harness.manager.stop();
    const error = harness.manager.getState().lastDisconnect?.error ?? '';
    assert.match(error, /\[REDACTED\]/);
    assert.ok(!error.includes(SECRET));
    assert.ok(!harness.logsText().includes(SECRET));
    assert.match(readFileSync(path.join(harness.dir, 'stops.log'), 'utf8'), /SIGTERM/);
  });

  await t.test('a fetch that never settles is bounded by the timeout', async (t2) => {
    const harness = setup(t2, {
      fetchImpl: () => new Promise<Response>(() => {}),
    });
    harness.manager.start();
    await waitFor('the child to be ready', () =>
      harness.manager.getState().state === 'running' && harness.ready() >= 1 ? true : null,
    );
    const begun = Date.now();
    await harness.manager.stop();
    const elapsed = Date.now() - begun;
    const state = harness.manager.getState();
    assert.equal(state.state, 'stopped');
    assert.match(state.lastDisconnect?.error ?? '', /timed out/);
    assert.ok(elapsed < 1500, `stop took ${elapsed} ms with a hanging disconnect`);
    assert.match(readFileSync(path.join(harness.dir, 'stops.log'), 'utf8'), /SIGTERM/);
  });
});
