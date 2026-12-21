import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MEDIA_PATHSPECS, PRODUCTION_PATHS, classifyBoundary, readBoundary } from '../production-boundary.mjs';

const PRODUCTION_LABEL = 'production paths';
const MEDIA_LABEL = 'audio or model weights';

function git(cwd, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Boundary Test', '-c', 'user.email=boundary@example.test', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  ).trim();
}

// Synthetic repository only: base commit on `main`, a `develop` branch at that same
// commit, so `develop..HEAD` is exactly what the test adds afterwards. No real audio
// or external artifacts are read.
function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'production-boundary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-b', 'main']);
  writeFileSync(join(dir, 'README.md'), 'base\n');
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'base']);
  git(dir, ['branch', 'develop']);
  return dir;
}

function readProduction(dir) {
  return readBoundary({ cwd: dir, baseRef: 'develop', pathspecs: PRODUCTION_PATHS, label: PRODUCTION_LABEL });
}

function readMedia(dir) {
  return readBoundary({ cwd: dir, baseRef: 'develop', pathspecs: MEDIA_PATHSPECS, label: MEDIA_LABEL });
}

test('clean repo: both surfaces are empty and there is nothing to disclose', (t) => {
  const dir = makeRepo(t);
  const boundary = readProduction(dir);
  assert.deepEqual(boundary.committed, []);
  assert.deepEqual(boundary.uncommitted, []);
  assert.equal(classifyBoundary({ ...boundary, label: PRODUCTION_LABEL }), null);
});

test('committed production change fails with a named error', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture","changed":true}\n');
  git(dir, ['add', 'package.json']);
  git(dir, ['commit', '-m', 'change package.json']);

  const boundary = readProduction(dir);
  assert.deepEqual(boundary.committed, ['package.json']);
  assert.throws(
    () => classifyBoundary({ ...boundary, label: PRODUCTION_LABEL }),
    /production paths changed on committed history: .*package\.json/,
  );
});

test('uncommitted tracked production change is disclosure only', (t) => {
  const dir = makeRepo(t);
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture","dirty":true}\n');

  const boundary = readProduction(dir);
  assert.deepEqual(boundary.committed, []);
  assert.deepEqual(boundary.uncommitted, ['package.json']);
  const disclosure = classifyBoundary({ ...boundary, label: PRODUCTION_LABEL });
  assert.match(disclosure, /package\.json/);
});

test('untracked production file is disclosure only', (t) => {
  const dir = makeRepo(t);
  mkdirSync(join(dir, 'server'), { recursive: true });
  writeFileSync(join(dir, 'server', 'app.mjs'), 'export {};\n');

  const boundary = readProduction(dir);
  assert.deepEqual(boundary.committed, []);
  assert.deepEqual(boundary.uncommitted, ['server/app.mjs']);
  assert.match(classifyBoundary({ ...boundary, label: PRODUCTION_LABEL }), /server\/app\.mjs/);
});

test('committed media fails with a named error', (t) => {
  const dir = makeRepo(t);
  mkdirSync(join(dir, 'audio'), { recursive: true });
  writeFileSync(join(dir, 'audio', 'committed.wav'), 'RIFF');
  git(dir, ['add', 'audio/committed.wav']);
  git(dir, ['commit', '-m', 'add audio']);

  const boundary = readMedia(dir);
  assert.deepEqual(boundary.committed, ['audio/committed.wav']);
  assert.throws(
    () => classifyBoundary({ ...boundary, label: MEDIA_LABEL }),
    /audio or model weights changed on committed history: .*audio\/committed\.wav/,
  );
});

test('untracked media is disclosure only', (t) => {
  const dir = makeRepo(t);
  mkdirSync(join(dir, 'audio'), { recursive: true });
  writeFileSync(join(dir, 'audio', 'untracked.wav'), 'RIFF');

  const boundary = readMedia(dir);
  assert.deepEqual(boundary.committed, []);
  assert.deepEqual(boundary.uncommitted, ['audio/untracked.wav']);
  assert.match(classifyBoundary({ ...boundary, label: MEDIA_LABEL }), /audio\/untracked\.wav/);
});

test('non-boundary paths appear on neither surface', (t) => {
  const dir = makeRepo(t);
  mkdirSync(join(dir, 'experiments'), { recursive: true });
  writeFileSync(join(dir, 'experiments', 'foo.mjs'), 'export {};\n');
  writeFileSync(join(dir, 'experiments', 'notes.md'), 'scratch\n');

  for (const boundary of [readProduction(dir), readMedia(dir)]) {
    assert.deepEqual(boundary.committed, []);
    assert.deepEqual(boundary.uncommitted, []);
  }
});

test('missing base ref fails closed with a named error', (t) => {
  const dir = makeRepo(t);
  assert.throws(
    () => readBoundary({ cwd: dir, baseRef: 'no-such-ref', pathspecs: PRODUCTION_PATHS, label: PRODUCTION_LABEL }),
    /production paths boundary read failed on the committed surface/,
  );
});
