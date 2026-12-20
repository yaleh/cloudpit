import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AC531_THRESHOLDS,
  DATA_ROOT,
  SCORES_ARTIFACT,
  SCORES_ARTIFACT_REL,
  assertAc531Scores,
  readAc531Scores,
  scoresArtifactPath,
} from '../artifact.mjs';
import {
  cerUnits,
  hanNumeralToArabic,
  normalizeText,
  numbersIn,
  wordUnits,
} from '../normalize.mjs';
import {
  THRESHOLDS,
  aggregateReadings,
  buildScores,
  canonicalTier,
  scoreSample,
  wilson,
} from '../score.mjs';
import { assertPreregThresholds, renderReport } from '../report.mjs';

const CORPUS_ID = 'voice-corpus-0000000000000000';

function sample(id, overrides = {}) {
  return {
    id,
    stratum: 'short-instruction',
    tags: [],
    durationSec: 1,
    providerId: 'dashscope-omni-relay',
    ts: 1,
    ...overrides,
  };
}

function reference(verbatim, overrides = {}) {
  return {
    sampleId: null,
    verbatim,
    verbatimKind: 'baseline-asr-of-record (not an independent verbatim gold)',
    intent: overrides.intent ?? verbatim,
    intentKind: 'relay-rewrite final text (semantic intent, not verbatim)',
    identifiersVerbatim: overrides.identifiersVerbatim ?? [],
    labels: [],
  };
}

function scoring(entries, records, extra = {}) {
  const samples = entries.map(([id]) => sample(id));
  const references = {};
  for (const [id, ref] of entries) references[id] = { ...ref, sampleId: id };
  return buildScores({
    manifest: { corpusId: CORPUS_ID, samples },
    references: { corpusId: CORPUS_ID, entries: references },
    items: records.map((record, index) => ({ file: 'fake.jsonl', line: index + 1, meta: null, record })),
    contexts: extra.contexts ?? { 'no-context': [], 'oracle-hotwords': [], 'project-index-hotwords': [] },
    inputsDir: '/tmp/in',
    files: ['fake.jsonl'],
    manifestPath: '/tmp/manifest.json',
    referencesPath: '/tmp/references.json',
  });
}

function record(sampleId, text, overrides = {}) {
  return {
    sampleId,
    arm: 'no-context',
    modelId: 'fake-model',
    modelRevision: 'a'.repeat(40),
    quant: 'Q4',
    promptVersion: 'v1',
    status: 'ok',
    text,
    latencyMs: 100,
    peakRss: 500,
    ...overrides,
  };
}

test('normal form: width, punctuation and numerals unify before measuring', () => {
  assert.equal(normalizeText('你好，世界！'), '你好,世界!');
  assert.deepEqual(cerUnits('ＡＢＣ　１２３'), cerUnits('ABC 123'));
  assert.equal(hanNumeralToArabic('十五'), 15);
  assert.equal(hanNumeralToArabic('一百二十三'), 123);
  assert.equal(hanNumeralToArabic('两万'), 20000);
  assert.equal(hanNumeralToArabic('二零二六'), 2026);
  assert.equal(normalizeText('十五秒'), '15秒');
  assert.notEqual('十五秒', '15秒');
  assert.deepEqual(numbersIn('用了15秒和两百块'), ['15', '200']);
});

test('Chinese CER is character-level and proportional', () => {
  const reading = scoreSample({
    sample: sample('s1'),
    reference: reference('今天天气很好'),
    record: record('s1', '今天天气很号'),
    hotwords: [],
  });
  assert.equal(reading.status, 'evaluated');
  assert.equal(reading.cerEdits, 1);
  assert.equal(reading.referenceChars, 6);
  assert.ok(Math.abs(reading.cer - 1 / 6) < 1e-9);
});

test('English WER is word-level', () => {
  const reading = scoreSample({
    sample: sample('s1'),
    reference: reference('hello world foo'),
    record: record('s1', 'hello word foo'),
    hotwords: [],
  });
  assert.equal(reading.werEdits, 1);
  assert.equal(reading.referenceWords, 3);
  assert.ok(Math.abs(reading.wer - 1 / 3) < 1e-9);
});

