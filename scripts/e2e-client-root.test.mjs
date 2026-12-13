#!/usr/bin/env node
/**
 * The controls for `scripts/e2e-client-root.mjs` — the content-addressed client tree the e2e client
 * `webServer` serves.
 *
 * WHY THESE CASES EXIST. The defect behind the module is a criterion that runs in the main checkout
 * while fan-in lands commits into it: Vite, started with `cwd` at that checkout, reloads the page
 * mid-case and the case fails for a reason none of its assertions can name (AC-345). The module's
 * whole claim is "the tree Vite serves is a snapshot, so an in-place write to the checkout cannot
 * reach it", and a test that only checked "a directory was created" would pass for the hardlink
 * implementation this module deliberately does NOT use. So the central reading here is an inode
 * comparison: source and snapshot are different files, and a write to one leaves the other's bytes
 * untouched.
 *
 * The other central reading is the one the 2026-12-08 defect was made of: the snapshot path must
 * depend on the source TREE and nothing else, because Vite's `configHash` (which decides whether a
 * seeded pre-bundle is accepted) folds in `config.root`. A `mkdtemp` name changed the hash every
 * run and made every seeded dependency cache unusable; the "same source resolves to the same root /
 * changed source resolves to a different root" cases pin the property that fixes it.
 *
 * Retention is deliberate, not an omission: concurrent sibling runs of the same source share one
 * snapshot, so a run may not remove it on exit. The cases therefore read two things back from the
 * filesystem — a snapshot survives the process that built it, and the cache is bounded by the
 * retention rule rather than growing with every run.
 *
 * EVERY CASE WORKS ON A FIXTURE, never on the checkout: the tree is a table of files this file
 * writes and removes, so the cases do not depend on the repository's own contents and never touch
 * them.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CLIENT_ROOT_CONTROL_VALUE,
  CLIENT_ROOT_ENV,
  CLIENT_SOURCE_DIRECTORIES,
  SNAPSHOT_RETENTION_COUNT,
  clientRootCacheDir,
  clientTreeKey,
  createClientSnapshot,
  pruneSnapshots,
  removeClientSnapshot,
  resolveClientRoot,
  snapshotPrefix,
} from './e2e-client-root.mjs';

const MODULE_URL = new URL('./e2e-client-root.mjs', import.meta.url).href;

/** A checkout-shaped fixture: client files, plus the root entries that must NOT be copied. @returns {string} */
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac345-client-root-src-'));
  /** @param {string} relative @param {string} contents */
  const write = (relative, contents) => {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  };
  write('src/shared/api/index.ts', 'export const api = "source";\n');
  write('src/main.tsx', 'import "./index.css";\n');
  write('shared/networkHosts.js', 'export const getConnectableHost = (host) => host;\n');
  write('public/logo.txt', 'logo\n');
  write('index.html', '<div id="root"></div>\n');
  write('package.json', '{"name":"fixture","version":"1.2.3"}\n');
  write('package-lock.json', '{"lockfileVersion":3}\n');
  write('vite.config.js', 'export default {};\n');
  write('postcss.config.js', 'export default {};\n');
  write('tailwind.config.js', 'export default {};\n');
  write('tsconfig.json', '{}\n');
  write('.env', 'VITE_FIXTURE=1\n');
  // Present at a real checkout root, and deliberately outside the client tree.
  write('server/index.ts', 'export const server = true;\n');
  write('server.log', 'a run log that must not be copied\n');
  write('dist/bundle.js', 'built output\n');
  write('.git/HEAD', 'ref: refs/heads/develop\n');
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', '.bin', 'vite'), '#!/bin/sh\n');
  return root;
}

