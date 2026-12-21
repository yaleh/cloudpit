/**
 * Criterion file for the `cloudpit connector` CLI, shim and release surface.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cli/tests/connector-cli.test.ts
 *
 * Covers AC1 arg/config parsing + the single DEVICE_AUTHORIZATION line, AC2
 * 0600 atomic credentials + secret redaction + insecure-file refusal, AC3
 * pinned-binary resolution + fake cloudflared start/registration/token-env/stop,
 * AC4 heartbeat active/suspended/revoked lifecycle, AC5 release identity, docs,
 * release notes and the release shim.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { CliOutput } from '@/shared/types.js';

import {
  createCloudCredentialsStore,
  createCloudflaredManager,
  type CloudLifecycle,
  type CloudflaredManager,
  type HeartbeatService,
} from '../../cloud/index.js';
import { createConnectorCommand } from '../connector.command.js';
import {
  ConnectorConfigError,
  computeConnectorReleaseIdentity,
  loadConnectorConfigFile,
  parseConnectorArguments,
  resolveConnectorConfig,
  resolveHubBaseUrl,
} from '../connector.config.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '..', '..', '..', '..');
const TSX_CLI = path.join(APPLICATION_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const SERVER_TSCONFIG = path.join(APPLICATION_ROOT, 'server', 'tsconfig.json');
const CLI_ENTRY = path.join(APPLICATION_ROOT, 'server', 'modules', 'cli', 'cli.ts');
const SHIM_PATH = path.join(APPLICATION_ROOT, 'scripts', 'connector.mjs');
// The real CLI reads its client version from `package.json`; read the same file so a
// release bump does not leave this assertion pinned to a stale literal.
const PACKAGE_VERSION = (JSON.parse(readFileSync(path.join(APPLICATION_ROOT, 'package.json'), 'utf8')) as { version: string }).version;

const TUNNEL_TOKEN = 'tunnel-token-connector-cli-secret-1234';
const INSTANCE_SECRET = 'instance-secret-connector-cli-5678';
const AUTHORIZATION = {
  deviceCode: 'device-code-cli-test',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://hub.test/device',
  verificationUriComplete: 'https://hub.test/device?code=ABCD-EFGH',
  expiresIn: 900,
  interval: 1,
};
const CREDENTIALS = {
  instanceId: 'instance-cli-test-1',
  instanceName: 'workstation',
  slug: 'workstation-cli',
  publicOrigin: 'https://workstation-cli.cloudpit.dev',
  tunnelToken: TUNNEL_TOKEN,
  instanceSecret: INSTANCE_SECRET,
  connectorApiVersion: 1 as const,
};

const FAKE_CLOUDFLARED_SOURCE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const dir = process.env.FAKE_CLOUDFLARED_DIR;
const token = process.env.TUNNEL_TOKEN || '';
fs.appendFileSync(path.join(dir, 'argv.jsonl'), JSON.stringify({
  argv: process.argv.slice(2),
  tokenInEnv: token.length > 0,
  tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
}) + '\\n');
process.stdout.write('INF Registered tunnel connection connIndex=0\\n');
process.stderr.write('INF fake-cloudflared stderr token=' + token + '\\n');
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    fs.appendFileSync(path.join(dir, 'stops.log'), signal + '\\n');
    process.exit(0);
  });
}
fs.appendFileSync(path.join(dir, 'ready.log'), String(process.pid) + '\\n');
setInterval(() => {}, 1000);
`;

type HubState = {
  approved: boolean;
  heartbeatStatus: 'active' | 'suspended' | 'revoked';
  heartbeatCalls: number;
  tokenCalls: number;
  disconnects: number;
};

type FakeHub = { baseUrl: string; state: HubState };

function captureOutput(): { output: CliOutput; logs: string[]; errors: string[] } {
  const logs: string[] = [];
  const errors: string[] = [];
  const output: CliOutput = {
    log: (message = '') => { logs.push(message); },
    error: (message = '') => { errors.push(message); },
  };
  return { output, logs, errors };
}

function captureSignals(): {
  onSignals: (handler: (signal: NodeJS.Signals) => void) => () => void;
  send: (signal: NodeJS.Signals) => void;
  detached: () => number;
} {
  let handler: ((signal: NodeJS.Signals) => void) | null = null;
  let detachCount = 0;
  return {
    onSignals: (next) => {
      handler = next;
      return () => { detachCount += 1; };
    },
    send: (signal) => {
      assert.ok(handler, 'a signal handler must be registered');
      handler(signal);
    },
    detached: () => detachCount,
  };
}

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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function respondJson(response: http.ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

async function startFakeHub(t: TestContext): Promise<FakeHub> {
  const state: HubState = {
    approved: false,
    heartbeatStatus: 'active',
    heartbeatCalls: 0,
    tokenCalls: 0,
    disconnects: 0,
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    request.resume();
    if (url.pathname === '/api/connector/device/authorize' && request.method === 'POST') {
      respondJson(response, 200, AUTHORIZATION);
      return;
    }
    if (url.pathname === '/api/connector/device/token' && request.method === 'POST') {
      state.tokenCalls += 1;
      if (!state.approved) {
        respondJson(response, 400, {
          error: 'authorization_pending',
          errorDescription: 'pending',
          details: { interval: 1 },
        });
        return;
      }
      respondJson(response, 200, CREDENTIALS);
      return;
    }
    if (/^\/api\/connector\/instances\/[^/]+\/heartbeat$/.test(url.pathname) && request.method === 'POST') {
      state.heartbeatCalls += 1;
      respondJson(response, 200, {
        ok: true,
        serverTime: new Date().toISOString(),
        nextHeartbeatSeconds: 30,
        status: state.heartbeatStatus,
      });
      return;
    }
    if (/^\/api\/connector\/instances\/[^/]+\/disconnect$/.test(url.pathname) && request.method === 'POST') {
      state.disconnects += 1;
      response.statusCode = 204;
      response.end();
      return;
    }
    respondJson(response, 404, { error: 'not_found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { baseUrl: `http://127.0.0.1:${address.port}/api/connector`, state };
}

async function writeConfig(
  directory: string,
  config: Record<string, string>,
): Promise<string> {
  const configPath = path.join(directory, 'connector.json');
  await writeFile(configPath, JSON.stringify(config), 'utf8');
  return configPath;
}

function fakeTimers(): {
  heartbeat: { setTimeoutImpl: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>; clearTimeoutImpl: () => void };
  scheduled: () => (() => void) | null;
  fire: () => void;
} {
  let scheduled: (() => void) | null = null;
  return {
    heartbeat: {
      setTimeoutImpl: (handler) => {
        scheduled = handler;
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutImpl: () => {},
    },
    scheduled: () => scheduled,
    fire: () => {
      const handler = scheduled;
      scheduled = null;
      assert.ok(handler, 'heartbeat must have scheduled its next send');
      handler();
    },
  };
}

test('AC1: connector flags and config file parse, override, and fail legibly when missing', async (t) => {
  const parsed = parseConnectorArguments([
    '--config', '/tmp/c.json',
    '--hub=https://dev.cloudpit.dev',
    '--instance-name', 'desk',
    '--credentials-path=/tmp/creds.json',
  ]);
  assert.equal(parsed.mode, 'run');
  assert.equal(parsed.configPath, '/tmp/c.json');
  assert.equal(parsed.hub, 'https://dev.cloudpit.dev');
  assert.equal(parsed.overrides.instanceName, 'desk');
  assert.equal(parsed.overrides.credentialsPath, '/tmp/creds.json');
  assert.equal(parseConnectorArguments(['--version']).mode, 'version');
  assert.equal(parseConnectorArguments(['--help']).mode, 'help');
  assert.throws(() => parseConnectorArguments(['--bogus']), ConnectorConfigError);
  assert.throws(() => parseConnectorArguments(['--config']), ConnectorConfigError);
  assert.throws(() => parseConnectorArguments(['--config=']), ConnectorConfigError);
  assert.throws(() => parseConnectorArguments(['positional']), ConnectorConfigError);

  assert.equal(resolveHubBaseUrl('https://dev.cloudpit.dev'), 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolveHubBaseUrl('https://dev.cloudpit.dev/'), 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolveHubBaseUrl('https://dev.cloudpit.dev/api/connector'), 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolveHubBaseUrl('http://127.0.0.1:8788'), 'http://127.0.0.1:8788/api/connector');
  assert.throws(() => resolveHubBaseUrl('ftp://dev.cloudpit.dev'), ConnectorConfigError);
  assert.throws(() => resolveHubBaseUrl('https://dev.cloudpit.dev/api/nope'), ConnectorConfigError);
  assert.throws(() => resolveHubBaseUrl('http://dev.cloudpit.dev'), ConnectorConfigError);

  const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-config-'));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  const configPath = await writeConfig(directory, {
    instanceName: 'from-file',
    machineId: 'machine-1',
    credentialsPath: '/from/file/credentials.json',
    cloudflaredBinaryPath: '/from/file/cloudflared',
  });
  const loaded = await loadConnectorConfigFile(configPath);
  assert.deepEqual(loaded, {
    instanceName: 'from-file',
    machineId: 'machine-1',
    credentialsPath: '/from/file/credentials.json',
    cloudflaredBinaryPath: '/from/file/cloudflared',
  });
  const hubConfigPath = path.join(directory, 'connector-hub.json');
  await writeFile(hubConfigPath, JSON.stringify({ hubUrl: 'https://from-config.example' }), 'utf8');
  assert.equal((await loadConnectorConfigFile(hubConfigPath)).hubUrl, 'https://from-config.example');
  const resolved = await resolveConnectorConfig(parseConnectorArguments([
    '--config', configPath,
    '--hub', 'https://dev.cloudpit.dev',
    '--instance-name', 'from-flag',
  ]));
  assert.equal(resolved.hubBaseUrl, 'https://dev.cloudpit.dev/api/connector');
  assert.equal(resolved.instanceName, 'from-flag');
  assert.equal(resolved.machineId, 'machine-1');
  assert.equal(resolved.credentialsPath, '/from/file/credentials.json');

  // Hub precedence: --hub > config hubUrl > PITLANE_BASE_URL > default, and
  // --hub is optional whenever a lower source supplies a value.
  const env = { PITLANE_BASE_URL: 'https://from-env.example' };
  assert.equal(
    (await resolveConnectorConfig(parseConnectorArguments(['--config', configPath]), { environment: env })).hubBaseUrl,
    'https://from-env.example/api/connector',
  );
  assert.equal(
    (await resolveConnectorConfig(parseConnectorArguments(['--config', hubConfigPath]), { environment: env })).hubBaseUrl,
    'https://from-config.example/api/connector',
  );
  assert.equal(
    (await resolveConnectorConfig(
      parseConnectorArguments(['--config', hubConfigPath, '--hub', 'https://from-flag.example']),
      { environment: env },
    )).hubBaseUrl,
    'https://from-flag.example/api/connector',
  );
  assert.equal(
    (await resolveConnectorConfig(parseConnectorArguments(['--config', configPath]), { environment: {} })).hubBaseUrl,
    'https://hub.cloudpit.dev/api/connector',
    'with no lower source, the shipped default supplies the address',
  );
  const badHubConfigPath = path.join(directory, 'connector-bad-hub.json');
  await writeFile(badHubConfigPath, JSON.stringify({ hubUrl: 'https://dev.cloudpit.dev/api/nope' }), 'utf8');
  await assert.rejects(
    resolveConnectorConfig(parseConnectorArguments(['--config', badHubConfigPath]), { environment: {} }),
    /api\/connector/,
  );

  const badJsonPath = path.join(directory, 'bad.json');
  await writeFile(badJsonPath, '{bad', 'utf8');
  await assert.rejects(loadConnectorConfigFile(badJsonPath), ConnectorConfigError);
  const badFieldPath = path.join(directory, 'bad-field.json');
  await writeFile(badFieldPath, JSON.stringify({ instanceName: 5 }), 'utf8');
  await assert.rejects(loadConnectorConfigFile(badFieldPath), /instanceName/);
  await assert.rejects(
    resolveConnectorConfig(parseConnectorArguments(['--hub', 'https://dev.cloudpit.dev'])),
    /--config/,
  );

  const { output, logs, errors } = captureOutput();
  const command = createConnectorCommand({ output, environment: {} });
  assert.notEqual(await command.execute([]), 0);
  assert.match(errors.join('\n'), /--config/);
  errors.length = 0;
  logs.length = 0;
  // A config-supplied dead hub is rejected before any device flow starts.
  assert.notEqual(await command.execute(['--config', badHubConfigPath]), 0);
  assert.match(errors.join('\n'), /api\/connector/);
  assert.equal(logs.join(''), '');
});

test('AC1/AC2: device flow prints one authorization line and persists 0600 credentials without leaks', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-flow-'));
  const credentialsDirectory = path.join(directory, 'state');
  const credentialsPath = path.join(credentialsDirectory, 'credentials.json');
  const configPath = await writeConfig(directory, {
    instanceName: 'workstation',
    credentialsPath,
  });
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });

  const hub = await startFakeHub(t);
  const { output, logs, errors } = captureOutput();
  const signals = captureSignals();
  const tunnels: string[] = [];
  const createTunnel = (): CloudflaredManager => ({
    start() { tunnels.push('start'); },
    async stop() { tunnels.push('stop'); },
    getState() { return { state: tunnels.at(-1) === 'start' ? 'running' : 'stopped', pid: null, restarts: 0, lastError: null, lastDisconnect: null }; },
    getLogs() { return []; },
  });
  const command = createConnectorCommand({
    output,
    environment: {},
    version: '3.2.0',
    resolveBinary: () => ({
      path: '/fake/cloudflared',
      version: '2026.12.1',
      platform: 'linux',
      arch: 'x64',
      releaseAsset: 'fake',
      sha256: 'fake',
    }),
    createTunnel,
    onSignals: signals.onSignals,
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, Math.min(milliseconds, 10))),
    heartbeat: fakeTimers().heartbeat,
  });

  const run = command.execute(['--config', configPath, '--hub', hub.baseUrl]);
  t.after(() => {
    try { signals.send('SIGTERM'); } catch { /* startup never assigned a handler */ }
  });
  const stdoutWithLine = await waitFor('DEVICE_AUTHORIZATION line', () => {
    const text = logs.join('\n');
    return text.includes('DEVICE_AUTHORIZATION: ') ? text : null;
  });
  const authorizationLines = stdoutWithLine
    .split('\n')
    .filter((line) => line.startsWith('DEVICE_AUTHORIZATION: '));
  assert.equal(authorizationLines.length, 1, 'exactly one DEVICE_AUTHORIZATION line');
  const authorization = JSON.parse(authorizationLines[0].slice('DEVICE_AUTHORIZATION: '.length)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(authorization).sort(), [
    'expiresInSeconds', 'intervalSeconds', 'userCode', 'verificationUri', 'verificationUriComplete',
  ]);
  assert.deepEqual(authorization, {
    userCode: AUTHORIZATION.userCode,
    verificationUri: AUTHORIZATION.verificationUri,
    verificationUriComplete: AUTHORIZATION.verificationUriComplete,
    intervalSeconds: AUTHORIZATION.interval,
    expiresInSeconds: AUTHORIZATION.expiresIn,
  });

  hub.state.approved = true;
  await waitFor('credentials file', () => existsSync(credentialsPath));
  await waitFor('first heartbeat + tunnel start', () => hub.state.heartbeatCalls >= 1 && tunnels.includes('start'));

  assert.equal((await stat(credentialsPath)).mode & 0o777, 0o600, 'credentials must be mode 0600');
  assert.deepEqual(await readdir(credentialsDirectory), ['credentials.json'], 'atomic write leaves no temp file');
  const stored = JSON.parse(await readFile(credentialsPath, 'utf8')) as {
    version: number;
    savedAt: string;
    credentials: Record<string, unknown>;
  };
  assert.equal(stored.version, 1);
  assert.ok(typeof stored.savedAt === 'string' && stored.savedAt.length > 0);
  assert.equal(stored.credentials.instanceId, CREDENTIALS.instanceId);
  assert.equal(stored.credentials.publicOrigin, CREDENTIALS.publicOrigin);
  assert.equal(stored.credentials.tunnelToken, TUNNEL_TOKEN);
  assert.equal(stored.credentials.instanceSecret, INSTANCE_SECRET);

  const argvText = JSON.stringify(['--config', configPath, '--hub', hub.baseUrl]);
  const stdout = logs.join('\n');
  const stderr = errors.join('\n');
  const configText = await readFile(configPath, 'utf8');
  for (const secret of [TUNNEL_TOKEN, INSTANCE_SECRET]) {
    assert.ok(!stdout.includes(secret), 'stdout must not carry a secret');
    assert.ok(!stderr.includes(secret), 'stderr must not carry a secret');
    assert.ok(!configText.includes(secret), 'config file must not carry a secret');
    assert.ok(!argvText.includes(secret), 'argv must not carry a secret');
  }

  signals.send('SIGTERM');
  assert.equal(await run, 0, 'SIGTERM exits 0');
  assert.ok(signals.detached() >= 1, 'signal listeners are detached on shutdown');
  assert.equal(logs.join('\n').split('DEVICE_AUTHORIZATION: ').length - 1, 1, 'still exactly one authorization line');
});

