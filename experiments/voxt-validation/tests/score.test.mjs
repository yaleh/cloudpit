import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregate, gateConfig, metricRow, THRESHOLDS } from '../lib/metrics.mjs';

const sample = { id: 's1', stratum: 'short', durationSec: 10 };
const reference = {
  verbatim: '请把 voice.service.ts 改成 15 秒。',
  intent: '请把 voice.service.ts 改成 15 秒。',
  identifiersVerbatim: ['voice.service.ts'],
};

function row(overrides = {}) {
  return {
    sampleId: 's1', status: 'ok', text: reference.verbatim, rawAsrText: reference.verbatim,
    asrLatencyMs: 1000, latencyMs: 0, totalLatencyMs: 1000, peakRssKb: 1024, revisionMode: 'raw', ...overrides,
  };
}

test('metricRow gives zero CER/WER and full identifier for an identical raw row', () => {
  const reading = metricRow({ sample, reference, row: row(), dictionary: [] });
  assert.equal(reading.cer, 0);
  assert.equal(reading.wer, 0);
  assert.equal(reading.identifier.rate, 1);
  assert.equal(reading.harmful, 0);
});

test('metricRow catches a dropped identifier and hallucinated content', () => {
  const reading = metricRow({
    sample,
    reference,
    row: row({ text: '请把它改成十五秒。完全新增内容。', rawAsrText: reference.verbatim, revisionMode: 'no-dict' }),
    dictionary: [],
  });
  assert.equal(reading.identifier.survived, 0);
  assert.ok(reading.hallucinationRate > 0);
  assert.ok(reading.cer > 0);
});

test('aggregate keeps not-evaluated out of the evaluated denominator', () => {
  const good = metricRow({ sample, reference, row: row(), dictionary: [] });
  const bad = metricRow({ sample, reference, row: row({ status: 'not-evaluated', text: null }), dictionary: [] });
  const agg = aggregate([good, bad]);
  assert.equal(agg.n, 2);
  assert.equal(agg.evaluated, 1);
  assert.equal(agg.notEvaluated, 1);
  assert.equal(agg.cer.pooled, 0);
});

test('gate rejects a CER regression and passes a clean deployable config', () => {
  const config = { revisionMode: 'project-index', asrContext: 'project-index-hotwords' };
  const clean = {
    evaluated: 48, cer: { pooled: 0.1 }, identifier: { rate: 0.8 }, harmful: { rate: 0.1 },
    echo: { rate: 0.1 }, intentF1: 0.9, contentRecall: 0.9, hallucinationRate: 0.01,
  };
  const raw = { ...clean, cer: { pooled: 0.1 }, identifier: { rate: 0.8 }, harmful: { rate: 0.1 }, intentF1: 0.9 };
  const context = { ...clean, identifier: { rate: 0.7 }, harmful: { rate: 0.1 }, echo: { rate: 0.1 } };
  assert.equal(gateConfig({ config, aggregate: clean, rawAggregate: raw, contextAggregate: context, thresholds: THRESHOLDS }).overall, 'go');
  const regressed = { ...clean, cer: { pooled: 0.2 } };
  assert.equal(gateConfig({ config, aggregate: regressed, rawAggregate: raw, contextAggregate: context, thresholds: THRESHOLDS }).overall, 'no-go');
});

test('oracle is never deployable', () => {
  const agg = { evaluated: 48, cer: { pooled: 0 }, identifier: { rate: 1 }, harmful: { rate: 0 }, echo: { rate: 0 }, intentF1: 1, contentRecall: 1, hallucinationRate: 0 };
  const gate = gateConfig({ config: { revisionMode: 'oracle', asrContext: 'oracle-hotwords' }, aggregate: agg, rawAggregate: agg, contextAggregate: null });
  assert.equal(gate.deployable, false);
  assert.equal(gate.overall, 'no-go');
});
