#!/usr/bin/env node
/**
 * The native-binding repair tool and the preflight arm that names it, driven through their real
 * entry points.
 *
 * WHY EACH CASE IS A READING, NOT A CO-SIGNED MOCK. The incident this covers was an install
 * (`npm ci --ignore-scripts`) that left `better-sqlite3` without `build/Release/better_sqlite3.node`;
 * every DB-backed test then red on the import chain while the AC blamed code. So the cases here
 * stand up a *constructed root* — every top-level `node_modules` entry symlinked to the shared
 * checkout except `better-sqlite3`, which is copied WITHOUT `build/` — and run the shipping shell
 * check and the shipping repair script against it:
 *
 *   · preflight must exit 1 and literally name `ENV-MISSING native=better-sqlite3`,
 *     `FIX native=better-sqlite3 command=` and `ENV-FAIL kind=environment-missing-native-binding`;
 *   · the same preflight on the same root WITH the real binding must exit 0 and print the original
 *     `PASS` line byte-for-byte (the fix did not rewrite the green contract);
 *   · `--check` on the missing root must exit 1 and print the running ABI and the expected path;
 *   · a synthetic cache tarball named for THIS ABI must be selected, extracted, load under a real
 *     `new Database(':memory:')`, and be a no-op on a second run;
 *   · a cache tarball named for another ABI must be REFUSED with a non-zero exit and must leave no
 *     binary behind.
 *
 * The synthetic cache is built from the REAL prebuilt `.node` bytes that are already installed, so
 * "extracted then loads" is a real load rather than a happy-path fiction. Nothing here writes to
 * the shared main-checkout `node_modules`: every fixture lives under a private `mkdtemp` directory,
 * and the shared binding's bytes are compared before and after.
 *
 * Run with: node --test scripts/repair-native-binding.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BINDING_RELATIVE,
  PACKAGE_NAME,
  checkBinding,
  expectedBindingPath,
  extractBinding,
  listPrebuilds,
  parsePrebuildName,
  repairBinding,
  runtimeTriple,
} from './repair-native-binding.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const SHARED_NODE_MODULES = path.join(REPO_ROOT, 'node_modules');
const SHARED_SQLITE_DIR = path.join(SHARED_NODE_MODULES, PACKAGE_NAME);
const SHARED_BINDING = path.join(SHARED_SQLITE_DIR, BINDING_RELATIVE);
const PREFLIGHT = path.join(SCRIPT_DIR, 'optional-deps-preflight.sh');
const REPAIR = path.join(SCRIPT_DIR, 'repair-native-binding.mjs');

/** Every fixture directory created by this file, removed once. @type {string[]} */
const temporaryDirs = [];
after(() => {
  for (const dir of temporaryDirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * @param {string} prefix
 * @returns {string} a tracked throwaway directory
 */
function tempDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirs.push(dir);
  return dir;
}

/**
 * A root shaped like the incident: package.json, and a node_modules where every entry is the shared
 * one through a symlink EXCEPT better-sqlite3, which is a real copy so its missing `build/` cannot
 * be reached through the real package's `lib/` symlink. (`bindings` resolves its module root from
 * the package.json nearest the loaded `lib/database.js`, so symlinking `lib/` would happily find
 * the REAL binding and make the fixture lie.)
 *
 * @param {{ withBinding: boolean }} options
 * @returns {string}
 */
function makeRoot(options) {
  const root = tempDir('native-binding-root-');
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  for (const entry of readdirSync(SHARED_NODE_MODULES)) {
    if (entry === PACKAGE_NAME) continue;
    symlinkSync(path.join(SHARED_NODE_MODULES, entry), path.join(root, 'node_modules', entry));
  }
  const buildDir = path.join(SHARED_SQLITE_DIR, 'build');
  cpSync(SHARED_SQLITE_DIR, path.join(root, 'node_modules', PACKAGE_NAME), {
    recursive: true,
    filter: (src) => src !== buildDir && !src.startsWith(`${buildDir}${path.sep}`),
  });
  copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(root, 'package.json'));
  if (options.withBinding) {
    mkdirSync(path.dirname(expectedBindingPath(root)), { recursive: true });
    copyFileSync(SHARED_BINDING, expectedBindingPath(root));
  }
  return root;
}

/**
 * Build a prebuild-install cache entry whose NAME claims `abi` but whose bytes are the real
 * prebuilt binary — so the selection/refusal is decided by the name, as in production.
 *
 * @param {{ abi?: string, version?: string }} [options]
 * @returns {{ cacheDir: string, tarball: string }}
 */
function makeCache(options = {}) {
  const triple = runtimeTriple();
  const version = options.version ?? readInstalledVersion();
  const abi = options.abi ?? triple.abi;
  const cacheDir = tempDir('native-binding-cache-');
  const staging = tempDir('native-binding-staging-');
  mkdirSync(path.join(staging, 'build', 'Release'), { recursive: true });
  copyFileSync(SHARED_BINDING, path.join(staging, 'build', 'Release', 'better_sqlite3.node'));
  const tarball = path.join(
    cacheDir,
    `d463a5-${PACKAGE_NAME}-v${version}-node-v${abi}-${triple.platform}-${triple.arch}.tar.gz`,
  );
  const result = spawnSync('tar', [
    '-czf',
    tarball,
    '-C',
    staging,
    'build/Release/better_sqlite3.node',
  ]);
  assert.equal(result.status, 0, `tar failed: ${String(result.stderr)}`);
  return { cacheDir, tarball };
}

/** @returns {string} */
function readInstalledVersion() {
  const pkg = JSON.parse(readFileSync(path.join(SHARED_SQLITE_DIR, 'package.json'), 'utf8'));
  assert.equal(typeof pkg.version, 'string');
  return pkg.version;
}

/** @param {string} root @returns {{ status: number | null, stdout: string, stderr: string }} */
function runPreflight(root) {
  return spawnSync('bash', [PREFLIGHT, '--root', root], { encoding: 'utf8' });
}

test('expected path and runtime triple are derived from the running process', () => {
  const triple = runtimeTriple();
  assert.equal(triple.abi, String(process.versions.modules));
  assert.equal(triple.platform, process.platform);
  assert.equal(triple.arch, process.arch);
  assert.equal(
    expectedBindingPath('/tmp/example'),
    path.join('/tmp/example', 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'),
  );
});

test('prebuild-install cache names are parsed into name/version/runtime/abi/platform/arch', () => {
  assert.deepEqual(parsePrebuildName('d463a5-better-sqlite3-v12.11.1-node-v137-linux-x64.tar.gz'), {
    name: 'better-sqlite3',
    version: '12.11.1',
    runtime: 'node',
    abi: '137',
    platform: 'linux',
    arch: 'x64',
  });
  assert.deepEqual(parsePrebuildName('better-sqlite3-v12.11.1-node-v999-linux-x64.tar.gz'), {
    name: 'better-sqlite3',
    version: '12.11.1',
    runtime: 'node',
    abi: '999',
    platform: 'linux',
    arch: 'x64',
  });
  assert.equal(parsePrebuildName('not-a-prebuild.tar.gz'), null);
});

test('preflight names a missing native binding, with ABI, expected path and a fix command', () => {
  const root = makeRoot({ withBinding: false });
  const result = runPreflight(root);
  assert.equal(result.status, 1, `stderr:\n${result.stderr}\nstdout:\n${result.stdout}`);
  assert.match(result.stderr, /ENV-MISSING native=better-sqlite3 /);
  assert.match(result.stderr, new RegExp(`abi=${String(process.versions.modules)}`));
  assert.ok(result.stderr.includes(expectedBindingPath(root)), 'expected-at path is named');
  assert.match(result.stderr, /FIX native=better-sqlite3 command="node scripts\/repair-native-binding\.mjs"/);
  assert.match(result.stderr, /ENV-FAIL kind=environment-missing-native-binding/);
  assert.doesNotMatch(result.stdout, /PASS/);
});

test('preflight keeps the original PASS line verbatim when the binding loads', () => {
  const root = makeRoot({ withBinding: true });
  const result = runPreflight(root);
  assert.equal(result.status, 0, `stderr:\n${result.stderr}`);
  // The declared count is derived, not copied: a dependency bump must not red this reading.
  const declared = Object.keys(
    JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).optionalDependencies ?? {},
  ).length;
  assert.equal(
    result.stdout.trim(),
    `optional-deps-preflight: PASS declared=${String(declared)} present=${String(declared)} root=${root} node_modules=${path.join(root, 'node_modules')}`,
  );
});

test('--check reports the expected path and running ABI, and writes nothing', () => {
  const root = makeRoot({ withBinding: false });
  const result = spawnSync(process.execPath, [REPAIR, '--check', '--root', root], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NATIVE-BINDING check=missing/);
  assert.ok(result.stderr.includes(`abi=${String(process.versions.modules)}`));
  assert.ok(result.stderr.includes(`expected-at=${expectedBindingPath(root)}`));
  assert.equal(existsSync(expectedBindingPath(root)), false);
});

test('repair extracts the matching prebuild, is idempotent, and never touches the shared checkout', () => {
  const sharedBefore = readFileSync(SHARED_BINDING);
  const root = makeRoot({ withBinding: false });
  const { cacheDir, tarball } = makeCache();

  assert.deepEqual(
    listPrebuilds(cacheDir).map((entry) => entry.file),
    [tarball],
    'the synthetic cache is what the repair is allowed to see',
  );

  const first = spawnSync(process.execPath, [REPAIR, '--root', root, '--cache-dir', cacheDir], {
    encoding: 'utf8',
  });
  assert.equal(first.status, 0, `stderr:\n${first.stderr}\nstdout:\n${first.stdout}`);
  assert.match(first.stdout, /status=repaired source=cache/);
  assert.deepEqual(readFileSync(expectedBindingPath(root)), sharedBefore);

  const check = spawnSync(process.execPath, [REPAIR, '--check', '--root', root], {
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, `stderr:\n${check.stderr}\nstdout:\n${check.stdout}`);
  assert.match(check.stdout, /NATIVE-BINDING check=ok/);

  const second = spawnSync(process.execPath, [REPAIR, '--root', root, '--cache-dir', cacheDir], {
    encoding: 'utf8',
  });
  assert.equal(second.status, 0);
  assert.match(second.stdout, /status=already-ok/);
  assert.deepEqual(readFileSync(expectedBindingPath(root)), sharedBefore);

  // Re-extracting the same tarball over the same destination is byte-identical (idempotent).
  extractBinding(tarball, expectedBindingPath(root));
  assert.deepEqual(readFileSync(expectedBindingPath(root)), sharedBefore);

  assert.deepEqual(readFileSync(SHARED_BINDING), sharedBefore, 'shared binding unchanged');
});

test('repair refuses a prebuild built for another ABI and leaves no binary behind', () => {
  const root = makeRoot({ withBinding: false });
  const { cacheDir } = makeCache({ abi: '999' });

  const result = spawnSync(process.execPath, [REPAIR, '--root', root, '--cache-dir', cacheDir], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /REFUSED reason=no-matching-prebuild/);
  assert.ok(result.stderr.includes(`abi=${String(process.versions.modules)}`));
  assert.match(result.stderr, /abi=999/);
  assert.equal(existsSync(expectedBindingPath(root)), false);
});

test('the exported checkBinding reading agrees with the CLI on the real root', () => {
  const reading = checkBinding(REPO_ROOT);
  assert.equal(reading.ok, true, `real binding does not load: ${reading.detail}`);
  assert.equal(reading.binding, expectedBindingPath(REPO_ROOT));
  assert.equal(reading.abi, String(process.versions.modules));

  // A no-op repair on the real tree is a no-op: nothing is written and the byte reading is stable.
  const before = readFileSync(SHARED_BINDING);
  const outcome = repairBinding({ root: REPO_ROOT });
  assert.equal(outcome.status, 'already-ok');
  assert.deepEqual(readFileSync(SHARED_BINDING), before);
});
