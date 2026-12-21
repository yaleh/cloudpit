#!/usr/bin/env node
/**
 * Tests for `scripts/release/preflight.mjs`.
 *
 * The fixture is a throwaway git repository, so every assertion runs the real git/npm readings
 * the production tool runs — there is no second implementation for the test path. The one
 * deliberate stub is the repository's own docs gate: `package.json`'s `docs:check` script and
 * `scripts/docs/sync-version.mjs` are tiny exit-code stubs, which is exactly what AC4 needs to
 * prove the preflight folds their exit codes into its verdict.
 *
 * Arms:
 *   positive       — every assertion passes; the exact push/dispatch commands are printed
 *   increment      — release.yml increment default != target
 *   migration      — migration path changed while notes say "no data migration"
 *   migration-word — migration path changed with notes that never mention a migration
 *   migration-ok   — migration path changed and the notes state it
 *   tag            — the target tag already exists
 *   branch         — current branch is not develop (and the --branch override admits it)
 *   head-identity  — HEAD != <remote>/develop
 *   distribution   — NEW_VERSION != target
 *   notes-missing  — release notes document is missing
 *   gates          — docs:check / sync-version nonzero each fail the run
 *   inventory      — package.json exposes the entry point and releasing.md documents it
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const PREFLIGHT = join(HERE, '..', 'preflight.mjs');

const TARGET = '3.3.3';
const PREVIOUS_TAG = 'v3.3.2';

/** @param {string} cwd @param {string[]} args @returns {string} */
function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** @param {string} cwd @param {string} rel @param {string} content */
function write(cwd, rel, content) {
  const file = join(cwd, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/**
 * Builds a release-shaped git repository. Every git reading preflight makes is real; only the
 * repo's own docs gate is a stub.
 *
 * @param {import('node:test').TestContext} t
 * @param {{
 *   branch?: string,
 *   incrementDefault?: string,
 *   newVersion?: string,
 *   notes?: string | null,
 *   migration?: boolean,
 *   targetTagExists?: boolean,
 *   remoteMismatch?: boolean,
 *   docsExit?: string,
 *   syncExit?: string,
 * }} [options]
 * @returns {{ dir: string, env: NodeJS.ProcessEnv }}
 */
function makeFixture(t, options = {}) {
  const {
    branch = 'develop',
    incrementDefault = TARGET,
    newVersion = TARGET,
    notes = `# Cloudpit v${TARGET}\n\nBug fixes and documentation updates.\n`,
    migration = false,
    targetTagExists = false,
    remoteMismatch = false,
    docsExit = '0',
    syncExit = '0',
  } = options;
  const dir = mkdtempSync(join(tmpdir(), 'release-preflight-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  git(dir, ['init', '-q', '-b', 'develop']);
  git(dir, ['config', 'user.email', 'preflight@example.invalid']);
  git(dir, ['config', 'user.name', 'Preflight Fixture']);

  write(dir, 'package.json', JSON.stringify({
    name: 'release-preflight-fixture',
    private: true,
    scripts: { 'docs:check': 'node scripts/fake-docs-check.mjs' },
  }, null, 2));
  write(dir, 'scripts/fake-docs-check.mjs', "process.exit(Number(process.env.DOCS_CHECK_EXIT ?? '0'));\n");
  write(dir, 'scripts/docs/sync-version.mjs', [
    "const check = process.argv.includes('--check');",
    "process.exit(check ? Number(process.env.SYNC_VERSION_EXIT ?? '0') : 0);",
    '',
  ].join('\n'));
  write(dir, 'scripts/cloudpit-distribution-check.mjs', `export const NEW_VERSION = '${newVersion}';\n`);
  write(dir, '.github/workflows/release.yml', [
    'name: Release',
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    '      increment:',
    '        description: Version bump',
    '        required: true',
    `        default: "${incrementDefault}"`,
    '        type: string',
    'jobs: {}',
    '',
  ].join('\n'));
  write(dir, 'server/modules/database/schema.ts', 'export const schemaVersion = 1;\n');
  if (notes !== null) write(dir, `docs/operations/cloudpit-v${TARGET}-release-notes.md`, notes);

  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fixture: baseline']);
  git(dir, ['tag', PREVIOUS_TAG]);
  const baseline = git(dir, ['rev-parse', 'HEAD']);

  if (migration) {
    write(dir, 'server/modules/database/2026-12-21.fixture.migration.ts', 'export const migrates = true;\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'fixture: migration']);
  }
  if (remoteMismatch) {
    write(dir, '.preflight-advance', 'HEAD moved after the remote ref was read.\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'fixture: advance past remote']);
  }

  const head = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['update-ref', 'refs/remotes/yaleh/develop', remoteMismatch ? baseline : head]);

  if (targetTagExists) {
    git(dir, ['tag', `v${TARGET}`, baseline]);
  }
  if (branch !== 'develop') {
    git(dir, ['switch', '-q', '-c', branch]);
  }

  return { dir, env: { ...process.env, DOCS_CHECK_EXIT: docsExit, SYNC_VERSION_EXIT: syncExit } };
}

/**
 * @param {{ dir: string, env: NodeJS.ProcessEnv }} fixture
 * @param {string[]} extraArgs
 * @returns {{ status: number | null, stdout: string, stderr: string }}
 */
function runPreflight(fixture, extraArgs = []) {
  const result = spawnSync(
    process.execPath,
    [PREFLIGHT, '--root', fixture.dir, '--target', TARGET, ...extraArgs],
    { encoding: 'utf8', env: fixture.env },
  );
  return {
    status: result.status,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

test('positive arm: every assertion passes and the exact commands are printed', (t) => {
  const fixture = makeFixture(t);
  const result = runPreflight(fixture);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /preflight: target=3\.3\.3 checks=\d+ failures=0/);
  assert.match(result.stdout, /\[preflight\] ok\s+branch: current=develop expected=develop/);
  assert.match(result.stdout, /\[preflight\] ok\s+head-identity: HEAD=\S+ develop=\S+ yaleh\/develop=\S+/);
  assert.match(result.stdout, /push: {5}git push yaleh HEAD:develop/);
  assert.match(
    result.stdout,
    /dispatch: gh workflow run release\.yml --repo yaleh\/cloudpit --ref develop -f increment=3\.3\.3/,
  );
});

test('increment negative control: workflow default != target fails', (t) => {
  const fixture = makeFixture(t, { incrementDefault: '3.3.2' });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL workflow-increment: increment\.default=3\.3\.2 target=3\.3\.3/);
  assert.doesNotMatch(result.stdout, /^push:/m);
});

test('migration negative control: "no data migration" with a migration change fails', (t) => {
  const fixture = makeFixture(t, {
    migration: true,
    notes: `# Cloudpit v${TARGET}\n\nNo data migration is required.\n`,
  });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL migration-statement: changed=1 files since v3\.3\.2/);
  assert.match(result.stdout, /notes contain "no data migration"/);
});

test('migration negative control: notes that never mention a migration fail', (t) => {
  const fixture = makeFixture(t, {
    migration: true,
    notes: `# Cloudpit v${TARGET}\n\nOnly UI polish.\n`,
  });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL migration-statement: .*notes do not mention migration\/schema/);
});

test('migration positive arm: a stated migration passes', (t) => {
  const fixture = makeFixture(t, {
    migration: true,
    notes: `# Cloudpit v${TARGET}\n\nThis release includes a database migration adding the ledger table.\n`,
  });
  const result = runPreflight(fixture);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /\[preflight\] ok\s+migration-statement: changed=1 files since v3\.3\.2[^;]*; notes state a migration/);
});

test('tag negative control: an existing target tag fails', (t) => {
  const fixture = makeFixture(t, { targetTagExists: true });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL tag-absent: tag v3\.3\.3 already exists/);
});

test('branch control: a non-develop checkout fails and names the branch', (t) => {
  const fixture = makeFixture(t, { branch: 'feature/release-wip' });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL branch: current branch feature\/release-wip != develop/);
});

