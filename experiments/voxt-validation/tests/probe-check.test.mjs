import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContextProbe, ContextProbeError, PROBE_TIERS } from '../lib/probe-check.mjs';

// Synthetic fixtures only — never touches audio or data-root files. The probe
// shape is declared by the report (4..8 samples x 3 tiers); these tests prove a
// legitimate reshape passes and every malformed / weakened product is rejected
// with a named reason (and never the old `expected 12` magic-count text).

const PROMPT_VERSION = 'qwen3-asr-validation/v1';
const PROJECT_TERMS = ['alpha', 'beta'];
const ORACLE_TERMS = ['gamma'];
const contexts = {
  'no-context': [],
  'project-index-hotwords': PROJECT_TERMS,
  'oracle-hotwords': ORACLE_TERMS,
};
const manifest = { samples: Array.from({ length: 48 }, (_, i) => ({ id: `s${i}` })) };

function systemTextFor(tier) {
  if (tier === 'no-context') return '你是一个语音转写器。';
  if (tier === 'project-index-hotwords') return `你是一个语音转写器。热词：${PROJECT_TERMS.join('、')}`;
  return `你是一个语音转写器。热词：${ORACLE_TERMS.join('、')}`;
}

function buildProbe(sampleIds, { identical = new Set(), systemTextOverride = () => null } = {}) {
  const rows = [];
  for (const sampleId of sampleIds) {
    const same = identical.has(sampleId);
    for (const tier of PROBE_TIERS) {
      const override = systemTextOverride(sampleId, tier);
      rows.push({
        sampleId,
        tier,
        promptVersion: PROMPT_VERSION,
        systemText: override ?? systemTextFor(tier),
        text: same ? '完全相同的输出' : `${sampleId}-${tier}-text`,
        status: 'ok',
        error: null,
      });
    }
  }
  return rows;
}

function buildReport(rows, overrides = {}) {
  const sampleIds = [...new Set(rows.map((row) => row.sampleId))];
  const byId = new Map();
  for (const row of rows) {
    const bucket = byId.get(row.sampleId) ?? [];
    bucket.push({ tier: row.tier, text: row.text });
    byId.set(row.sampleId, bucket);
  }
  const distinct = sampleIds.map((sampleId) => {
    const outputs = byId.get(sampleId);
    const distinctOutputs = new Set(outputs.map((item) => item.text)).size;
    return { sampleId, distinctOutputs, identical: distinctOutputs === 1, reason: null, outputs };
  });
  return {
    nativeVoxt: false,
    portableAnalogue: true,
    model: 'qwen3-asr-1.7b',
    promptVersion: PROMPT_VERSION,
    samples: sampleIds.length,
    tiers: [...PROBE_TIERS],
    rows: rows.length,
    distinct,
    ...overrides,
  };
}

function run(rows, report, extras = {}) {
  return assertContextProbe({ probeRows: rows, report, manifest, contexts, promptVersion: PROMPT_VERSION, ...extras });
}

function expectReject(rows, report, pattern) {
  assert.throws(
    () => run(rows, report),
    (error) => {
      assert.ok(error instanceof ContextProbeError, `expected ContextProbeError, got ${error?.name}`);
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /expected 12/);
      return true;
    },
  );
}

test('4 samples x 3 tiers (12 rows) declared shape passes', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3']);
  const report = buildReport(rows);
  const reading = run(rows, report);
  assert.equal(reading.samples, 4);
  assert.equal(reading.rows, 12);
  assert.equal(reading.tiers, 3);
});

test('8 samples x 3 tiers (24 rows) declared shape passes', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7']);
  const report = buildReport(rows);
  const reading = run(rows, report);
  assert.equal(reading.samples, 8);
  assert.equal(reading.rows, 24);
});

test('identical-tier sample with an output-derived reason passes', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], { identical: new Set(['s0']) });
  const report = buildReport(rows);
  report.distinct.find((entry) => entry.sampleId === 's0').reason =
    "all three tiers returned identical text '完全相同的输出'; no context-driven difference observed";
  assert.doesNotThrow(() => run(rows, report));
});

test('identical-tier sample without a reason is rejected by name', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], { identical: new Set(['s0']) });
  const report = buildReport(rows);
  report.distinct.find((entry) => entry.sampleId === 's0').reason = null;
  expectReject(rows, report, /probe s0 has identical tiers and no recorded reason/);
});

test('identical-tier sample with a too-short reason is rejected', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], { identical: new Set(['s0']) });
  const report = buildReport(rows);
  report.distinct.find((entry) => entry.sampleId === 's0').reason = 'same';
  expectReject(rows, report, /probe s0 has identical tiers and no recorded reason/);
});

test('JSONL / report row count mismatch is rejected with both counts', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3']);
  const report = buildReport(rows);
  const probeRows = rows.slice(0, 11);
  expectReject(probeRows, report, /JSONL row count 11 != report declared 4 samples x 3 tiers \(12 rows\)/);
});

test('samples below the 4..8 boundary is rejected with the actual value', () => {
  const rows = buildProbe(['s0', 's1', 's2']);
  const report = buildReport(rows);
  expectReject(rows, report, /report declares 3 samples \(allowed 4\.\.8\)/);
});

test('promptVersion mismatch is rejected with expected and actual', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3']);
  const report = buildReport(rows, { promptVersion: 'qwen3-asr-validation/v0' });
  expectReject(rows, report, /promptVersion "qwen3-asr-validation\/v0" != "qwen3-asr-validation\/v1"/);
});

test('declared sample absent from the 48-sample manifest is rejected by id', () => {
  const rows = buildProbe(['s0', 's1', 's2', 'nope']);
  const report = buildReport(rows);
  expectReject(rows, report, /declares sample "nope" not in 48-sample manifest/);
});

test('no-context tier carrying a project hotword is rejected by name', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], {
    systemTextOverride: (id, tier) => (id === 's0' && tier === 'no-context' ? '你是一个语音转写器。热词：alpha' : null),
  });
  const report = buildReport(rows);
  expectReject(rows, report, /no-context probe s0 contains project hotwords/);
});

test('no-context tier carrying an oracle hotword is rejected by name', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], {
    systemTextOverride: (id, tier) => (id === 's0' && tier === 'no-context' ? '你是一个语音转写器。热词：gamma' : null),
  });
  const report = buildReport(rows);
  expectReject(rows, report, /no-context probe s0 contains oracle hotwords/);
});

test('project-index tier missing a hotword is rejected by name', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], {
    systemTextOverride: (id, tier) => (id === 's0' && tier === 'project-index-hotwords' ? '你是一个语音转写器。热词：alpha' : null),
  });
  const report = buildReport(rows);
  expectReject(rows, report, /project probe s0 missing hotwords/);
});

test('oracle tier missing a hotword is rejected by name', () => {
  const rows = buildProbe(['s0', 's1', 's2', 's3'], {
    systemTextOverride: (id, tier) => (id === 's0' && tier === 'oracle-hotwords' ? '你是一个语音转写器。' : null),
  });
  const report = buildReport(rows);
  expectReject(rows, report, /oracle probe s0 missing hotwords/);
});