test('AC2: a group/world-readable credentials file is refused legibly without leaks', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-insecure-'));
  const credentialsPath = path.join(directory, 'credentials.json');
  const configPath = await writeConfig(directory, { credentialsPath });
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });

  const store = createCloudCredentialsStore({ filePath: credentialsPath });
  await store.save(CREDENTIALS);
  await chmod(credentialsPath, 0o644);

  const { output, logs, errors } = captureOutput();
  const signals = captureSignals();
  const command = createConnectorCommand({ output, onSignals: signals.onSignals });
  const exitCode = await command.execute(['--config', configPath, '--hub', 'https://hub.cloudpit.dev/api/connector']);

  assert.notEqual(exitCode, 0);
  const stderr = errors.join('\n');
  assert.match(stderr, /group\/world readable|chmod 600|insecure/i);
  assert.ok(!logs.join('\n').includes('DEVICE_AUTHORIZATION'), 'no device flow may start');
  for (const secret of [TUNNEL_TOKEN, INSTANCE_SECRET]) {
    assert.ok(!stderr.includes(secret));
    assert.ok(!logs.join('\n').includes(secret));
  }
  assert.equal((await stat(credentialsPath)).mode & 0o777, 0o644, 'connector does not silently chmod');
  assert.ok(signals.detached() >= 1, 'signal listeners are detached on shutdown');
});