test('branch override: --branch admits an explicit release branch', (t) => {
  const fixture = makeFixture(t, { branch: 'release/3.3.3' });
  const result = runPreflight(fixture, ['--branch', 'release/3.3.3']);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /\[preflight\] ok\s+branch: current=release\/3\.3\.3 expected=release\/3\.3\.3/);
});

test('head identity control: HEAD != yaleh/develop fails', (t) => {
  const fixture = makeFixture(t, { remoteMismatch: true });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL head-identity: HEAD=\S+ develop=\S+ yaleh\/develop=\S+ — the three refs are not the same commit/);
});

test('distribution control: NEW_VERSION != target fails', (t) => {
  const fixture = makeFixture(t, { newVersion: '3.3.2' });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL distribution-version: NEW_VERSION=3\.3\.2 target=3\.3\.3/);
});

test('release notes control: a missing notes document fails', (t) => {
  const fixture = makeFixture(t, { notes: null });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL release-notes: docs\/operations\/cloudpit-v3\.3\.3-release-notes\.md is missing/);
});

test('gate control: a red npm run docs:check fails the run', (t) => {
  const fixture = makeFixture(t, { docsExit: '1' });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL docs-check: npm run docs:check: exit=1/);
  // The second gate still ran and reported independently.
  assert.match(result.stdout, /\[preflight\] ok\s+sync-version: node scripts\/docs\/sync-version\.mjs --check: exit=0/);
});

test('gate control: a red sync-version --check fails the run', (t) => {
  const fixture = makeFixture(t, { syncExit: '1' });
  const result = runPreflight(fixture);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /\[preflight\] FAIL sync-version: node scripts\/docs\/sync-version\.mjs --check: exit=1/);
});

test('inventory: package.json exposes the entry point and releasing.md documents it', () => {
  /** @type {{ scripts?: Record<string, string> }} */
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts?.['release:preflight'], 'node scripts/release/preflight.mjs');

  const doc = readFileSync(join(ROOT, 'docs/operations/releasing.md'), 'utf8');
  assert.match(doc, /npm run release:preflight/);
  assert.match(doc, /git push yaleh HEAD:develop/);
  assert.match(doc, /gh workflow run release\.yml/);
  assert.match(doc, /NEW_VERSION/);
  assert.match(doc, /increment\.default/);
  assert.match(doc, /no data migration/);
});
