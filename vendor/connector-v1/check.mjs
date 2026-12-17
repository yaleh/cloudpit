#!/usr/bin/env node
/**
 * Vendored Connector API v1 contract checker.
 *
 * - every expected file exists and matches VENDOR.json (sha256 + bytes);
 * - the manifest contains exactly the 12 expected paths;
 * - every regular file under this directory (except VENDOR.json / check.mjs)
 *   is listed in the manifest — an unlisted second copy is a failure;
 * - --self-test copies the directory, tampers one byte (and adds an extra
 *   file), and asserts the child checker exits 1 with `MISMATCH:` on stderr.
 *
 * The expected list is intentionally hard-coded: a manifest edited to drop a
 * file must not be able to silently pass.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const vendorDir = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(vendorDir, 'VENDOR.json');
const EXCLUDED = new Set(['VENDOR.json', 'check.mjs']);

const EXPECTED_FILES = [
  'README.md',
  'contract-lint.mjs',
  'fixtures/device-authorize.request.json',
  'fixtures/device-authorize.response.json',
  'fixtures/device-token.pending.json',
  'fixtures/device-token.success.json',
  'fixtures/errors.json',
  'fixtures/heartbeat.request.json',
  'fixtures/heartbeat.response.json',
  'mock-server.mjs',
  'openapi.yaml',
  'smoke.mjs',
];

function normalizeRelative(value) {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function walk(directory, relative = '') {
  const entries = await readdir(path.join(directory, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await walk(directory, next));
    } else if (entry.isFile() && !(relative === '' && EXCLUDED.has(entry.name))) {
      files.push(normalizeRelative(next));
    }
  }
  return files;
}

async function loadManifest(directory) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path.join(directory, 'VENDOR.json'), 'utf8'));
  } catch (error) {
    throw new Error(`VENDOR.json is missing or invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (parsed?.tag !== 'connector-api-v1.0.0' || parsed?.sourceCommit !== 'b4d53c9' || parsed?.contractVersion !== 1) {
    throw new Error('VENDOR.json tag/sourceCommit/contractVersion does not match the frozen v1.0.0 contract.');
  }
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error('VENDOR.json files is not a non-empty array.');
  }
  return parsed;
}

async function check(directory) {
  const problems = [];
  let manifest;
  try {
    manifest = await loadManifest(directory);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
    return problems;
  }

  const manifestPaths = new Set();
  for (const entry of manifest.files) {
    if (typeof entry?.path !== 'string') {
      problems.push('MISMATCH: manifest entry has no path');
      continue;
    }
    const relative = normalizeRelative(entry.path);
    manifestPaths.add(relative);
    const target = path.resolve(directory, relative);
    const inside = path.relative(directory, target);
    if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) {
      problems.push(`MISMATCH: ${relative} (escapes vendor directory)`);
      continue;
    }
    let bytes;
    try {
      const info = await stat(target);
      if (!info.isFile()) {
        problems.push(`MISMATCH: ${relative} (not a regular file)`);
        continue;
      }
      bytes = await readFile(target);
    } catch {
      problems.push(`MISMATCH: ${relative} (missing)`);
      continue;
    }
    if (typeof entry.bytes !== 'number' || bytes.length !== entry.bytes) {
      problems.push(`MISMATCH: ${relative} (bytes ${bytes.length} != ${String(entry.bytes)})`);
    }
    const digest = sha256(bytes);
    if (entry.sha256 !== digest) problems.push(`MISMATCH: ${relative} (sha256)`);
  }

  for (const expected of EXPECTED_FILES) {
    if (!manifestPaths.has(expected)) problems.push(`MISMATCH: ${expected} (not in VENDOR.json)`);
  }
  for (const listed of manifestPaths) {
    if (!EXPECTED_FILES.includes(listed)) problems.push(`MISMATCH: ${listed} (unexpected manifest entry)`);
  }

  const actualFiles = await walk(directory);
  for (const actual of actualFiles) {
    if (!manifestPaths.has(actual)) problems.push(`MISMATCH: ${actual} (not in VENDOR.json)`);
  }
  return problems;
}

async function selfTest() {
  const temporary = await mkdtemp(path.join(tmpdir(), 'connector-vendor-selftest-'));
  try {
    await cp(vendorDir, temporary, { recursive: true });
    const manifest = await loadManifest(temporary);
    const target = path.join(temporary, normalizeRelative(manifest.files[0].path));
    const original = await readFile(target);
    await writeFile(target, Buffer.concat([original, Buffer.from([0])]));
    const tampered = spawnSync(process.execPath, [path.join(temporary, 'check.mjs')], { encoding: 'utf8' });
    if (tampered.status !== 1 || !tampered.stderr.includes('MISMATCH:')) {
      throw new Error(`self-test: tampered copy exited ${tampered.status}, expected 1 with MISMATCH`);
    }
    await writeFile(target, original);

    await writeFile(path.join(temporary, 'unlisted-copy.mjs'), '// second hand-written copy\n');
    const extra = spawnSync(process.execPath, [path.join(temporary, 'check.mjs')], { encoding: 'utf8' });
    if (extra.status !== 1 || !extra.stderr.includes('MISMATCH:')) {
      throw new Error(`self-test: extra file exited ${extra.status}, expected 1 with MISMATCH`);
    }
    console.log('[vendor-check] self-test OK (tampered byte and extra file both rejected).');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const problems = await check(vendorDir);
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  console.error(`[vendor-check] FAIL: ${problems.length} problem(s).`);
  process.exit(1);
}

if (process.argv.includes('--self-test')) {
  await selfTest();
} else {
  console.log(`[vendor-check] OK: ${EXPECTED_FILES.length} files match VENDOR.json; no unlisted files.`);
}
