#!/usr/bin/env node
/**
 * Score the 36 Voxt portable configurations against the frozen relay references.
 * Native Voxt is not runnable on Linux CPU; this scores the portable analogue only.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildConfigs, loadContexts, readJsonl } from './lib/revision.mjs';
import { aggregate, gateConfig, metricRow, THRESHOLDS } from './lib/metrics.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
function fail(message) { console.error(`score: FAIL ${message}`); process.exit(1); }
const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const manifestPath = resolve(flag('--manifest', 'experiments/voice-model-validation/manifest/voice-corpus.json'));
const revisionPath = resolve(flag('--revision', join(dataRoot, 'out', 'REVISION.jsonl')));
const referencesPath = resolve(flag('--references', join(dataRoot, 'references.json')));
const outPath = resolve(flag('--out', join(dataRoot, 'out', 'scores.json')));
const preregPath = resolve(flag('--prereg', 'experiments/voxt-validation/PREREG.md'));

for (const path of [manifestPath, revisionPath, referencesPath, preregPath]) {
  if (!existsSync(path)) fail(`missing ${path}`);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const references = JSON.parse(readFileSync(referencesPath, 'utf8'));
const contexts = loadContexts(dataRoot);
const configs = buildConfigs();
const rows = readJsonl(revisionPath);
const byArm = new Map();
for (const row of rows) {
  const key = `${row.arm}|${row.sampleId}`;
  if (byArm.has(key)) fail(`duplicate revision row ${key}`);
  byArm.set(key, row);
}
if (rows.length !== configs.length * manifest.samples.length) {
  fail(`expected ${configs.length * manifest.samples.length} rows, got ${rows.length}`);
}

const arms = {};
for (const config of configs) {
  const dictionary = contexts[config.dictionaryTier] ?? [];
  const readings = manifest.samples.map((sample) => {
    const row = byArm.get(`${config.id}|${sample.id}`) ?? {
      sampleId: sample.id, status: 'not-evaluated', error: 'missing revision row',
      text: null, rawAsrText: null, asrLatencyMs: null, latencyMs: null, totalLatencyMs: null, peakRssKb: null,
    };
    return metricRow({ sample, reference: references.entries[sample.id], row, dictionary });
  });
  const evaluated = readings.filter((reading) => reading.status === 'evaluated').length;
  const status = evaluated === readings.length ? 'evaluated' : evaluated === 0 ? 'not-evaluated' : 'partial';
  arms[config.id] = {
    ...config,
    status,
    aggregate: aggregate(readings),
    samples: readings,
    gate: null,
  };
}

for (const config of configs) {
  const arm = arms[config.id];
  const raw = arms[`${config.asrModel}/${config.asrContext}/raw`]?.aggregate ?? null;
  const context = arms[`${config.asrModel}/no-context/${config.revisionMode}`]?.aggregate ?? null;
  arm.gate = gateConfig({ config, aggregate: arm.aggregate, rawAggregate: raw, contextAggregate: context, thresholds: THRESHOLDS });
}

const scores = {
  schemaVersion: 1,
  nativeVoxt: false,
  portableAnalogue: true,
  corpus: { id: manifest.corpusId, samples: manifest.samples.length },
  thresholds: THRESHOLDS,
  counts: {
    configs: configs.length,
    rows: rows.length,
    evaluated: Object.values(arms).filter((arm) => arm.status === 'evaluated').length,
    partial: Object.values(arms).filter((arm) => arm.status === 'partial').length,
    notEvaluated: Object.values(arms).filter((arm) => arm.status === 'not-evaluated').length,
    go: Object.values(arms).filter((arm) => arm.gate?.overall === 'go').length,
    noGo: Object.values(arms).filter((arm) => arm.gate?.overall === 'no-go').length,
  },
  arms,
};
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(scores, null, 2)}\n`);
console.log(`score: wrote ${outPath} — configs=${scores.counts.configs} evaluated=${scores.counts.evaluated} partial=${scores.counts.partial} not-evaluated=${scores.counts.notEvaluated} go=${scores.counts.go} no-go=${scores.counts.noGo}`);