/** Removes a fixture, its snapshot cache, and any legacy per-run snapshot left beside it. @param {string} root */
function cleanFixture(root) {
  for (const entry of fs.readdirSync(path.dirname(root))) {
    if (entry.startsWith(snapshotPrefix(root))) {
      fs.rmSync(path.join(path.dirname(root), entry), { recursive: true, force: true });
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
}

/** Every committed snapshot currently cached for `sourceRoot`. @param {string} sourceRoot @returns {string[]} */
function snapshotsFor(sourceRoot) {
  const cacheDir = clientRootCacheDir(sourceRoot);
  let entries;
  try {
    entries = fs.readdirSync(cacheDir);
  } catch {
    return [];
  }
  return entries.filter((entry) => /^[0-9a-f]{16}$/.test(entry));
}

test('a snapshot is a real copy: an in-place write to the checkout never reaches it', () => {
  const source = makeFixture();
  const snapshot = createClientSnapshot({ sourceRoot: source });
  try {
    const sourceFile = path.join(source, 'src', 'shared', 'api', 'index.ts');
    const snapshotFile = path.join(snapshot.root, 'src', 'shared', 'api', 'index.ts');

    // The reading the hardlink implementation would fail: a hardlink shares the inode (nlink 2) and
    // any write shows up on both sides. A real copy is a different file with one link.
    assert.equal(fs.statSync(sourceFile).nlink, 1, 'source file is not shared with another path');
    assert.notEqual(fs.statSync(sourceFile).ino, fs.statSync(snapshotFile).ino, 'snapshot file must be a different inode');

    fs.appendFileSync(sourceFile, '// in-place write after the run started\n');
    fs.writeFileSync(path.join(source, 'src', 'late-added.ts'), 'export const late = true;\n');

    assert.equal(fs.readFileSync(snapshotFile, 'utf8'), 'export const api = "source";\n', 'in-place write reached the snapshot');
    assert.equal(fs.existsSync(path.join(snapshot.root, 'src', 'late-added.ts')), false, 'a later source file appeared in the snapshot');
  } finally {
    cleanFixture(source);
  }
});

test('a snapshot carries the client tree and only the client tree', () => {
  const source = makeFixture();
  const snapshot = createClientSnapshot({ sourceRoot: source });
  try {
    for (const directory of CLIENT_SOURCE_DIRECTORIES) {
      assert.equal(fs.statSync(path.join(snapshot.root, directory)).isDirectory(), true, `${directory}/ is missing`);
    }
    for (const file of ['index.html', 'package.json', 'package-lock.json', 'vite.config.js', 'postcss.config.js', 'tailwind.config.js', 'tsconfig.json', '.env']) {
      assert.equal(fs.existsSync(path.join(snapshot.root, file)), true, `root file ${file} is missing`);
    }
    // `node_modules` is the install, shared as a link rather than copied.
    assert.equal(fs.lstatSync(path.join(snapshot.root, 'node_modules')).isSymbolicLink(), true, 'node_modules must be a symlink');
    assert.equal(fs.realpathSync(path.join(snapshot.root, 'node_modules')), fs.realpathSync(path.join(source, 'node_modules')));

    for (const excluded of ['server', 'dist', '.git', 'server.log']) {
      assert.equal(fs.existsSync(path.join(snapshot.root, excluded)), false, `${excluded} must not be copied`);
    }
    assert.notEqual(fs.realpathSync(snapshot.root), fs.realpathSync(source), 'snapshot must be its own directory');
  } finally {
    cleanFixture(source);
  }
});

test('the root is addressed by the source tree: same bytes, same pre-bundle path', () => {
  const source = makeFixture();
  try {
    const first = createClientSnapshot({ sourceRoot: source });
    const second = createClientSnapshot({ sourceRoot: source });
    // This is the property Vite's `configHash` needs: a stable `config.root` means the donor
    // metadata `seedViteCache` copied is one Vite accepts instead of "vite config has changed".
    assert.equal(first.root, second.root, 'the same source tree must resolve to the same client root');
    assert.equal(first.key, second.key);
    assert.equal(second.reused, true, 'the second resolution must reuse the cached snapshot');
    assert.equal(fs.readFileSync(path.join(second.root, '.quay-e2e-clientroot-key'), 'utf8').trim(), `v1:${first.key}`);

    // A source change is a different tree and therefore a different root — the seeded cache for the
    // old tree must not be served for new bytes.
    fs.writeFileSync(path.join(source, 'src', 'main.tsx'), 'import "./index.css";\n// changed\n');
    const third = createClientSnapshot({ sourceRoot: source });
    assert.notEqual(third.root, first.root, 'a changed source tree must resolve to a different client root');
    assert.equal(fs.existsSync(first.root), true, 'the previous root stays cached for runs still serving it');
  } finally {
    cleanFixture(source);
  }
});

test('resolving a cached root copies nothing and leaves no staging directory', () => {
  const source = makeFixture();
  try {
    const first = createClientSnapshot({ sourceRoot: source });
    const before = fs.statSync(first.root);
    const second = createClientSnapshot({ sourceRoot: source });
    const after = fs.statSync(second.root);
    assert.equal(after.ino, before.ino, 'a reuse must address the same directory, not rebuild it');
    assert.equal(after.mtimeMs, before.mtimeMs, 'a reuse must not rewrite the snapshot');
    assert.deepEqual(
      fs.readdirSync(clientRootCacheDir(source)).filter((entry) => entry.startsWith('.staging-')),
      [],
      'a completed resolve must not leave a staging directory behind',
    );
  } finally {
    cleanFixture(source);
  }
});

test('cleanup removes a snapshot and refuses any directory not named as one', () => {
  const source = makeFixture();
  const snapshot = createClientSnapshot({ sourceRoot: source });
  try {
    assert.equal(removeClientSnapshot(snapshot.root), true);
    assert.equal(fs.existsSync(snapshot.root), false);
    assert.equal(removeClientSnapshot(snapshot.root), false, 'a second removal is a no-op, not a throw');

    // The guard: the control arm resolves the client root to the checkout, and this function must
    // never be able to delete it.
    assert.equal(removeClientSnapshot(source), false);
    assert.equal(fs.existsSync(source), true, 'the source checkout was deleted by cleanup');
  } finally {
    cleanFixture(source);
  }
});

test('the cache is bounded by age and count, not by the run rate', () => {
  const source = makeFixture();
  try {
    const roots = [];
    for (let index = 0; index < SNAPSHOT_RETENTION_COUNT + 2; index += 1) {
      fs.writeFileSync(path.join(source, 'src', 'main.tsx'), `export const generation = ${index};\n`);
      roots.push(createClientSnapshot({ sourceRoot: source }));
    }
    const kept = snapshotsFor(source);
    assert.equal(kept.length, SNAPSHOT_RETENTION_COUNT, 'the cache must retain the newest snapshots and no more');
    const latest = roots[roots.length - 1];
    const oldest = roots[0];
    assert.ok(latest && oldest, 'the fixture created more than one snapshot');
    assert.equal(fs.existsSync(latest.root), true, 'the snapshot this run just resolved must survive the prune');
    assert.equal(fs.existsSync(oldest.root), false, 'the oldest snapshot must be pruned once over the bound');

    // A staging directory a crashed run left behind is swept once it is old enough.
    const cacheDir = clientRootCacheDir(source);
    const stale = path.join(cacheDir, '.staging-stale');
    fs.mkdirSync(stale);
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    pruneSnapshots(cacheDir, latest.root);
    assert.equal(fs.existsSync(stale), false, 'a stale staging directory must be swept');
  } finally {
    cleanFixture(source);
  }
});

test('resolveClientRoot publishes, reuses in a worker, and announces once', () => {
  const source = makeFixture();
  /** @type {Record<string, string | undefined>} */
  const env = {};
  /** @type {string[]} */
  const logged = [];

  const root = resolveClientRoot({
    configDir: source,
    env,
    log: (line) => logged.push(line),
  });
  try {
    assert.equal(env[CLIENT_ROOT_ENV], root);
    assert.notEqual(root, source);
    assert.equal(fs.existsSync(path.join(root, 'src', 'shared', 'api', 'index.ts')), true);
    assert.equal(logged.length, 1);
    assert.match(logged[0], new RegExp(`^\\[e2e\\] client-root=${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} config-root=`));

    // A worker re-evaluates the config with the path already published: same root, no second copy,
    // no second announcement.
    const workerRoot = resolveClientRoot({ configDir: source, env, log: (line) => logged.push(line) });
    assert.equal(workerRoot, root);
    assert.equal(logged.length, 1, 'a worker must not announce a second client root');
    assert.equal(snapshotsFor(source).length, 1, 'a worker must not create a second snapshot');
  } finally {
    cleanFixture(source);
  }
});

test('the control arm degrades to the checkout itself and creates no snapshot', () => {
  const source = makeFixture();
  /** @type {Record<string, string | undefined>} */
  const env = { [CLIENT_ROOT_ENV]: CLIENT_ROOT_CONTROL_VALUE };
  /** @type {string[]} */
  const logged = [];
  try {
    const root = resolveClientRoot({ configDir: source, env, log: (line) => logged.push(line) });
    assert.equal(root, source);
    assert.equal(env[CLIENT_ROOT_ENV], CLIENT_ROOT_CONTROL_VALUE, 'the control value must stay readable to nested evaluations');
    assert.deepEqual(snapshotsFor(source), [], 'the control arm must not create a snapshot');
    assert.match(logged[0], /degraded=control$/);
  } finally {
    cleanFixture(source);
  }
});

for (const outcome of ['green', 'red', 'throw']) {
  test(`the snapshot outlives the ${outcome} path and is reused by the next run (real child process)`, () => {
    const source = makeFixture();
    const script = `
      const run = async () => {
        const mod = await import(process.env.AC345_MODULE_URL);
        const root = mod.resolveClientRoot({ configDir: process.env.AC345_CONFIG_DIR });
        process.stdout.write('ROOT=' + root + '\\n');
        if (process.env.AC345_OUTCOME === 'red') process.exit(1);
        if (process.env.AC345_OUTCOME === 'throw') throw new Error('ac345 simulated case failure');
      };
      run();
    `;
    /** @type {Record<string, string | undefined>} */
    const env = { ...process.env, AC345_MODULE_URL: MODULE_URL, AC345_CONFIG_DIR: source };
    delete env[CLIENT_ROOT_ENV];
    try {
      /** @param {string} childOutcome @returns {string} */
      const runChild = (childOutcome) => {
        const result = spawnSync(process.execPath, ['-e', script], {
          env: { ...env, AC345_OUTCOME: childOutcome },
          encoding: 'utf8',
        });
        const expectedCode = childOutcome === 'green' ? 0 : 1;
        assert.equal(result.status, expectedCode, `${childOutcome} child exited ${result.status}: ${result.stderr}`);
        const announced = result.stdout.match(/^\[e2e\] client-root=(.+?) config-root=/m);
        assert.ok(announced, `the ${childOutcome} child did not announce its client root: ${result.stdout}`);
        assert.equal(path.basename(announced[1]).includes('-clientroot-'), false, 'a committed snapshot is named by its key');
        assert.equal(fs.existsSync(announced[1]), true, `the ${childOutcome} child removed the shared snapshot`);
        return announced[1];
      };

      const first = runChild(outcome);
      // The next run of the same source must be warm: same path, nothing staged, no second copy.
      const second = runChild('green');
      assert.equal(second, first, 'the next run must reuse the cached client root');
      assert.equal(snapshotsFor(source).length, 1);
      assert.deepEqual(
        fs.readdirSync(clientRootCacheDir(source)).filter((entry) => entry.startsWith('.staging-')),
        [],
      );
    } finally {
      cleanFixture(source);
    }
  });
}

test('two concurrent runs of one source tree commit a single snapshot (real child processes)', async () => {
  const source = makeFixture();
  const script = `
    const run = async () => {
      const mod = await import(process.env.AC345_MODULE_URL);
      const root = mod.resolveClientRoot({ configDir: process.env.AC345_CONFIG_DIR });
      process.stdout.write('ROOT=' + root + '\\n');
    };
    run();
  `;
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env, AC345_MODULE_URL: MODULE_URL, AC345_CONFIG_DIR: source };
  delete env[CLIENT_ROOT_ENV];
  /** @param {string} childScript @returns {Promise<{status: number|null, stdout: string, stderr: string}>} */
  const spawnChild = (childScript) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', childScript], { env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const results = await Promise.all([spawnChild(script), spawnChild(script), spawnChild(script)]);
    const roots = results.map((result) => {
      assert.equal(result.status, 0, `child exited ${result.status}: ${result.stderr}`);
      const announced = result.stdout.match(/^\[e2e\] client-root=(.+?) config-root=/m);
      assert.ok(announced, `a child did not announce its client root: ${result.stdout}`);
      return announced[1];
    });
    assert.deepEqual(new Set(roots).size, 1, `concurrent runs announced different roots: ${roots.join(', ')}`);
    assert.equal(snapshotsFor(source).length, 1, 'concurrent runs must commit exactly one snapshot');
    assert.deepEqual(
      fs.readdirSync(clientRootCacheDir(source)).filter((entry) => entry.startsWith('.staging-')),
      [],
      'a lost rename race must remove its staging directory',
    );
  } finally {
    cleanFixture(source);
  }
});

test('the tree key ignores paths and mtimes and covers the config file', () => {
  const first = makeFixture();
  const second = makeFixture();
  try {
    // Two checkouts with identical bytes key identically: only content travels into the key.
    assert.equal(clientTreeKey(first), clientTreeKey(second));

    fs.writeFileSync(path.join(second, 'vite.config.js'), 'export default { base: "/elsewhere" };\n');
    assert.notEqual(clientTreeKey(first), clientTreeKey(second), 'a vite.config change must change the key');

    const before = clientTreeKey(first);
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(first, 'src', 'main.tsx'), future, future);
    assert.equal(clientTreeKey(first), before, 'mtimes must not travel into the key');
  } finally {
    cleanFixture(first);
    cleanFixture(second);
  }
});
