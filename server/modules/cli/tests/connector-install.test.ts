/**
 * Criterion file for `cloudpit connector install-cloudflared`
 * (gap-cloudflared-installer).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cli/tests/connector-install.test.ts
 *
 * Drives the command through `createCliService` (the real dispatch path) and
 * directly for argument/exit-code edges. The release host is a LOCAL fake HTTP
 * server; the real GitHub release is never contacted. Covers: the machine
 * readable path/version/sha256 line, `--root` over `CLOUDFLARED_BINARY_ROOT`,
 * unsupported platform, checksum mismatch, missing asset, idempotent rerun,
 * corrupt-existing refusal / `--force`, usage errors, help, non-interactivity
 * and secret-free output.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import type { CliOutput } from '@/shared/types.js';

import type { CloudflaredBinaryPin } from '../../cloud/index.js';
import { createCliService } from '../cli.service.js';
import { createConnectorInstallCommand } from '../connector-install.command.js';

const VERSION = '2026.12.1';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tempRoot(t: TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'connector-install-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function pinFor(bytes: Uint8Array, overrides: Partial<CloudflaredBinaryPin> = {}): CloudflaredBinaryPin {
  return {
    version: VERSION,
    platform: 'linux',
    arch: 'x64',
    releaseAsset: 'cloudflared-linux-amd64',
    releaseAssetSha256: sha256(bytes),
    executableName: 'cloudflared',
    executableSha256: sha256(bytes),
    ...overrides,
  };
}

function captureOutput(): { output: CliOutput; logs: string[]; errors: string[] } {
  const logs: string[] = [];
  const errors: string[] = [];
  const output: CliOutput = {
    log: (message = '') => { logs.push(message); },
    error: (message = '') => { errors.push(message); },
  };
  return { output, logs, errors };
}

async function startReleaseServer(t: TestContext, body: Uint8Array): Promise<{ baseUrl: string; requests: string[] }> {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const requestPath = request.url ?? '/';
    requests.push(requestPath);
    if (requestPath === `/releases/download/${VERSION}/cloudflared-linux-amd64`) {
      response.statusCode = 200;
      response.end(Buffer.from(body));
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { baseUrl: `http://127.0.0.1:${address.port}/releases/download`, requests };
}

function commandFor(options: {
  logs: string[];
  errors: string[];
  environment?: Record<string, string | undefined>;
  releaseBaseUrl: string;
  pins: CloudflaredBinaryPin[];
  platform?: string;
}): { execute(argumentsList: string[]): Promise<number> } {
  const output: CliOutput = {
    log: (message = '') => { options.logs.push(message); },
    error: (message = '') => { options.errors.push(message); },
  };
  return createConnectorInstallCommand({
    output,
    environment: options.environment ?? {},
    releaseBaseUrl: options.releaseBaseUrl,
    pins: options.pins,
    ...(options.platform ? { platform: options.platform } : {}),
  });
}

function createDispatchHarness(installer: { execute(argumentsList: string[]): Promise<number> }): {
  run(argumentsList: string[]): Promise<number>;
  logs: string[];
  errors: string[];
} {
  const { output, logs, errors } = captureOutput();
  const service = createCliService({
    applicationRoot: '/application',
    defaultDatabasePath: '/home/user/.cloudpit/auth.db',
    homeDirectory: '/home/user',
    packageMetadata: { version: '3.2.0' },
    environment: {},
    fileSystem: {
      pathExists: () => false,
      getFileStats: () => ({ size: 0, modifiedAt: new Date(0) }),
    },
    output,
    sandboxService: { execute: async () => 0 },
    assetMigrationService: { execute: async () => 0 },
    cloudflaredInstallerService: installer,
    getLatestPackageVersion: async () => '3.2.0',
    updateGlobalPackage: () => undefined,
    startServer: async () => undefined,
    startBrowserUseMcp: async () => undefined,
  });
  return { run: (argumentsList) => service.run(argumentsList), logs, errors };
}

function parseJsonLine(lines: string[], label: string): Record<string, unknown> {
  const content = lines.filter((line) => line.trim().length > 0);
  assert.equal(content.length, 1, `${label} must print exactly one line`);
  return JSON.parse(content[0] ?? '{}') as Record<string, unknown>;
}

test('AC1: `connector install-cloudflared` dispatches, installs 0755 and prints path/version/sha256', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('#!/bin/sh\necho cli-installed\n');
  const server = await startReleaseServer(t, bytes);
  const { logs, errors } = captureOutput();
  const harness = createDispatchHarness(commandFor({
    logs,
    errors,
    releaseBaseUrl: server.baseUrl,
    pins: [pinFor(bytes)],
  }));

  const stdinListeners = process.stdin.listenerCount('data');
  const exitCode = await harness.run(['connector', 'install-cloudflared', '--root', root]);
  assert.equal(exitCode, 0);
  assert.equal(process.stdin.listenerCount('data'), stdinListeners, 'the command never reads stdin');
  assert.ok(!process.stdin.isTTY, 'the contract is exercised without a TTY');
  assert.equal(errors.length, 0);

  const result = parseJsonLine(logs, 'install result');
  const destination = path.join(root, VERSION, 'cloudflared');
  assert.equal(result.ok, true);
  assert.equal(result.path, destination);
  assert.equal(result.version, VERSION);
  assert.equal(result.sha256, sha256(bytes));
  assert.equal(result.reused, false);
  assert.ok(existsSync(destination));
  assert.equal((await stat(destination)).mode & 0o777, 0o755);
});

test('AC4: --root wins over CLOUDFLARED_BINARY_ROOT; the environment selects the root otherwise', async (t) => {
  const bytes = Buffer.from('root-precedence-binary');
  const server = await startReleaseServer(t, bytes);
  const environmentRoot = tempRoot(t);
  const flagRoot = tempRoot(t);
  const pins = [pinFor(bytes)];

  const bare = captureOutput();
  const bareExit = await commandFor({
    logs: bare.logs,
    errors: bare.errors,
    environment: { CLOUDFLARED_BINARY_ROOT: environmentRoot },
    releaseBaseUrl: server.baseUrl,
    pins,
  }).execute([]);
  assert.equal(bareExit, 0);
  assert.equal(
    parseJsonLine(bare.logs, 'env result').path,
    path.join(environmentRoot, VERSION, 'cloudflared'),
  );

  const flagged = captureOutput();
  const flagExit = await commandFor({
    logs: flagged.logs,
    errors: flagged.errors,
    environment: { CLOUDFLARED_BINARY_ROOT: environmentRoot },
    releaseBaseUrl: server.baseUrl,
    pins,
  }).execute(['--root', flagRoot]);
  assert.equal(flagExit, 0);
  assert.equal(parseJsonLine(flagged.logs, 'flag result').path, path.join(flagRoot, VERSION, 'cloudflared'));
});

test('AC2: unsupported platform, checksum mismatch and a missing asset have stable codes/exit codes', async (t) => {
  const root = tempRoot(t);
  const pinnedBytes = Buffer.from('pinned-bytes');
  const tamperedBytes = Buffer.from('tampered-bytes');
  const server = await startReleaseServer(t, tamperedBytes);

  const unsupported = captureOutput();
  const unsupportedExit = await commandFor({
    logs: unsupported.logs,
    errors: unsupported.errors,
    releaseBaseUrl: server.baseUrl,
    pins: [pinFor(pinnedBytes)],
    platform: 'sunos',
  }).execute(['--root', root]);
  assert.equal(unsupportedExit, 3);
  assert.equal(parseJsonLine(unsupported.errors, 'unsupported error').code, 'unsupported-platform');

  const mismatch = captureOutput();
  const mismatchExit = await commandFor({
    logs: mismatch.logs,
    errors: mismatch.errors,
    releaseBaseUrl: server.baseUrl,
    pins: [pinFor(pinnedBytes)],
  }).execute(['--root', root]);
  assert.equal(mismatchExit, 5);
  assert.equal(parseJsonLine(mismatch.errors, 'mismatch error').code, 'checksum-mismatch');
  assert.equal(existsSync(path.join(root, VERSION, 'cloudflared')), false);

  const missing = captureOutput();
  const missingExit = await commandFor({
    logs: missing.logs,
    errors: missing.errors,
    releaseBaseUrl: server.baseUrl,
    pins: [pinFor(pinnedBytes, { releaseAsset: 'cloudflared-absent-asset' })],
  }).execute(['--root', root]);
  assert.equal(missingExit, 4);
  assert.equal(parseJsonLine(missing.errors, 'missing error').code, 'asset-missing');
});

test('AC3: a second run reuses the verified binary; a corrupt one needs --force', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('idempotent-binary');
  const server = await startReleaseServer(t, bytes);
  const pins = [pinFor(bytes)];

  const first = captureOutput();
  assert.equal(await commandFor({ logs: first.logs, errors: first.errors, releaseBaseUrl: server.baseUrl, pins }).execute([
    '--root', root,
  ]), 0);
  const second = captureOutput();
  assert.equal(await commandFor({ logs: second.logs, errors: second.errors, releaseBaseUrl: server.baseUrl, pins }).execute([
    '--root', root,
  ]), 0);
  assert.equal(parseJsonLine(second.logs, 'second run').reused, true);
  assert.equal(server.requests.length, 1, 'the second run downloads nothing');

  const destination = path.join(root, VERSION, 'cloudflared');
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, 'corrupt');
  const refused = captureOutput();
  assert.equal(await commandFor({ logs: refused.logs, errors: refused.errors, releaseBaseUrl: server.baseUrl, pins }).execute([
    '--root', root,
  ]), 6);
  assert.equal(parseJsonLine(refused.errors, 'corrupt refusal').code, 'existing-binary-corrupt');
  assert.equal(readFileSync(destination, 'utf8'), 'corrupt', 'refused without --force rewrote nothing');

  const forced = captureOutput();
  assert.equal(await commandFor({ logs: forced.logs, errors: forced.errors, releaseBaseUrl: server.baseUrl, pins }).execute([
    '--root', root, '--force',
  ]), 0);
  assert.equal(readFileSync(destination).toString(), bytes.toString());
});

test('usage errors exit 2 and help exits 0 without installing', async (t) => {
  const bytes = Buffer.from('usage-binary');
  const server = await startReleaseServer(t, bytes);
  const pins = [pinFor(bytes)];

  for (const badArguments of [['--bogus'], ['--root'], ['positional']]) {
    const { logs, errors } = captureOutput();
    const exitCode = await commandFor({ logs, errors, releaseBaseUrl: server.baseUrl, pins }).execute(badArguments);
    assert.equal(exitCode, 2, `usage error for ${badArguments.join(' ')}`);
    assert.equal(parseJsonLine(errors, 'usage error').code, 'usage');
  }

  const help = captureOutput();
  const helpExit = await commandFor({ logs: help.logs, errors: help.errors, releaseBaseUrl: server.baseUrl, pins })
    .execute(['--help']);
  assert.equal(helpExit, 0);
  assert.match(help.logs.join('\n'), /Usage:/);
  assert.match(help.logs.join('\n'), /no sudo, no TTY/);
  assert.equal(server.requests.length, 0, 'help installs nothing');
});

test('AC5: output never carries a tunnel/instance secret', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('secret-free-binary');
  const server = await startReleaseServer(t, bytes);
  const tunnelToken = 'tunnel-token-should-never-print-123';
  const instanceSecret = 'instance-secret-should-never-print-456';
  const { logs, errors } = captureOutput();
  const exitCode = await commandFor({
    logs,
    errors,
    environment: {
      CLOUDFLARED_BINARY_ROOT: root,
      TUNNEL_TOKEN: tunnelToken,
      INSTANCE_SECRET: instanceSecret,
    },
    releaseBaseUrl: server.baseUrl,
    pins: [pinFor(bytes)],
  }).execute([]);
  assert.equal(exitCode, 0);
  const outputText = [...logs, ...errors].join('\n');
  assert.ok(!outputText.includes(tunnelToken));
  assert.ok(!outputText.includes(instanceSecret));
});
