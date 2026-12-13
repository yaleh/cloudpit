/**
 * Criterion for `scripts/contraction-candidates/dead-exports.mjs`.
 *
 * WHAT THIS FILE IS THE READING OF. A dead-export scan is only useful if the candidate it raises
 * is (a) genuinely unread AND (b) suppressed when a reader exists. A test that only asserts the
 * first half would pass on a scanner that flags every export, so the negative controls — an export
 * with an importer, and a module reached only through `await import()` — are load-bearing.
 *
 * The fixture is materialised in a temp directory at run time, for the same reason as
 * `scan.test.mjs`: a committed fixture would put a second, misleading "dead export" inside this
 * repo's own candidate scan.
 *
 * The four arms the task asks for:
 *   1. `has-reader.ts`   — imported by `consumer.ts`        -> GREEN (not a candidate)
 *   2. `no-reader.ts`    — no importer                       -> RED   (dead-export candidate)
 *   3. `dynamic-target.ts` — reached by `await import()`     -> GREEN (dynamic import is a reader)
 *   4. an empty root     — the scan cannot see its input     -> `evaluated:false` + reason
 * plus the two properties the AC names: determinism (two runs byte-identical) and read-only
 * (`git status --porcelain` unchanged), and the baseline gate's only-decrease arms.
 */

// @ts-nocheck -- LANDING GAP, same as the sibling `scan.mjs`/`scan.test.mjs`: the directory landed
// untyped on develop and reds `scripts/tsconfig.json`; remove this with the owning typed follow-up.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCAN = path.join(HERE, 'dead-exports.mjs');

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV });
}

function runScan(args) {
  return spawnSync(process.execPath, [SCAN, ...args], { encoding: 'utf8' });
}

function parseReport(result) {
  assert.equal(typeof result.status, 'number', `spawn failed: ${result.error ? result.error.message : ''}`);
  let report;
  assert.doesNotThrow(() => {
    report = JSON.parse(result.stdout);
  }, `stdout was not JSON (exit ${result.status}): ${result.stderr || result.stdout.slice(0, 400)}`);
  return report;
}

/**
 * Materialise a small repo whose only interesting facts are the four arms above. Imports spell the
 * emitted `.js` extension on purpose: the tree under test resolves `./x.js` to `x.ts`, and a
 * resolver that misses that would mark live modules dead.
 */
function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-scan-fixture-'));
  writeFile(path.join(dir, 'src', 'has-reader.ts'), 'export const usedByReader = 1;\n');
  writeFile(
    path.join(dir, 'src', 'consumer.ts'),
    ["import { usedByReader } from './has-reader.js';", 'console.log(usedByReader);', ''].join('\n'),
  );
  writeFile(path.join(dir, 'src', 'no-reader.ts'), 'export const orphaned = 2;\n');
  writeFile(path.join(dir, 'src', 'dynamic-target.ts'), 'export const dynamicallyUsed = 3;\n');
  writeFile(
    path.join(dir, 'src', 'dynamic-importer.ts'),
    ["export async function load() {", "  return import('./dynamic-target.js');", '}', ''].join('\n'),
  );
  writeFile(
    path.join(dir, 'src', 'main.ts'),
    ["import './consumer.js';", "import { load } from './dynamic-importer.js';", 'load();', ''].join('\n'),
  );
  git(dir, ['init', '-q']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'fixture']);
  return dir;
}

function candidateTargets(report) {
  return report.candidates.map((candidate) => candidate.target);
}

test('arms: reader suppressed, dead export raised, dynamic import suppressed', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  const report = parseReport(runScan(['--root', fixture]));
  assert.equal(report.tool, 'contraction-candidates-dead-exports');
  assert.equal(report.evaluated, true);
  assert.equal(report.root, fixture);

  const targets = candidateTargets(report);

  // Arm 1 (green): an export imported by another module is not a candidate.
  assert.ok(
    !targets.includes('export:src/has-reader.ts#usedByReader'),
    `has-reader export must be suppressed; targets=${targets.join(',')}`,
  );
  // Arm 2 (red): an export no file imports is a candidate.
  assert.ok(
    targets.includes('export:src/no-reader.ts#orphaned'),
    `no-reader export must be reported; targets=${targets.join(',')}`,
  );
  const candidate = report.candidates.find((c) => c.target === 'export:src/no-reader.ts#orphaned');
  assert.equal(candidate.kind, 'dead-export');
  assert.ok(['high', 'medium'].includes(candidate.confidence), 'candidate must carry a confidence');
  assert.ok(candidate.counterCheck && candidate.counterCheck.length > 20, 'candidate must carry a counterCheck');
  assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, 'candidate must carry evidence');

  // Arm 3 (green): a module reached only through `await import()` is live, so its exports are not
  // reported — the scanner cannot see which named property a dynamic import uses.
  assert.ok(
    !targets.includes('export:src/dynamic-target.ts#dynamicallyUsed'),
    `dynamic-import target must be suppressed; targets=${targets.join(',')}`,
  );
  assert.ok(
    !targets.includes('module:src/dynamic-target.ts'),
    'a dynamically imported module must not be reported as unreferenced',
  );

  // The unreferenced-module kind is exercised by the same fixture (no-reader.ts is never imported).
  assert.ok(
    targets.includes('module:src/no-reader.ts'),
    `no-reader module must be reported; targets=${targets.join(',')}`,
  );
});