test('AC3: fake cloudflared starts with token in env, forwards registration, and stops on SIGTERM/SIGINT', async (t) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    const directory = await mkdtemp(path.join(os.tmpdir(), `connector-tunnel-${signal}-`));
    const credentialsPath = path.join(directory, 'state', 'credentials.json');
    const configPath = await writeConfig(directory, {
      credentialsPath,
      cloudflaredBinaryPath: '/configured/cloudflared',
    });
    t.after(async () => { await rm(directory, { recursive: true, force: true }); });

    const store = createCloudCredentialsStore({ filePath: credentialsPath });
    await store.save(CREDENTIALS);
    const fakeBinary = path.join(directory, 'fake-cloudflared.cjs');
    writeFileSync(fakeBinary, FAKE_CLOUDFLARED_SOURCE, { mode: 0o755 });

    const hub = await startFakeHub(t);
    hub.state.heartbeatStatus = 'active';
    const { output, logs, errors } = captureOutput();
    const signals = captureSignals();
    const timers = fakeTimers();
    const seenConfigs: Record<string, unknown>[] = [];
    const command = createConnectorCommand({
      output,
      resolveBinary: (config) => {
        seenConfigs.push({ ...config });
        return {
          path: fakeBinary,
          version: '2026.12.1',
          platform: 'linux',
          arch: 'x64',
          releaseAsset: 'fake',
          sha256: 'fake',
        };
      },
      createTunnel: (options) => createCloudflaredManager({
        ...options,
        env: { ...process.env, FAKE_CLOUDFLARED_DIR: directory },
        stopTimeoutMs: 3000,
        disconnectTimeoutMs: 100,
      }),
      onSignals: signals.onSignals,
      heartbeat: timers.heartbeat,
      version: '3.2.0',
    });

    const run = command.execute(['--config', configPath, '--hub', hub.baseUrl]);
    t.after(() => {
      try { signals.send('SIGTERM'); } catch { /* startup never assigned a handler */ }
    });
    const outputWithRegistration = await waitFor('Registered tunnel connection', () => {
      const text = logs.join('\n');
      return text.includes('Registered tunnel connection') ? text : null;
    });
    assert.match(outputWithRegistration, /Registered tunnel connection/);
    const seenConfig = seenConfigs[0];
    assert.equal(seenConfig?.cloudflaredBinaryPath, '/configured/cloudflared');
    assert.equal(seenConfig?.credentialsPath, credentialsPath);

    const argvEntries = readFileSync(path.join(directory, 'argv.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { argv: string[]; tokenInEnv: boolean; tokenHash: string });
    assert.ok(argvEntries.length >= 1);
    const expectedHash = createHash('sha256').update(TUNNEL_TOKEN).digest('hex');
    for (const entry of argvEntries) {
      assert.ok(entry.tokenInEnv, 'TUNNEL_TOKEN must be in the child environment');
      assert.equal(entry.tokenHash, expectedHash);
      const argvText = entry.argv.join(' ');
      assert.ok(!argvText.includes(TUNNEL_TOKEN), 'tunnel token must never reach argv');
      assert.ok(!argvText.includes(INSTANCE_SECRET), 'instance secret must never reach argv');
    }

    // The fake binary writes stdout then stderr; the connector redacts each chunk on its own
    // 'data' tick, so wait for the redaction instead of racing the stdout line the test awaited.
    const stderr = await waitFor('redacted connector stderr', () => {
      const text = errors.join('\n');
      return text.includes('[REDACTED]') ? text : null;
    });
    const stdout = logs.join('\n');
    assert.ok(!stdout.includes(TUNNEL_TOKEN) && !stderr.includes(TUNNEL_TOKEN), 'raw token is redacted');
    assert.ok(!stdout.includes(INSTANCE_SECRET) && !stderr.includes(INSTANCE_SECRET));
    assert.match(stderr, /\[REDACTED\]/, 'the fake binary echoed the token and the connector redacted it');

    const readyPath = path.join(directory, 'ready.log');
    await waitFor('fake cloudflared ready log', () => existsSync(readyPath));
    const pid = Number(readFileSync(readyPath, 'utf8').trim().split('\n')[0]);
    assert.ok(pid > 0);
    signals.send(signal);
    assert.equal(await run, 0, `${signal} exits 0`);
    assert.match(logs.join('\n'), new RegExp(`stopping \\(${signal}\\)`));
    await waitFor('child stop log', () => {
      const stopPath = path.join(directory, 'stops.log');
      return existsSync(stopPath) && readFileSync(stopPath, 'utf8').includes('SIGTERM');
    });
    await waitFor('child process exit', () => !isProcessAlive(pid));
    assert.ok(signals.detached() >= 1, 'signal listeners are detached on shutdown');
  }
});

