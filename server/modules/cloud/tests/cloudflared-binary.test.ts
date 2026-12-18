/**
 * Criterion file for the pinned cloudflared binary resolver (M2-2).
 *
 *   npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-binary.test.ts
 *
 * Covers the pinned version and manifest shape (no download), platform/arch
 * selection through an injected deterministic pin table, and the two rejection
 * arms: a binary whose bytes do not match the pin and a binary that is absent.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_PINNED_VERSION,
  CloudflaredBinaryError,
  resolveCloudflaredBinary,
  type CloudflaredBinaryPin,
} from '../cloudflared/cloudflared-binary.service.js';

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tempRoot(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cloudflared-binary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeBinary(rootDir: string, version: string, name: string, bytes: Buffer): string {
  const dir = path.join(rootDir, version);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

function pinFor(
  name: string,
  platform: 'linux' | 'darwin' | 'win32',
  arch: 'x64' | 'arm64',
  bytes: Buffer,
): CloudflaredBinaryPin {
  return {
    version: CLOUDFLARED_PINNED_VERSION,
    platform,
    arch,
    releaseAsset: `fake-${platform}-${arch}`,
    releaseAssetSha256: sha256(bytes),
    executableName: name,
    executableSha256: sha256(bytes),
  };
}

test('the shipped manifest pins one version with unique, complete platform/arch pairs', () => {
  assert.equal(CLOUDFLARED_PINNED_VERSION, '2026.12.1');
  const seen = new Set<string>();
  for (const pin of CLOUDFLARED_BINARY_PINS) {
    assert.equal(pin.version, CLOUDFLARED_PINNED_VERSION);
    assert.match(pin.releaseAssetSha256, /^[0-9a-f]{64}$/);
    assert.match(pin.executableSha256, /^[0-9a-f]{64}$/);
    assert.ok(pin.executableName.length > 0);
    const key = `${pin.platform}/${pin.arch}`;
    assert.ok(!seen.has(key), `duplicate pin for ${key}`);
    seen.add(key);
  }
  assert.deepEqual([...seen].sort(), [
    'darwin/arm64',
    'darwin/x64',
    'linux/arm64',
    'linux/x64',
    'win32/x64',
  ]);
  // A windows pin names the .exe the installer writes; the archive is the .tgz
  // on darwin, so the executable hash is the extracted one.
  const windows = CLOUDFLARED_BINARY_PINS.find((pin) => pin.platform === 'win32');
  assert.equal(windows?.executableName, 'cloudflared.exe');
  const darwinArm = CLOUDFLARED_BINARY_PINS.find(
    (pin) => pin.platform === 'darwin' && pin.arch === 'arm64',
  );
  assert.match(darwinArm?.releaseAsset ?? '', /\.tgz$/);
});

test('platform selection uses the matching pin and returns its path, asset and hash', (t) => {
  const rootDir = tempRoot(t);
  const linuxBytes = Buffer.from('fake-linux-x64-binary');
  const darwinBytes = Buffer.from('fake-darwin-arm64-binary');
  const windowsBytes = Buffer.from('fake-windows-x64-binary');
  writeBinary(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-linux', linuxBytes);
  writeBinary(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-darwin', darwinBytes);
  writeBinary(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-win.exe', windowsBytes);
  const pins = [
    pinFor('cloudflared-linux', 'linux', 'x64', linuxBytes),
    pinFor('cloudflared-darwin', 'darwin', 'arm64', darwinBytes),
    pinFor('cloudflared-win.exe', 'win32', 'x64', windowsBytes),
  ];

  const linux = resolveCloudflaredBinary({ platform: 'linux', arch: 'x64', rootDir, pins });
  assert.equal(linux.platform, 'linux');
  assert.equal(linux.arch, 'x64');
  assert.equal(linux.path, path.join(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-linux'));
  assert.equal(linux.releaseAsset, 'fake-linux-x64');
  assert.equal(linux.sha256, sha256(linuxBytes));

  const darwin = resolveCloudflaredBinary({ platform: 'darwin', arch: 'arm64', rootDir, pins });
  assert.equal(darwin.path, path.join(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-darwin'));

  const windows = resolveCloudflaredBinary({ platform: 'win32', arch: 'x64', rootDir, pins });
  assert.equal(windows.path, path.join(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared-win.exe'));

  assert.throws(
    () => resolveCloudflaredBinary({ platform: 'linux', arch: 'ia32', rootDir, pins }),
    (error: unknown) =>
      error instanceof CloudflaredBinaryError && error.code === 'unsupported-platform',
  );
  assert.throws(
    () => resolveCloudflaredBinary({ platform: 'freebsd', arch: 'x64', rootDir, pins }),
    (error: unknown) =>
      error instanceof CloudflaredBinaryError && error.code === 'unsupported-platform',
  );
});

test('checksum mismatch is rejected and the reading names both hashes', (t) => {
  const rootDir = tempRoot(t);
  const bytes = Buffer.from('the real pinned bytes');
  const binaryPath = writeBinary(rootDir, CLOUDFLARED_PINNED_VERSION, 'cloudflared', bytes);
  const pin = { ...pinFor('cloudflared', 'linux', 'x64', bytes), executableSha256: 'a'.repeat(64) };

  assert.throws(
    () => resolveCloudflaredBinary({ platform: 'linux', arch: 'x64', rootDir, pins: [pin] }),
    (error: unknown) => {
      assert.ok(error instanceof CloudflaredBinaryError);
      assert.equal(error.code, 'checksum-mismatch');
      assert.match(error.message, new RegExp(pin.executableSha256));
      assert.match(error.message, new RegExp(sha256(bytes)));
      return true;
    },
  );
  assert.ok(binaryPath.endsWith('cloudflared'));

  // Positive control: the same file with its real hash resolves.
  const resolved = resolveCloudflaredBinary({
    platform: 'linux',
    arch: 'x64',
    rootDir,
    pins: [{ ...pin, executableSha256: sha256(bytes) }],
  });
  assert.equal(resolved.sha256, sha256(bytes));
});

test('a missing pinned binary fails closed with binary-missing', (t) => {
  const rootDir = tempRoot(t);
  const bytes = Buffer.from('never written');
  const pins = [pinFor('cloudflared', 'linux', 'x64', bytes)];
  assert.throws(
    () => resolveCloudflaredBinary({ platform: 'linux', arch: 'x64', rootDir, pins }),
    (error: unknown) =>
      error instanceof CloudflaredBinaryError && error.code === 'binary-missing',
  );
});
