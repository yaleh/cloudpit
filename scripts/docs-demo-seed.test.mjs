/**
 * Criterion for `scripts/docs-demo-seed.mjs` and the `docs-check` skeleton.
 *
 * The seed is the source of the 16 documentation screenshots, so the properties that matter are
 * the ones a screenshot task depends on: the fixed counts, idempotence (a second run must not
 * duplicate JSONL rows), and a verify step that names exactly what is missing. The docs check is
 * covered both through its own `--self-test` and through real CLI exit codes on fixture trees.
 *
 * Run explicitly: `node --test scripts/docs-demo-seed.test.mjs` (script tests are not part of the
 * repository suite dispatch).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(SCRIPT_DIR, 'docs-demo-seed.mjs');
const DOCS_CHECK = path.join(SCRIPT_DIR, 'docs-check.mjs');

/** @param {string} script @param {string[]} args @returns {{ status: number | null, stdout: string, stderr: string }} */
function run(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** A private temp state dir: never under $HOME, never a dot-name. */
function freshState() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'docs-demo-test-')), 'state');
}

/** @param {string} stateDir */
function seedAndVerify(stateDir) {
  const seeded = run(SEED, ['--state-dir', stateDir, '--json']);
  assert.equal(seeded.status, 0, seeded.stderr);
  const verified = run(SEED, ['--state-dir', stateDir, '--verify', '--json']);
  assert.equal(verified.status, 0, verified.stderr);
  return JSON.parse(verified.stdout);
}

/** Every JSONL file under the state's private Claude home, with its byte content. */
/** @param {string} stateDir @returns {Map<string, string>} */
function transcriptBytes(stateDir) {
  const root = path.join(stateDir, 'home', '.claude', 'projects');
  /** @type {Map<string, string>} */
  const readings = new Map();
  for (const directory of fs.readdirSync(root)) {
    for (const file of fs.readdirSync(path.join(root, directory))) {
      readings.set(file, fs.readFileSync(path.join(root, directory, file), 'utf8'));
    }
  }
  return readings;
}

test('the seed produces the AC counts and the three demo projects', () => {
  const stateDir = freshState();
  try {
    const evidence = seedAndVerify(stateDir);
    assert.equal(evidence.projects, 3);
    assert.ok(evidence.sessions >= 6, `sessions=${evidence.sessions}`);
    assert.equal(evidence.residentRunning, 1);
    assert.equal(evidence.quayInFlight, 2);
    assert.equal(evidence.cockpitCards, 2);
    assert.equal(evidence.architectureFixtures, 1);
    assert.match(evidence.capturedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(fs.existsSync(path.join(stateDir, 'projects', 'northwind-api', 'go.mod')), true);
  } finally {
    fs.rmSync(path.dirname(stateDir), { recursive: true, force: true });
  }
});

test('a second seed keeps every transcript byte-identical and does not append rows', () => {
  const stateDir = freshState();
  try {
    seedAndVerify(stateDir);
    const before = transcriptBytes(stateDir);
    const again = run(SEED, ['--state-dir', stateDir, '--json']);
    assert.equal(again.status, 0, again.stderr);
    const after = transcriptBytes(stateDir);
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
    for (const [file, content] of before) assert.equal(after.get(file), content, `${file} changed`);
    const rows = [...after.values()].map((content) => content.trim().split('\n').length);
    assert.equal(rows.reduce((sum, count) => sum + count, 0) > 0, true);
  } finally {
    fs.rmSync(path.dirname(stateDir), { recursive: true, force: true });
  }
});

test('verify exits non-zero and names a missing project', () => {
  const stateDir = freshState();
  try {
    seedAndVerify(stateDir);
    fs.rmSync(path.join(stateDir, 'projects', 'northwind-notes'), { recursive: true, force: true });
    const result = run(SEED, ['--state-dir', stateDir, '--verify', '--json']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing project:northwind-notes/);
  } finally {
    fs.rmSync(path.dirname(stateDir), { recursive: true, force: true });
  }
});

test('verify exits non-zero and names a missing cockpit card', () => {
  const stateDir = freshState();
  try {
    seedAndVerify(stateDir);
    const cardsPath = path.join(stateDir, 'cockpit', 'cards.json');
    const cards = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
    cards.cards = cards.cards.filter((/** @type {{ id: string }} */ card) => card.id !== 'demo-card-stuck');
    fs.writeFileSync(cardsPath, `${JSON.stringify(cards, null, 2)}\n`);
    const result = run(SEED, ['--state-dir', stateDir, '--verify', '--json']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing cockpit-card:demo-card-stuck/);
  } finally {
    fs.rmSync(path.dirname(stateDir), { recursive: true, force: true });
  }
});

test('docs-check self-test accepts the good fixture and rejects bad links and images', () => {
  const result = run(DOCS_CHECK, ['--self-test']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /bad-link and bad-image rejected/);
});

test('docs-check runs as a CLI against a fixture tree with real exit codes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-cli-'));
  try {
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# Guide\n\nSee [gone](./missing.md).\n');
    const links = run(DOCS_CHECK, ['--scope', 'links', '--root', root]);
    assert.equal(links.status, 1);
    assert.match(links.stdout, /missing-link-target \.\/missing\.md/);

    fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# Guide\n\n![gone](./missing.png)\n');
    const images = run(DOCS_CHECK, ['--scope', 'images', '--root', root]);
    assert.equal(images.status, 1);
    assert.match(images.stdout, /missing-image-file \.\/missing\.png/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