test('AC3: the connector resolves the SHA-256-pinned binary and refuses an unverified/missing one', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-binary-'));
  const credentialsPath = path.join(directory, 'credentials.json');
  const store = createCloudCredentialsStore({ filePath: credentialsPath });
  await store.save(CREDENTIALS);
  const originalRoot = process.env.CLOUDFLARED_BINARY_ROOT;
  t.after(async () => {
    if (originalRoot === undefined) delete process.env.CLOUDFLARED_BINARY_ROOT;
    else process.env.CLOUDFLARED_BINARY_ROOT = originalRoot;
    await rm(directory, { recursive: true, force: true });
  });

  const emptyRoot = path.join(directory, 'empty-binary-root');
  const missingConfig = await writeConfig(directory, { credentialsPath });
  process.env.CLOUDFLARED_BINARY_ROOT = emptyRoot;
  const missing = captureOutput();
  const missingSignals = captureSignals();
  const missingCommand = createConnectorCommand({ output: missing.output, onSignals: missingSignals.onSignals });
  assert.equal(await missingCommand.execute(['--config', missingConfig, '--hub', 'https://hub.cloudpit.dev/api/connector']), 1);
  assert.match(missing.errors.join('\n'), /cloudflared|binary/i);
  assert.equal(missingSignals.detached(), 1);

  const wrongBinary = path.join(directory, 'not-cloudflared');
  await writeFile(wrongBinary, 'not the pinned cloudflared bytes', 'utf8');
  const checksumConfig = path.join(directory, 'connector-checksum.json');
  await writeFile(checksumConfig, JSON.stringify({ credentialsPath, cloudflaredBinaryPath: wrongBinary }), 'utf8');
  const checksum = captureOutput();
  const checksumSignals = captureSignals();
  const checksumCommand = createConnectorCommand({ output: checksum.output, onSignals: checksumSignals.onSignals });
  assert.equal(await checksumCommand.execute(['--config', checksumConfig, '--hub', 'https://hub.cloudpit.dev/api/connector']), 1);
  assert.match(checksum.errors.join('\n'), /checksum mismatch|unsupported-platform|cloudflared/i);
  assert.ok(!checksum.errors.join('\n').includes(TUNNEL_TOKEN));
  assert.equal(checksumSignals.detached(), 1);
});