test('identifier fidelity is verbatim: punctuation and case must survive', () => {
  const lost = scoreSample({
    sample: sample('s1'),
    reference: reference('修改 voice.service.ts 的 useVoiceInput', {
      identifiersVerbatim: ['voice.service.ts', 'useVoiceInput'],
    }),
    record: record('s1', '修改 voice service ts 的 usevoiceinput'),
    hotwords: [],
  });
  assert.equal(lost.identifier.rate, 0);
  assert.deepEqual(lost.identifier.missing.sort(), ['useVoiceInput', 'voice.service.ts']);
  assert.equal(lost.frozenIdentifiers.rate, 0);

  const kept = scoreSample({
    sample: sample('s1'),
    reference: reference('修改 voice.service.ts 的 useVoiceInput', {
      identifiersVerbatim: ['voice.service.ts', 'useVoiceInput'],
    }),
    record: record('s1', '修改 voice.service.ts 的 useVoiceInput'),
    hotwords: [],
  });
  assert.equal(kept.identifier.rate, 1);
  assert.equal(kept.frozenIdentifiers.rate, 1);
});

test('context echo separates an introduced hotword from a correct hit', () => {
  const reading = scoreSample({
    sample: sample('s1'),
    reference: reference('server 上的任务'),
    record: record('s1', 'server 上的任务 cloudpit'),
    hotwords: ['server', 'cloudpit'],
  });
  assert.deepEqual(reading.echo.hotwordHits, ['server']);
  assert.deepEqual(reading.echo.echoedHotwords, ['cloudpit']);
  assert.equal(reading.echo.contextEcho, true);
});

test('empty output is an evaluated reading, not not-evaluated', () => {
  const empty = scoreSample({
    sample: sample('s1'),
    reference: reference('你好世界'),
    record: record('s1', ''),
    hotwords: [],
  });
  assert.equal(empty.status, 'evaluated');
  assert.equal(empty.emptyOutput, true);
  assert.equal(empty.cer, 1);

  const hallucination = scoreSample({
    sample: sample('s2'),
    reference: reference(''),
    record: record('s2', '你好'),
    hotwords: [],
  });
  assert.equal(hallucination.noSpeechHallucination, true);
  assert.ok(hallucination.harmfulErrors >= 1);
});

test('degenerate repetition is counted as a harmful insertion, not as text', () => {
  const repeat = 'uh, '.repeat(400);
  const reading = scoreSample({
    sample: sample('s1'),
    reference: reference('请检查任务。'),
    record: record('s1', repeat),
    hotwords: [],
  });
  assert.equal(reading.excessiveInsertion, true);
  assert.ok(reading.harmfulErrors >= 1);
});

test('a not-evaluated record stays not-evaluated and never becomes 0', () => {
  const reading = scoreSample({
    sample: sample('s1'),
    reference: reference('你好世界'),
    record: record('s1', '', { status: 'not-evaluated', error: 'not-evaluated: weights missing' }),
    hotwords: [],
  });
  assert.equal(reading.status, 'not-evaluated');
  assert.equal(reading.cer, undefined);

  const aggregate = aggregateReadings([reading]);
  assert.equal(aggregate.evaluated, 0);
  assert.equal(aggregate.cer, null);
  assert.equal(aggregate.notEvaluated, 1);
});

test('missing arms are materialised as not-evaluated per sample, not as a 0 score', () => {
  const scores = scoring(
    [['s1', reference('你好')]],
    [record('s1', '你好')],
  );
  const tiers = Object.values(scores.arms).map((arm) => arm.tier);
  assert.deepEqual(new Set(tiers), new Set(['no-context', 'oracle-hotwords', 'project-index-hotwords']));
  const missing = Object.values(scores.arms).find((arm) => arm.tier === 'project-index-hotwords');
  assert.equal(missing.status, 'missing');
  assert.equal(missing.samples.length, 1);
  assert.equal(missing.samples[0].status, 'not-evaluated');
  assert.equal(missing.aggregate.cer, null);
  assert.equal(missing.gate.overall, 'not-evaluated');
});

