/**
 * Criterion file for the pinned cloudflared installer (gap-cloudflared-installer).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/cloud/tests/cloudflared-installer.test.ts
 *
 * The download half is exercised against a LOCAL fake HTTP server — the real
 * GitHub release is never contacted. Covers: verified install at 0755 under
 * `<root>/<version>/cloudflared`, checksum mismatch writing nothing, a missing
 * asset (404), idempotent second run (no request, byte-identical file), a
 * corrupt existing binary refused unless `--force`, root selection, unsupported
 * platform, the darwin `.tgz` extraction path and the unchanged default root.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  defaultCloudflaredBinaryRoot,
  type CloudflaredBinaryPin,
} from '../cloudflared/cloudflared-binary.service.js';
import {
  CloudflaredInstallError,
  installCloudflared,
} from '../cloudflared/cloudflared-installer.service.js';

const VERSION = '2026.12.1';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tempRoot(t: TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'cloudflared-installer-'));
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

/** A minimal ustar entry; the installer's reader ignores the checksum field. */
function tarEntry(name: string, bytes: Uint8Array): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000755\0', 100, 8, 'utf8');
  header.write('0000000\0', 108, 8, 'utf8');
  header.write('0000000\0', 116, 8, 'utf8');
  header.write(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'utf8');
  header.write('00000000000\0', 136, 12, 'utf8');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'utf8');
  header.write('ustar\0', 257, 6, 'utf8');
  header.write('00', 263, 2, 'utf8');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');
  const padding = Buffer.alloc((512 - (bytes.length % 512)) % 512);
  return Buffer.concat([header, bytes, padding]);
}

type ReleaseServer = {
  baseUrl: string;
  requests: string[];
};

async function startReleaseServer(t: TestContext, body: Uint8Array): Promise<ReleaseServer> {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const requestPath = request.url ?? '/';
    requests.push(requestPath);
    const answer = requestPath === `/releases/download/${VERSION}/cloudflared-linux-amd64`
      || requestPath === `/releases/download/${VERSION}/cloudflared-darwin-arm64.tgz`
      ? { status: 200, body }
      : { status: 404 };
    response.statusCode = answer.status;
    response.end(answer.body ? Buffer.from(answer.body) : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    baseUrl: `http://127.0.0.1:${address.port}/releases/download`,
    requests,
  };
}

test('AC1: verifies the pinned asset and installs it atomically at 0755', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('#!/bin/sh\necho cloudflared-fixture\n');
  const server = await startReleaseServer(t, bytes);
  const result = await installCloudflared({ pins: [pinFor(bytes)], rootDir: root, releaseBaseUrl: server.baseUrl });

  const expectedPath = path.join(root, VERSION, 'cloudflared');
  assert.equal(result.path, expectedPath);
  assert.equal(result.version, VERSION);
  assert.equal(result.sha256, sha256(bytes));
  assert.equal(result.reused, false);
  assert.equal(server.requests.length, 1, 'exactly one download');
  assert.ok(existsSync(expectedPath));
  assert.equal(readFileSync(expectedPath).toString(), bytes.toString());
  assert.equal((await stat(expectedPath)).mode & 0o777, 0o755, 'installed binary must be 0755');
  assert.deepEqual(await readdir(path.join(root, VERSION)), ['cloudflared'], 'no temp file is left behind');
});

test('AC2: a checksum mismatch writes nothing and names checksum-mismatch', async (t) => {
  const root = tempRoot(t);
  const pinnedBytes = Buffer.from('pinned-bytes');
  const servedBytes = Buffer.from('tampered-bytes');
  const server = await startReleaseServer(t, servedBytes);
  await assert.rejects(
    installCloudflared({
      pins: [pinFor(pinnedBytes)],
      rootDir: root,
      releaseBaseUrl: server.baseUrl,
    }),
    (error: unknown) => error instanceof CloudflaredInstallError && error.code === 'checksum-mismatch',
  );
  assert.equal(existsSync(path.join(root, VERSION, 'cloudflared')), false, 'no file may be written');
  assert.equal(existsSync(path.join(root, VERSION)), false, 'the version directory is only created for a verified write');
});

test('AC2: a missing asset (404) fails with asset-missing and writes nothing', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('pinned-bytes');
  const server = await startReleaseServer(t, bytes);
  await assert.rejects(
    installCloudflared({
      pins: [pinFor(bytes, { releaseAsset: 'cloudflared-missing-asset' })],
      rootDir: root,
      releaseBaseUrl: server.baseUrl,
    }),
    (error: unknown) => error instanceof CloudflaredInstallError && error.code === 'asset-missing',
  );
  assert.equal(existsSync(path.join(root, VERSION, 'cloudflared')), false);
});