test('arm 4: an input the scan cannot see is not-evaluated, never "zero candidates"', (t) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'de-scan-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  writeFile(path.join(empty, 'README.md'), '# no source here\n');

  const result = runScan(['--root', empty]);
  assert.equal(result.status, 0, `an empty input is a completed scan, not a crash: ${result.stderr}`);
  const report = parseReport(result);
  assert.equal(report.evaluated, false, 'absence of source files must be not-evaluated');
  assert.equal(report.candidates.length, 0);
  assert.ok(typeof report.reason === 'string' && report.reason.trim().length > 0, 'not-evaluated must carry a reason');
});

test('determinism + read-only: two runs byte-identical, fixture git status unchanged', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  const before = git(fixture, ['status', '--porcelain', '--untracked-files=all']);
  const first = runScan(['--root', fixture]);
  const second = runScan(['--root', fixture]);
  const after = git(fixture, ['status', '--porcelain', '--untracked-files=all']);

  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(first.stdout, second.stdout, 'two runs on the same input must be byte-identical');
  assert.equal(after, before, 'the scan must not change the fixture repo');
  assert.equal(git(fixture, ['diff', '--name-only']), '', 'the scan must not modify tracked files');
});

test('baseline gate: only-decrease is green, a new candidate is red, not-evaluated fails closed', (t) => {
  const fixture = makeFixture();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'de-scan-empty-'));
  t.after(() => {
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  });

  const baselineFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'de-scan-baseline-')), 'baseline.json');
  const emitted = runScan(['--root', fixture, '--emit-baseline']);
  assert.equal(emitted.status, 0, emitted.stderr);
  fs.writeFileSync(baselineFile, emitted.stdout);
  const baselineDoc = JSON.parse(emitted.stdout);
  assert.ok(Array.isArray(baselineDoc.candidates) && baselineDoc.candidates.length > 0);

  // Positive arm: the committed baseline equals the current set -> green.
  const same = runScan(['--root', fixture, '--baseline', baselineFile]);
  assert.equal(same.status, 0, `baseline match must be green: ${same.stderr}`);
  assert.equal(parseReport(same).baseline.status, 'ok');

  // Only-decrease arm: a baseline that lists MORE than the current set is still green.
  const superset = {
    ...baselineDoc,
    candidates: baselineDoc.candidates.concat([{ kind: 'dead-export', target: 'export:src/gone.ts#removed' }]),
  };
  const supersetFile = path.join(path.dirname(baselineFile), 'superset.json');
  fs.writeFileSync(supersetFile, JSON.stringify(superset));
  const decreased = runScan(['--root', fixture, '--baseline', supersetFile]);
  assert.equal(decreased.status, 0, `a shrinking candidate set must stay green: ${decreased.stderr}`);

  // Negative arm: a NEW dead export the baseline does not list must turn the criterion red.
  writeFile(path.join(fixture, 'src', 'new-dead.ts'), 'export const newlyDead = 9;\n');
  const regressed = runScan(['--root', fixture, '--baseline', baselineFile]);
  assert.equal(regressed.status, 1, 'a new candidate must exit 1');
  const regressionReport = parseReport(regressed);
  assert.equal(regressionReport.baseline.status, 'new-candidates');
  assert.ok(
    regressionReport.baseline.newCandidates.includes('export:src/new-dead.ts#newlyDead'),
    `new candidate must be named; got ${regressionReport.baseline.newCandidates.join(',')}`,
  );

  // Fail-closed arm: an input the scan cannot evaluate must not read as "no new candidate".
  const notEvaluated = runScan(['--root', empty, '--baseline', baselineFile]);
  assert.equal(notEvaluated.status, 3, 'not-evaluated under a baseline must fail closed');
  assert.equal(parseReport(notEvaluated).baseline.status, 'not-evaluated');
});