test('AC4: heartbeat active starts, suspended stops but keeps credentials, revoked stops and refuses credentials', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'connector-lifecycle-'));
  const credentialsPath = path.join(directory, 'state', 'credentials.json');
  const configPath = await writeConfig(directory, { credentialsPath });
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });

  const store = createCloudCredentialsStore({ filePath: credentialsPath });
  await store.save(CREDENTIALS);
  const hub = await startFakeHub(t);
  const { output, logs } = captureOutput();
  const signals = captureSignals();
  const timers = fakeTimers();
  const tunnelCalls: string[] = [];
  let tunnelState: 'stopped' | 'running' = 'stopped';
  const createTunnel = (): CloudflaredManager => ({
    start() {
      tunnelCalls.push('start');
      tunnelState = 'running';
    },
    async stop() {
      tunnelCalls.push('stop');
      tunnelState = 'stopped';
    },
    getState() {
      return { state: tunnelState, pid: null, restarts: 0, lastError: null, lastDisconnect: null };
    },
    getLogs() { return []; },
  });
  const sessions: Array<{ lifecycle: CloudLifecycle; heartbeat: HeartbeatService }> = [];
  const command = createConnectorCommand({
    output,
    resolveBinary: () => ({
      path: '/fake/cloudflared',
      version: '2026.12.1',
      platform: 'linux',
      arch: 'x64',
      releaseAsset: 'fake',
      sha256: 'fake',
    }),
    createTunnel,
    onSignals: signals.onSignals,
    heartbeat: timers.heartbeat,
    onSession: (next) => { sessions.push(next); },
  });

  const count = (action: string): number => tunnelCalls.filter((entry) => entry === action).length;
  const run = command.execute(['--config', configPath, '--hub', hub.baseUrl]);
  t.after(() => {
    try { signals.send('SIGTERM'); } catch { /* startup never assigned a handler */ }
  });

  await waitFor('initial active heartbeat starts the tunnel', () => hub.state.heartbeatCalls >= 1 && count('start') === 1 && sessions.length > 0);
  const session = sessions[0];
  assert.ok(session);
  assert.notEqual(await session.lifecycle.readCredentials(), null, 'credentials load while active');

  hub.state.heartbeatStatus = 'suspended';
  await waitFor('heartbeat timer after active', () => timers.scheduled() !== null);
  timers.fire();
  await waitFor('suspended stops the tunnel', () => count('stop') === 1);
  assert.equal(session.lifecycle.getSnapshot().status, 'suspended');
  assert.notEqual(await session.lifecycle.readCredentials(), null, 'suspended keeps credentials loadable');
  assert.ok((await stat(credentialsPath)).size > 0, 'credential file remains on disk');

  hub.state.heartbeatStatus = 'active';
  await waitFor('heartbeat timer after suspended', () => timers.scheduled() !== null);
  timers.fire();
  await waitFor('active resumes the tunnel', () => count('start') === 2);
  assert.equal(session.lifecycle.getSnapshot().status, 'active');

  hub.state.heartbeatStatus = 'revoked';
  await waitFor('heartbeat timer after resume', () => timers.scheduled() !== null);
  timers.fire();
  assert.equal(await run, 0, 'revoked ends the foreground command cleanly');
  assert.equal(count('stop'), 2, 'revoked stops the running tunnel');
  assert.equal(session.lifecycle.getSnapshot().status, 'revoked');
  assert.equal(session.lifecycle.retainsCredentials(), false);
  assert.equal(await session.lifecycle.readCredentials(), null, 'revoked refuses credential use');
  assert.notEqual(await store.load(), null, 'the file remains; the reader refuses');
  assert.equal(session.heartbeat.getState().running, false);
  assert.match(logs.join('\n'), /credentials refused after revocation/);
  assert.ok(signals.detached() >= 1, 'signal listeners are detached on shutdown');
});

