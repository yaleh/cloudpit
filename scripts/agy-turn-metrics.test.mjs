#!/usr/bin/env node
/**
 * Falsification controls for scripts/agy-turn-metrics.mjs
 * (`gap-agy-acp-turn-step-budget`, AC: exact field values on a hand-written fixture, two
 * boundary arms, byte-identical repeated runs, and a missing-transcript arm).
 *
 * The fixture carries one compaction, one RUNNING record and one CANCELED record, so each arm of
 * the metric definitions is exercised by at least one turn:
 *   turn 1 — two completed tool calls  → steps 3 / toolCalls 2 / maxGap 1000 ms
 *   turn 2 — one compaction + RUNNING   → compactions 1 / runningAtEnd 1 / maxGap 7000 ms
 *   turn 3 — CANCELED records           → peakInputTokens 300, no RUNNING counted
 *
 * Run with: node --test scripts/agy-turn-metrics.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./agy-turn-metrics.mjs', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE_REL = 'scripts/fixtures/agy-turn-metrics.sample.jsonl';

/**
 * @param {string[]} args
 * @returns {{status: number | null, stdout: string, stderr: string}}
 */
function run(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(result.error, undefined, `spawn failed: ${String(result.error)}`);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * @param {string} name
 * @param {string} content
 * @returns {string}
 */
function writeTemporaryTranscript(name, content) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-turn-metrics-'));
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

const EXPECTED_FIXTURE = {
  turns: [
    {
      index: 1,
      steps: 3,
      toolCalls: 2,
      compactions: 0,
      peakInputTokens: 100,
      runningAtEnd: 0,
      maxStepGapMs: 1000,
    },
    {
      index: 2,
      steps: 4,
      toolCalls: 1,
      compactions: 1,
      peakInputTokens: 700,
      runningAtEnd: 1,
      maxStepGapMs: 7000,
    },
    {
      index: 3,
      steps: 2,
      toolCalls: 1,
      compactions: 0,
      peakInputTokens: 300,
      runningAtEnd: 0,
      maxStepGapMs: 1000,
    },
  ],
  totals: {
    turns: 3,
    steps: 9,
    toolCalls: 4,
    compactions: 1,
    runningAtEnd: 1,
    peakInputTokens: 700,
  },
  medians: { steps: 3, toolCalls: 1 },
};

test('fixture: every field of every turn has its exact expected value', () => {
  const result = run(['--transcript', FIXTURE_REL, '--json']);
  assert.equal(result.status, 0, `exit ${String(result.status)}\nstderr:\n${result.stderr}`);
  assert.deepEqual(JSON.parse(result.stdout), EXPECTED_FIXTURE);
});

test('fixture: repeated --json runs are byte-identical', () => {
  const first = run(['--transcript', FIXTURE_REL, '--json']);
  const second = run(['--transcript', FIXTURE_REL, '--json']);
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.equal(first.stdout, second.stdout);
});

test('boundary: an empty transcript has zero turns and null medians', () => {
  const file = writeTemporaryTranscript('empty.jsonl', '');
  try {
    const result = run(['--transcript', file, '--json']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      turns: [],
      totals: {
        turns: 0,
        steps: 0,
        toolCalls: 0,
        compactions: 0,
        runningAtEnd: 0,
        peakInputTokens: 0,
      },
      medians: { steps: null, toolCalls: null },
    });
  } finally {
    rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('boundary: a lone USER_INPUT is a zero-step turn', () => {
  const line = JSON.stringify({
    step_index: 0,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: '2026-01-01T00:00:00Z',
    content: 'no follow-up records',
  });
  const file = writeTemporaryTranscript('lone-user-input.jsonl', `${line}\n`);
  try {
    const result = run(['--transcript', file, '--json']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      turns: [
        {
          index: 1,
          steps: 0,
          toolCalls: 0,
          compactions: 0,
          peakInputTokens: 0,
          runningAtEnd: 0,
          maxStepGapMs: 0,
        },
      ],
      totals: {
        turns: 1,
        steps: 0,
        toolCalls: 0,
        compactions: 0,
        runningAtEnd: 0,
        peakInputTokens: 0,
      },
      medians: { steps: 0, toolCalls: 0 },
    });
  } finally {
    rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('missing transcript: non-zero exit and the path is named', () => {
  const missing = '/nonexistent/agy-turn-metrics-missing.jsonl';
  const result = run(['--transcript', missing, '--json']);
  assert.notEqual(result.status, 0, 'a missing transcript must not exit 0');
  assert.match(result.stderr, /agy-turn-metrics-missing\.jsonl/);
  assert.equal(result.stdout, '');
});