test('AC3: a second run reuses the verified binary without a download or rewrite', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('reused-binary');
  const server = await startReleaseServer(t, bytes);
  const options = { pins: [pinFor(bytes)], rootDir: root, releaseBaseUrl: server.baseUrl };

  const first = await installCloudflared(options);
  const before = await stat(first.path);
  const second = await installCloudflared(options);
  const after = await stat(second.path);

  assert.equal(second.reused, true);
  assert.equal(second.sha256, first.sha256);
  assert.equal(server.requests.length, 1, 'the second run must not download');
  assert.equal(after.ino, before.ino, 'the verified binary is not rewritten');
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test('AC3: a corrupt existing binary is refused, and --force replaces it after verification', async (t) => {
  const root = tempRoot(t);
  const installDir = path.join(root, VERSION);
  const destination = path.join(installDir, 'cloudflared');
  await mkdir(installDir, { recursive: true });
  await writeFile(destination, 'corrupt-existing-bytes');
  const bytes = Buffer.from('verified-replacement');
  const server = await startReleaseServer(t, bytes);

  await assert.rejects(
    installCloudflared({ pins: [pinFor(bytes)], rootDir: root, releaseBaseUrl: server.baseUrl }),
    (error: unknown) => error instanceof CloudflaredInstallError && error.code === 'existing-binary-corrupt',
  );
  assert.equal(server.requests.length, 0, 'a corrupt existing binary is refused before downloading');
  assert.equal(readFileSync(destination, 'utf8'), 'corrupt-existing-bytes', 'refused silently replaced nothing');

  const forced = await installCloudflared({
    pins: [pinFor(bytes)],
    rootDir: root,
    releaseBaseUrl: server.baseUrl,
    force: true,
  });
  assert.equal(forced.reused, false);
  assert.equal(readFileSync(destination).toString(), bytes.toString());
  assert.equal((await stat(destination)).mode & 0o777, 0o755);
});

test('AC2/AC4: an unsupported platform is refused before any request', async (t) => {
  const root = tempRoot(t);
  const bytes = Buffer.from('pinned-bytes');
  const server = await startReleaseServer(t, bytes);
  await assert.rejects(
    installCloudflared({
      platform: 'sunos',
      arch: 'x64',
      pins: [pinFor(bytes)],
      rootDir: root,
      releaseBaseUrl: server.baseUrl,
    }),
    (error: unknown) => error instanceof CloudflaredInstallError && error.code === 'unsupported-platform',
  );
  assert.equal(server.requests.length, 0);
});

test('AC4: the root option selects the install root and the default root is unchanged', async (t) => {
  const bytes = Buffer.from('rooted-binary');
  const firstRoot = tempRoot(t);
  const secondRoot = tempRoot(t);
  const server = await startReleaseServer(t, bytes);
  const pins = [pinFor(bytes)];

  const first = await installCloudflared({ pins, rootDir: firstRoot, releaseBaseUrl: server.baseUrl });
  const second = await installCloudflared({ pins, rootDir: secondRoot, releaseBaseUrl: server.baseUrl });
  assert.equal(first.path, path.join(firstRoot, VERSION, 'cloudflared'));
  assert.equal(second.path, path.join(secondRoot, VERSION, 'cloudflared'));
  assert.ok(existsSync(first.path) && existsSync(second.path));

  const previous = process.env.CLOUDFLARED_BINARY_ROOT;
  delete process.env.CLOUDFLARED_BINARY_ROOT;
  try {
    assert.equal(
      defaultCloudflaredBinaryRoot(),
      path.join(os.homedir(), '.cloudpit', 'bin', 'cloudflared'),
      'the resolver default root is unchanged',
    );
  } finally {
    if (previous !== undefined) process.env.CLOUDFLARED_BINARY_ROOT = previous;
  }
});

test('the darwin .tgz asset is verified, extracted and installed from the archive', async (t) => {
  const root = tempRoot(t);
  const executable = Buffer.from('#!/bin/sh\necho darwin-cloudflared\n');
  const archive = gzipSync(tarEntry('cloudflared', executable));
  const pin = pinFor(executable, {
    platform: 'darwin',
    arch: 'arm64',
    releaseAsset: 'cloudflared-darwin-arm64.tgz',
    releaseAssetSha256: sha256(archive),
    executableSha256: sha256(executable),
  });
  const server = await startReleaseServer(t, archive);
  const result = await installCloudflared({
    platform: 'darwin',
    arch: 'arm64',
    pins: [pin],
    rootDir: root,
    releaseBaseUrl: server.baseUrl,
  });
  assert.equal(result.releaseAsset, 'cloudflared-darwin-arm64.tgz');
  assert.equal(readFileSync(result.path).toString(), executable.toString());
  assert.equal((await stat(result.path)).mode & 0o777, 0o755);
});