test('PREREG thresholds are frozen and rule 1 is not widened', () => {
  assert.deepEqual(
    { ...THRESHOLDS },
    {
      cerWerAbsolute: 0.02,
      identifierAbsolute: -0.05,
      echoRateMax: 0.02,
      semanticAbsolute: -0.05,
      expectedSamples: 48,
    },
  );
  const words = Array.from({ length: 20 }, (_, index) => `w${index}`);
  const referenceText = words.join(' ');
  const changed = [...words.slice(0, -1), 'different'].join(' ');
  const fail = scoring([['s1', reference(referenceText)]], [record('s1', changed)]);
  const failRule = fail.arms['fake-model/no-context'].gate.rules.find((rule) => rule.id === 1);
  assert.equal(failRule.state, 'fail');

  const many = Array.from({ length: 300 }, (_, index) => `w${index}`);
  const almost = [...many.slice(0, -1), 'different'].join(' ');
  const pass = scoring([['s1', reference(many.join(' '))]], [record('s1', almost)]);
  const passRule = pass.arms['fake-model/no-context'].gate.rules.find((rule) => rule.id === 1);
  assert.equal(passRule.state, 'pass');
});

test('model-native arm labels map onto PREREG tiers', () => {
  assert.equal(canonicalTier('no-hotwords', {}), 'no-context');
  assert.equal(canonicalTier('hotwords', { hotwordsTier: 'oracle-hotwords' }, null), 'oracle-hotwords');
  assert.equal(canonicalTier('hotwords', {}, { hotwordsTier: 'project-index-hotwords' }), 'project-index-hotwords');
  assert.equal(canonicalTier('oracle-hotwords', {}), 'oracle-hotwords');
});

test('Wilson interval brackets the point estimate', () => {
  const interval = wilson(24, 48);
  assert.ok(interval.low < 0.5 && interval.high > 0.5);
  assert.equal(wilson(0, 0), null);
});

test('report puts per-sample tables before aggregates and carries the boundaries', () => {
  const scores = scoring(
    [['s1', reference('server 上的任务', { identifiersVerbatim: ['server'] })]],
    [record('s1', 'server 上的任务')],
    { contexts: { 'no-context': [], 'oracle-hotwords': ['cloudpit'], 'project-index-hotwords': ['task'] } },
  );
  const prereg = `corpusId: \`${CORPUS_ID}\`\n配对非劣 CER/WER 不高于基线 + 0.02；标识符不低于基线 − 0.05；回声 ≤ 2%。`;
  const report = renderReport(scores, prereg);
  assert.ok(report.indexOf('## 2. 逐样本读数') < report.indexOf('## 3. 聚合'));
  assert.match(report, /N=1/);
  assert.match(report, /CPU 延迟非生产代表/);
  assert.match(report, /CPU 延迟不代表生产/);
  assert.match(report, /不是独立人工逐字金标/);
  assert.match(report, /不声称重放了当时上下文/);
  assert.match(report, /relay 基线来自已记录输出/);
  assert.match(report, /oracle-hotwords/);
  assert.match(report, /s1/);
  assert.match(report, /p50/);
});

test('report refuses a PREREG whose thresholds were changed', () => {
  const scores = scoring([['s1', reference('你好')]], [record('s1', '你好')]);
  assert.throws(() => renderReport(scores, 'corpusId: `voice-corpus-0000000000000000` 没有门槛'), /frozen threshold/);
  assert.equal(assertPreregThresholds('x 0.02 y 0.05 z 2%', THRESHOLDS), true);
});

const AC531_CORPUS = 'voice-corpus-0c2e455b90e9b149';

function ac531Artifact(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    corpusId: AC531_CORPUS,
    thresholds: { ...AC531_THRESHOLDS },
    arms: Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [`fake-model/tier-${index}`, { status: 'evaluated', aggregate: { n: 48 } }]),
    ),
    ...overrides,
  };
}