test('AC5: release identity, docs, release notes, shim and the built CLI surface', async (t) => {
  const identity = computeConnectorReleaseIdentity({
    applicationRoot: '/repo',
    clientVersion: '3.2.0',
    runGit: (argumentsList) => {
      if (argumentsList[0] === 'rev-parse') return 'abc123';
      if (argumentsList[0] === 'describe') return 'v3.2.0-m2-connector.3';
      if (argumentsList[0] === 'status') return ' M server/modules/cli/cli.service.ts';
      return null;
    },
  });
  assert.deepEqual(identity, {
    tag: 'v3.2.0-m2-connector.3',
    sha: 'abc123',
    source: 'git',
    dirty: true,
    clientVersion: '3.2.0',
    contract: 'connector-api-v1.0.0',
  });
  const noGit = computeConnectorReleaseIdentity({
    applicationRoot: '/repo',
    clientVersion: '3.2.0',
    runGit: () => null,
  });
  assert.equal(noGit.tag, null);
  assert.equal(noGit.sha, null);
  assert.equal(noGit.source, 'package');
  assert.equal(noGit.dirty, false);

  const version = captureOutput();
  const versionCommand = createConnectorCommand({
    output: version.output,
    readReleaseIdentity: () => identity,
  });
  assert.equal(await versionCommand.execute(['--version']), 0);
  assert.equal(version.logs.length, 1);
  assert.deepEqual(JSON.parse(version.logs[0] ?? ''), identity);
  assert.ok(!version.logs[0]?.includes('tunnelToken'));
  assert.ok(!version.logs[0]?.includes(TUNNEL_TOKEN));

  const doc = readFileSync(path.join(APPLICATION_ROOT, 'docs', 'operations', 'remote-access-connector.md'), 'utf8');
  assert.match(doc, /cloudpit connector --config <path> --hub <origin>/);
  assert.match(doc, /~\/\.local\/share\/cloudpit\/connector\/connector\.mjs/);
  assert.match(doc, /--version/);
  const releaseNotesPath = path.join(APPLICATION_ROOT, 'docs', 'releases', 'v3.2.0-m2-connector.3.md');
  const releaseNotes = readFileSync(releaseNotesPath, 'utf8');
  assert.match(releaseNotes, /NOT EXECUTED/);
  assert.match(releaseNotes, /git tag -a v3\.2\.0-m2-connector\.3/);
  for (const secret of [TUNNEL_TOKEN, INSTANCE_SECRET]) {
    assert.ok(!doc.includes(secret) && !releaseNotes.includes(secret));
  }

  const shimRoot = await mkdtemp(path.join(os.tmpdir(), 'connector-shim-'));
  t.after(async () => { await rm(shimRoot, { recursive: true, force: true }); });
  const fakeCliDir = path.join(shimRoot, 'app');
  await mkdir(path.join(fakeCliDir, 'dist-server', 'server', 'modules', 'cli'), { recursive: true });
  const shimCli = path.join(fakeCliDir, 'dist-server', 'server', 'modules', 'cli', 'cli.js');
  await writeFile(shimCli, `
const fs = require('node:fs');
console.log('SHIM_ARGS ' + JSON.stringify(process.argv.slice(2)));
const waitFile = process.env.SHIM_WAIT_FILE;
if (waitFile) {
  fs.writeFileSync(waitFile, String(process.pid));
  process.on('SIGTERM', () => { fs.writeFileSync(waitFile + '.stop', 'SIGTERM'); process.exit(0); });
  setInterval(() => {}, 1000);
}
`, 'utf8');
  const shimArgs = await runNode(SHIM_PATH, ['--config', '/tmp/a.json', '--hub', 'https://dev.cloudpit.dev'], {
    ...process.env,
    CLOUDPIT_APP_ROOT: fakeCliDir,
  });
  assert.equal(shimArgs.code, 0, shimArgs.stderr);
  assert.match(shimArgs.stdout, /SHIM_ARGS \["connector","--config","\/tmp\/a\.json","--hub","https:\/\/dev\.cloudpit\.dev"\]/);

  const waitFile = path.join(shimRoot, 'shim-child.pid');
  const shimChild = spawn(process.execPath, [SHIM_PATH, '--hub', 'https://dev.cloudpit.dev'], {
    env: { ...process.env, CLOUDPIT_APP_ROOT: fakeCliDir, SHIM_WAIT_FILE: waitFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { shimChild.kill('SIGKILL'); });
  await waitFor('shim child started', () => existsSync(waitFile));
  const childPid = Number(readFileSync(waitFile, 'utf8').trim());
  const shimExit = new Promise<number | null>((resolve) => shimChild.on('exit', (code) => resolve(code)));
  shimChild.kill('SIGTERM');
  assert.equal(await shimExit, 0, 'the shim forwards SIGTERM and exits with the child code 0');
  await waitFor('shim child stop', () => existsSync(`${waitFile}.stop`));
  await waitFor('shim child exit', () => !isProcessAlive(childPid));

  const isolatedHome = await mkdtemp(path.join(os.tmpdir(), 'connector-cli-home-'));
  t.after(async () => { await rm(isolatedHome, { recursive: true, force: true }); });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: isolatedHome,
    DATABASE_PATH: path.join(isolatedHome, 'auth.db'),
  };
  delete environment.VITE_IS_PLATFORM;
  const cliVersion = await runNode(
    TSX_CLI,
    ['--tsconfig', SERVER_TSCONFIG, CLI_ENTRY, 'connector', '--version'],
    environment,
  );
  assert.equal(cliVersion.code, 0, cliVersion.stderr);
  const jsonLine = cliVersion.stdout.trim().split('\n').filter((line) => line.trim().length > 0).at(-1) ?? '';
  const parsed = JSON.parse(jsonLine) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ['tag', 'sha', 'source', 'dirty', 'clientVersion', 'contract']);
  assert.equal(parsed.clientVersion, PACKAGE_VERSION);
  assert.equal(parsed.contract, 'connector-api-v1.0.0');
  assert.ok(parsed.source === 'git' || parsed.source === 'package');
  assert.equal(typeof parsed.dirty, 'boolean');
  assert.ok(parsed.tag === null || typeof parsed.tag === 'string');
  assert.ok(parsed.sha === null || typeof parsed.sha === 'string');
  assert.ok(!cliVersion.stdout.includes(TUNNEL_TOKEN));
});

function runNode(
  script: string,
  argumentsList: string[],
  environment: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...argumentsList], {
      cwd: APPLICATION_ROOT,
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out running ${script}`));
    }, 60_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