/** AC-541 (Voxt validation) shared `scores.json` under `out/` shape: 36 arms, delta thresholds, corpus nested. */
function ac541Artifact() {
  return {
    schemaVersion: 1,
    nativeVoxt: false,
    portableAnalogue: true,
    corpus: { id: AC531_CORPUS, samples: 48 },
    thresholds: {
      cerDeltaMax: 0.02,
      identifierDeltaMin: -0.05,
      harmfulRateDeltaMax: 0.02,
      contentRecallMin: 0.8,
      hallucinationRateMax: 0.02,
      intentF1Min: 0.8,
      intentF1DeltaMin: -0.05,
      contextIdentifierGainMin: 0.05,
      expectedSamples: 48,
    },
    counts: { configs: 36, rows: 1728 },
    arms: Object.fromEntries(Array.from({ length: 36 }, (_, index) => [`voxt/config-${index}`, {}])),
  };
}

test('AC-531 scores artifact resolves to its own goal-066 path, not the shared `out/` scores.json', () => {
  assert.equal(SCORES_ARTIFACT_REL, 'out/goal-066/scores.json');
  assert.equal(SCORES_ARTIFACT, join(DATA_ROOT, SCORES_ARTIFACT_REL));
  assert.equal(scoresArtifactPath('/tmp/data-root'), join('/tmp/data-root', 'out', 'goal-066', 'scores.json'));
  assert.equal(scoresArtifactPath(), SCORES_ARTIFACT);
  assert.ok(!SCORES_ARTIFACT.endsWith(join('out', 'scores.json')));
});

test('a valid AC-531 artifact passes the identity assertion', () => {
  const scores = ac531Artifact();
  assert.equal(assertAc531Scores(scores), scores);
  assert.equal(Object.values(scores.arms).length, 15);
});

test('the AC-541 36-arm shape is rejected by name, before any arm counting', () => {
  const foreign = ac541Artifact();
  assert.equal(Object.values(foreign.arms).length, 36);
  assert.throws(
    () => assertAc531Scores(foreign),
    (error) => {
      assert.match(error.message, /not AC-531 scores artifact/);
      // Names the actual corpus and the threshold keys it actually carries.
      assert.match(error.message, new RegExp(AC531_CORPUS));
      assert.match(error.message, /cerDeltaMax/);
      assert.match(error.message, /identifierDeltaMin/);
      // The failure is identity, not the downstream "15 arms" count.
      assert.doesNotMatch(error.message, /expected 15 scored arms/);
      return true;
    },
  );
});

test('moved AC-531 thresholds are rejected even when the arm count is right', () => {
  const moved = ac531Artifact({ thresholds: { ...AC531_THRESHOLDS, echoRateMax: 0.2 } });
  assert.throws(() => assertAc531Scores(moved), /not AC-531 scores artifact: .*moved=\[echoRateMax\]/);
  const missingArmObject = ac531Artifact({ arms: undefined });
  assert.throws(() => assertAc531Scores(missingArmObject), /not AC-531 scores artifact: .*arms=/);
});

test('readAc531Scores reads a temp artifact and fail-closes on a foreign file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac531-artifact-'));
  try {
    const validPath = join(dir, 'goal-066-scores.json');
    const foreignPath = join(dir, 'shared-scores.json');
    writeFileSync(validPath, JSON.stringify(ac531Artifact()));
    writeFileSync(foreignPath, JSON.stringify(ac541Artifact()));

    const scores = readAc531Scores(validPath);
    assert.equal(scores.corpusId, AC531_CORPUS);
    assert.equal(Object.values(scores.arms).length, 15);
    assert.throws(() => readAc531Scores(foreignPath), /not AC-531 scores artifact.*cerDeltaMax/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report repro command points at the AC-531 goal-066 artifact', () => {
  const scores = scoring([['s1', reference('你好')]], [record('s1', '你好')]);
  const prereg = `corpusId: \`${CORPUS_ID}\`\n配对非劣 CER/WER 不高于基线 + 0.02；标识符不低于基线 − 0.05；回声 ≤ 2%。`;
  assert.match(renderReport(scores, prereg), /--scores .*out\/goal-066\/scores\.json/);
  assert.match(renderReport(scores, prereg, { scoresPath: '/tmp/explicit.json' }), /--scores \/tmp\/explicit\.json/);
});
