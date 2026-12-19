#!/usr/bin/env node
/**
 * Unified scorer for the frozen voice-model-validation corpus.
 *
 * Reads the three model harnesses' JSONL (plus the second LFM3 variant) and the frozen
 * references, and produces one `scores.json` with per-sample readings FIRST and aggregates
 * after. It does not decide go/no-go: `gap-voice-validation-go-no-go` reads this file and
 * applies PREREG §4 itself.
 *
 * Reused instruments (read-only, not copied):
 *   - `scripts/voice-phase0-report.mjs#editDistance` — the character-distance primitive;
 *   - `src/shared/identifierFidelity.ts#identifierFidelity` — identifier survival, case-sensitive,
 *     because CER's normal form is structurally blind to `voice.service.ts` vs `voice service ts`.
 *
 * `verbatim` is the relay's baseline ASR of record. It is a paired relative reference, NOT an
 * independent human gold standard. A model score is therefore "agreement with the recorded relay
 * output", and the baseline's own distance is 0 by construction.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { editDistance } from '../../scripts/voice-phase0-report.mjs';
import { findIdentifiers, identifierFidelity } from '../../src/shared/identifierFidelity.ts';

import { SCORES_ARTIFACT } from './artifact.mjs';

import {
  cerUnits,
  hasNegation,
  loose,
  normalizeText,
  numbersIn,
  percentile,
  wordUnits,
} from './normalize.mjs';

/** PREREG §3/§4 thresholds, frozen. The report cross-checks these against PREREG.md text. */
export const THRESHOLDS = Object.freeze({
  cerWerAbsolute: 0.02,
  identifierAbsolute: -0.05,
  echoRateMax: 0.02,
  semanticAbsolute: -0.05,
  expectedSamples: 48,
});

export const CANONICAL_TIERS = Object.freeze(['no-context', 'oracle-hotwords', 'project-index-hotwords']);
const TIER_ORDER = new Map([...CANONICAL_TIERS, 'unknown-hotwords'].map((tier, index) => [tier, index]));
const EMPTY_REFERENCE_MAX_UNITS = 3;

const tierOrder = (tier) => TIER_ORDER.get(tier) ?? 99;

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function modelIdOf(record) {
  return record.modelId ?? record.model ?? 'unknown';
}

/** Model-native arm label -> PREREG tier. Model-native labels stay visible in the report. */
export function canonicalTier(arm, record = {}, runMeta = null) {
  if (CANONICAL_TIERS.includes(arm)) return arm;
  if (arm === 'no-hotwords') return 'no-context';
  if (arm === 'hotwords') {
    return (
      record.hotwordsTier ??
      runMeta?.hotwordsTier ??
      runMeta?.promptTiers?.hotwords?.tier ??
      'unknown-hotwords'
    );
  }
  return arm || 'unknown-arm';
}

export function textOf(record) {
  if (typeof record.text === 'string') return record.text;
  if (typeof record.normalizedText === 'string') return record.normalizedText;
  if (typeof record.rawText === 'string') return record.rawText;
  return '';
}

function metadataOf(file, record, runMeta) {
  return {
    file,
    modelFamily: record.modelFamily ?? runMeta?.model?.family ?? null,
    modelRevision: record.modelRevision ?? record.revision ?? runMeta?.model?.revision ?? null,
    modelSha256: record.modelSha256 ?? null,
    quant: record.quant ?? runMeta?.model?.quant ?? null,
    promptVersion: record.promptVersion ?? runMeta?.promptVersion ?? null,
  };
}

/** Token-level Levenshtein for WER (the phase-0 primitive is string-level, i.e. CER). */
export function tokenDistance(reference, hypothesis) {
  const left = reference;
  const right = hypothesis;
  let previous = new Array(right.length + 1);
  let current = new Array(right.length + 1);
  for (let column = 0; column <= right.length; column += 1) previous[column] = column;
  for (let row = 1; row <= left.length; row += 1) {
    current[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + substitution);
    }
    [previous, current] = [current, previous];
  }
  return previous[right.length];
}

function multisetMissing(wanted, got) {
  const pool = new Map();
  for (const value of got) pool.set(value, (pool.get(value) ?? 0) + 1);
  const missing = [];
  for (const value of wanted) {
    const count = pool.get(value) ?? 0;
    if (count > 0) pool.set(value, count - 1);
    else missing.push(value);
  }
  return missing;
}

function instructionEcho(promptText, hypothesis) {
  if (!promptText) return false;
  const hay = loose(hypothesis);
  return normalizeText(promptText)
    .split(/[。.；;\n]/)
    .map((sentence) => loose(sentence))
    .some((sentence) => sentence.length >= 8 && hay.includes(sentence));
}

/**
 * One record against one frozen reference.
 *
 * `status` is `evaluated` only for a harness status of `ok`/`noSpeech`; every other status is
 * `not-evaluated` and contributes no distance (PREREG §6: not-evaluated is not a 0 score).
 */
export function scoreSample({ sample, reference, record, hotwords = [], promptText = null }) {
  const base = {
    sampleId: sample.id,
    stratum: sample.stratum ?? null,
    tags: sample.tags ?? [],
    durationSec: sample.durationSec ?? null,
    modelStatus: record.status ?? null,
  };
  if (record.status !== 'ok' && record.status !== 'noSpeech') {
    return {
      ...base,
      status: 'not-evaluated',
      reason: record.error ?? `not-evaluated: harness status ${record.status ?? 'missing'}`,
      text: null,
    };
  }

  const referenceText = reference?.verbatim ?? '';
  const text = textOf(record);
  const refChars = cerUnits(referenceText);
  const hypChars = cerUnits(text);
  const refWords = wordUnits(referenceText);
  const hypWords = wordUnits(text);

  const cerEdits = editDistance(refChars.join(''), hypChars.join(''));
  const werEdits = tokenDistance(refWords, hypWords);
  const cer = refChars.length > 0 ? cerEdits / refChars.length : hypChars.length > 0 ? 1 : 0;
  const wer = refWords.length > 0 ? werEdits / refWords.length : hypWords.length > 0 ? 1 : 0;

  const identifier = identifierFidelity(referenceText, text);
  const frozenIds = Array.isArray(reference?.identifiersVerbatim) ? reference.identifiersVerbatim : [];
  const compactHypothesis = String(text).replace(/\s+/g, '');
  const frozenMissing = frozenIds.filter((id) => !compactHypothesis.includes(String(id)));
  const frozen = {
    total: frozenIds.length,
    survived: frozenIds.length - frozenMissing.length,
    rate: frozenIds.length ? (frozenIds.length - frozenMissing.length) / frozenIds.length : null,
    missing: frozenMissing,
  };

  const referenceIdentifiers = findIdentifiers(referenceText).map((id) => id.toLowerCase());
  const referenceIdentifierSet = new Set(referenceIdentifiers);
  const invented = [
    ...new Set(findIdentifiers(text).filter((id) => !referenceIdentifierSet.has(id.toLowerCase()))),
  ];
  const missingNumbers = multisetMissing(numbersIn(referenceText), numbersIn(text));
  const negationLost = hasNegation(referenceText) && !hasNegation(text);
  const noSpeechHallucination = refChars.length <= EMPTY_REFERENCE_MAX_UNITS && hypChars.length > 0;
  // Degenerate repetition ("uh, uh, uh ..." for 4k characters) is a spurious insertion, not a
  // transcription. The floor keeps ordinary short-reference expansion from being counted.
  const excessiveInsertion = hypChars.length > Math.max(4 * refChars.length, 200) && hypChars.length > refChars.length;

  const referenceLoose = loose(referenceText);
  const hypothesisLoose = loose(text);
  const hotwordHits = hotwords.filter((word) => {
    const key = loose(word);
    return key !== '' && referenceLoose.includes(key) && hypothesisLoose.includes(key);
  });
  const echoedHotwords = hotwords.filter((word) => {
    const key = loose(word);
    return key !== '' && !referenceLoose.includes(key) && hypothesisLoose.includes(key);
  });
  const echoOfInstructions = instructionEcho(promptText, text);

  const peakRssRaw = Number.isFinite(record.peakRss) ? record.peakRss : null;
  return {
    ...base,
    status: 'evaluated',
    text,
    emptyOutput: hypChars.length === 0,
    referenceChars: refChars.length,
    hypothesisChars: hypChars.length,
    referenceWords: refWords.length,
    hypothesisWords: hypWords.length,
    cerEdits,
    werEdits,
    cer,
    wer,
    identifier,
    frozenIdentifiers: frozen,
    inventedIdentifiers: invented,
    missingNumbers,
    negationLost,
    noSpeechHallucination,
    excessiveInsertion,
    harmfulErrors:
      invented.length +
      missingNumbers.length +
      (negationLost ? 1 : 0) +
      (noSpeechHallucination ? 1 : 0) +
      (excessiveInsertion ? 1 : 0),
    echo: {
      hotwordsInArm: hotwords.length,
      hotwordHits,
      echoedHotwords,
      instructionEcho: echoOfInstructions,
      contextEcho: echoedHotwords.length > 0 || echoOfInstructions,
    },
    latencyMs: Number.isFinite(record.latencyMs) ? record.latencyMs : null,
    peakRssRaw,
    peakRssMB: peakRssRaw === null ? null : Math.round(peakRssRaw >= 1e6 ? peakRssRaw / 1048576 : peakRssRaw),
  };
}

export function wilson(successes, total, z = 1.96) {
  if (!total) return null;
  const p = successes / total;
  const denominator = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) / denominator;
  return { p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

const round = (value, digits = 4) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

export function aggregateReadings(readings) {
  const evaluated = readings.filter((reading) => reading.status === 'evaluated');
  const base = {
    n: readings.length,
    evaluated: evaluated.length,
    notEvaluated: readings.length - evaluated.length,
  };
  if (evaluated.length === 0) {
    return {
      ...base,
      cer: null,
      wer: null,
      identifier: null,
      frozenIdentifiers: null,
      harmful: null,
      echo: null,
      latencyMs: null,
      peakRssMB: null,
      emptyOutputs: 0,
      semantic: { status: 'not-evaluated', reason: 'no evaluated sample for this arm' },
    };
  }
  const referenceChars = evaluated.reduce((sum, reading) => sum + reading.referenceChars, 0);
  const referenceWords = evaluated.reduce((sum, reading) => sum + reading.referenceWords, 0);
  const identifierTotal = evaluated.reduce((sum, reading) => sum + reading.identifier.total, 0);
  const identifierSurvived = evaluated.reduce((sum, reading) => sum + reading.identifier.survived, 0);
  const frozenTotal = evaluated.reduce((sum, reading) => sum + reading.frozenIdentifiers.total, 0);
  const frozenSurvived = evaluated.reduce((sum, reading) => sum + reading.frozenIdentifiers.survived, 0);
  const withEcho = evaluated.filter((reading) => reading.echo.contextEcho).length;
  const withHarmful = evaluated.filter((reading) => reading.harmfulErrors > 0).length;
  const hallucinationSamples = evaluated.filter((reading) => reading.noSpeechHallucination).length;
  const latencies = evaluated
    .map((reading) => reading.latencyMs)
    .filter((value) => typeof value === 'number')
    .sort((a, b) => a - b);
  const rss = evaluated.map((reading) => reading.peakRssMB).filter((value) => typeof value === 'number');

  return {
    ...base,
    cer: {
      pooled: round(evaluated.reduce((sum, reading) => sum + reading.cerEdits, 0) / Math.max(1, referenceChars)),
      mean: round(evaluated.reduce((sum, reading) => sum + reading.cer, 0) / evaluated.length),
    },
    wer: {
      pooled: round(evaluated.reduce((sum, reading) => sum + reading.werEdits, 0) / Math.max(1, referenceWords)),
      mean: round(evaluated.reduce((sum, reading) => sum + reading.wer, 0) / evaluated.length),
    },
    identifier: {
      total: identifierTotal,
      survived: identifierSurvived,
      rate: identifierTotal ? round(identifierSurvived / identifierTotal) : null,
      ci95: wilson(identifierSurvived, identifierTotal),
    },
    frozenIdentifiers: {
      total: frozenTotal,
      survived: frozenSurvived,
      rate: frozenTotal ? round(frozenSurvived / frozenTotal) : null,
      ci95: wilson(frozenSurvived, frozenTotal),
    },
    harmful: {
      total: evaluated.reduce((sum, reading) => sum + reading.harmfulErrors, 0),
      samplesWithHarmful: withHarmful,
      rate: round(withHarmful / evaluated.length),
      inventedIdentifiers: evaluated.reduce((sum, reading) => sum + reading.inventedIdentifiers.length, 0),
      missingNumbers: evaluated.reduce((sum, reading) => sum + reading.missingNumbers.length, 0),
      negationLost: evaluated.filter((reading) => reading.negationLost).length,
      noSpeechHallucination: hallucinationSamples,
      noSpeechHallucinationRate: round(hallucinationSamples / evaluated.length),
      excessiveInsertion: evaluated.filter((reading) => reading.excessiveInsertion).length,
    },
    echo: {
      samplesWithEcho: withEcho,
      rate: round(withEcho / evaluated.length),
      ci95: wilson(withEcho, evaluated.length),
      echoedHotwords: evaluated.reduce((sum, reading) => sum + reading.echo.echoedHotwords.length, 0),
      hotwordHits: evaluated.reduce((sum, reading) => sum + reading.echo.hotwordHits.length, 0),
    },
    latencyMs: {
      n: latencies.length,
      p50: percentile(latencies, 0.5),
      p90: percentile(latencies, 0.9),
      min: latencies.length ? latencies[0] : null,
      max: latencies.length ? latencies[latencies.length - 1] : null,
    },
    peakRssMB: rss.length ? Math.max(...rss) : null,
    emptyOutputs: evaluated.filter((reading) => reading.emptyOutput).length,
    semantic: {
      status: 'not-evaluated',
      reason:
        'PREREG §3 requires a fixed judge model with a recorded revision; this environment has no fixed judge configured, so the semantic axis is not evaluated (not 0).',
    },
  };
}

function rule(id, name, state, reading, threshold) {
  return { id, name, state, reading, threshold };
}

const NOT_EVALUATED_RULES = () => [
  rule(1, 'paired non-inferiority (CER/WER <= baseline + 0.02)', 'not-evaluated', null, THRESHOLDS.cerWerAbsolute),
  rule(2, 'identifier fidelity >= baseline - 0.05; invented identifiers <= baseline', 'not-evaluated', null, THRESHOLDS.identifierAbsolute),
  rule(3, 'harmful errors <= baseline', 'not-evaluated', null, 0),
  rule(4, 'no-context echo/fabrication <= 2%; hotwords only with a gain', 'not-evaluated', null, THRESHOLDS.echoRateMax),
  rule(5, 'semantic ok+half >= baseline - 0.05', 'not-evaluated', null, THRESHOLDS.semanticAbsolute),
  rule(6, 'reproducible: 48 rows x arms with revision/quant/prompt/arm/latency', 'not-evaluated', null, THRESHOLDS.expectedSamples),
];

/** Apply PREREG §4 to one arm. `baseline` is the relay's recorded output (distance 0 by construction). */
export function gateArm(arm, sibling = null) {
  if (arm.status !== 'evaluated' && arm.status !== 'partial') {
    return { overall: 'not-evaluated', baseline: 'relay-recorded-output', rules: NOT_EVALUATED_RULES() };
  }
  const aggregate = arm.aggregate;
  const rules = [];
  rules.push(
    rule(
      1,
      'paired non-inferiority (CER/WER <= baseline + 0.02)',
      aggregate.cer.pooled <= THRESHOLDS.cerWerAbsolute && aggregate.wer.pooled <= THRESHOLDS.cerWerAbsolute
        ? 'pass'
        : 'fail',
      { cer: aggregate.cer.pooled, wer: aggregate.wer.pooled, baselineCer: 0, baselineWer: 0 },
      THRESHOLDS.cerWerAbsolute,
    ),
  );
  if (aggregate.identifier.total === 0) {
    rules.push(rule(2, 'identifier fidelity', 'not-evaluated', { reason: 'no identifier in the reference corpus' }, THRESHOLDS.identifierAbsolute));
  } else {
    rules.push(
      rule(
        2,
        'identifier fidelity >= baseline - 0.05; invented identifiers <= baseline',
        aggregate.identifier.rate >= 1 + THRESHOLDS.identifierAbsolute && aggregate.harmful.inventedIdentifiers === 0
          ? 'pass'
          : 'fail',
        { rate: aggregate.identifier.rate, baseline: 1, invented: aggregate.harmful.inventedIdentifiers, baselineInvented: 0 },
        THRESHOLDS.identifierAbsolute,
      ),
    );
  }
  rules.push(
    rule(3, 'harmful errors <= baseline', aggregate.harmful.total <= 0 ? 'pass' : 'fail', { total: aggregate.harmful.total, baseline: 0 }, 0),
  );
  if (arm.tier === 'no-context') {
    const state =
      aggregate.echo.rate <= THRESHOLDS.echoRateMax && aggregate.harmful.noSpeechHallucinationRate <= THRESHOLDS.echoRateMax
        ? 'pass'
        : 'fail';
    rules.push(
      rule(4, 'no-context echo/fabrication <= 2%', state, {
        echoRate: aggregate.echo.rate,
        hallucinationRate: aggregate.harmful.noSpeechHallucinationRate,
      }, THRESHOLDS.echoRateMax),
    );
  } else if (arm.tier === 'oracle-hotwords' || arm.tier === 'project-index-hotwords') {
    if (!sibling || sibling.aggregate?.identifier === null) {
      rules.push(rule(4, 'hotwords gain (identifier up, harmful not up)', 'not-evaluated', { reason: 'no evaluated no-context sibling' }, null));
    } else {
      const gain =
        aggregate.identifier.rate > sibling.aggregate.identifier.rate &&
        aggregate.harmful.total <= sibling.aggregate.harmful.total;
      rules.push(
        rule(4, 'hotwords gain (identifier up, harmful not up)', gain ? 'pass' : 'fail', {
          identifierRate: aggregate.identifier.rate,
          noContextIdentifierRate: sibling.aggregate.identifier.rate,
          harmful: aggregate.harmful.total,
          noContextHarmful: sibling.aggregate.harmful.total,
        }, null),
      );
    }
  } else {
    rules.push(rule(4, 'context gain', 'not-evaluated', { reason: `tier ${arm.tier} has no PREREG rule` }, null));
  }
  rules.push(
    rule(5, 'semantic ok+half >= baseline - 0.05', 'not-evaluated', {
      reason: aggregate.semantic.reason,
      baseline: 1,
    }, THRESHOLDS.semanticAbsolute),
  );
  const reproducible =
    aggregate.n === THRESHOLDS.expectedSamples &&
    arm.metadata.modelRevision !== null &&
    arm.metadata.promptVersion !== null &&
    arm.samples.every(
      (reading) =>
        reading.status !== 'evaluated' || (reading.latencyMs !== null && reading.peakRssMB !== null),
    );
  rules.push(
    rule(6, 'reproducible: 48 rows x arms with revision/quant/prompt/arm/latency', aggregate.notEvaluated > 0 ? 'not-evaluated' : reproducible ? 'pass' : 'fail', {
      rows: aggregate.n,
      notEvaluated: aggregate.notEvaluated,
      revision: arm.metadata.modelRevision,
      quant: arm.metadata.quant,
      promptVersion: arm.metadata.promptVersion,
    }, THRESHOLDS.expectedSamples),
  );
  const overall = rules.some((item) => item.state === 'fail')
    ? 'no-go'
    : rules.some((item) => item.state === 'not-evaluated')
      ? 'not-evaluated'
      : 'go';
  return { overall, baseline: 'relay-recorded-output', rules };
}

export function discoverInputFiles(inputsDir) {
  return readdirSync(inputsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => entry.name)
    .sort();
}

export function loadInputs(inputsDir) {
  const files = discoverInputFiles(inputsDir);
  if (files.length === 0) throw new Error(`no *.jsonl model output under ${inputsDir}`);
  const items = [];
  for (const file of files) {
    const path = join(inputsDir, file);
    const runPath = `${path}.run.json`;
    const runMeta = existsSync(runPath) ? readJson(runPath) : null;
    const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '');
    lines.forEach((line, index) => {
      let record;
      try {
        record = JSON.parse(line);
      } catch (error) {
        throw new Error(`${file}:${index + 1} is not JSON: ${error.message}`);
      }
      items.push({ file, line: index + 1, meta: runMeta, record });
    });
  }
  return { files, items };
}

export function loadContexts(dir) {
  const contexts = {};
  for (const tier of CANONICAL_TIERS) {
    const path = join(dir, `${tier}.json`);
    contexts[tier] = existsSync(path) ? (readJson(path).hotwords ?? []) : [];
  }
  return contexts;
}

function groupInputs(items) {
  const groups = new Map();
  for (const item of items) {
    const modelId = modelIdOf(item.record);
    const tier = canonicalTier(item.record.arm, item.record, item.meta);
    const key = `${modelId}/${tier}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        modelId,
        tier,
        nativeArms: new Set(),
        items: [],
        metadata: metadataOf(item.file, item.record, item.meta),
      });
    }
    const group = groups.get(key);
    group.nativeArms.add(item.record.arm ?? 'unknown');
    group.items.push(item);
  }
  return groups;
}

function notEvaluatedReading(sample, reason) {
  return {
    sampleId: sample.id,
    stratum: sample.stratum ?? null,
    tags: sample.tags ?? [],
    durationSec: sample.durationSec ?? null,
    status: 'not-evaluated',
    reason,
    text: null,
  };
}

function buildArm(group, samples, references, contexts, { missing = false, reason = null } = {}) {
  const nativeArms = group ? [...group.nativeArms].sort() : [];
  const modelId = group?.modelId ?? 'unknown';
  const tier = group?.tier ?? 'unknown';
  const metadata = group?.metadata ?? {
    file: null,
    modelFamily: null,
    modelRevision: null,
    modelSha256: null,
    quant: null,
    promptVersion: null,
  };
  const hotwords = contexts[tier] ?? [];
  let samplesOut;
  if (missing) {
    samplesOut = samples.map((sample) => notEvaluatedReading(sample, reason));
  } else {
    samplesOut = samples.map((sample) => {
      const item = group.items.find((candidate) => candidate.record.sampleId === sample.id);
      if (!item) return notEvaluatedReading(sample, 'not-evaluated: no record for this sample');
      return scoreSample({
        sample,
        reference: references[sample.id],
        record: item.record,
        hotwords,
        promptText: item.record.promptText ?? null,
      });
    });
  }
  const aggregate = aggregateReadings(samplesOut);
  const status = missing
    ? 'missing'
    : aggregate.evaluated === 0
      ? 'not-evaluated'
      : aggregate.notEvaluated > 0
        ? 'partial'
        : 'evaluated';
  const reasons = [
    ...new Set(
      samplesOut
        .filter((reading) => reading.status === 'not-evaluated')
        .map((reading) => reading.reason)
        .filter(Boolean),
    ),
  ];
  return {
    key: `${modelId}/${tier}`,
    modelId,
    tier,
    nativeArms,
    status,
    reason: reason ?? (reasons.length ? reasons[0] : null),
    metadata,
    aggregate,
    samples: samplesOut,
    contextGain: null,
    gate: null,
  };
}

export function buildScores({
  manifest,
  references,
  items,
  contexts = {},
  inputsDir = '',
  files = [],
  manifestPath = '',
  referencesPath = '',
  thresholds = THRESHOLDS,
}) {
  if (!Array.isArray(manifest?.samples) || manifest.samples.length === 0) {
    throw new Error('manifest.samples is empty');
  }
  const entries = references?.entries;
  if (!entries || typeof entries !== 'object') throw new Error('references.entries is missing');
  const sampleIds = new Set(manifest.samples.map((sample) => sample.id));
  for (const sample of manifest.samples) {
    if (!entries[sample.id]) throw new Error(`references.entries is missing the frozen sample ${sample.id}`);
  }
  for (const item of items) {
    if (!sampleIds.has(item.record.sampleId)) {
      throw new Error(`${item.file}:${item.line} has sampleId ${item.record.sampleId} outside the frozen manifest`);
    }
  }

  const groups = groupInputs(items);
  for (const group of groups.values()) {
    const seen = new Set();
    for (const item of group.items) {
      if (seen.has(item.record.sampleId)) {
        throw new Error(`${group.key} has more than one record for sample ${item.record.sampleId}`);
      }
      seen.add(item.record.sampleId);
    }
  }
  const byModel = new Map();
  for (const group of groups.values()) {
    if (!byModel.has(group.modelId)) byModel.set(group.modelId, new Map());
    byModel.get(group.modelId).set(group.tier, group);
  }
  const models = [...byModel.keys()].sort();
  const arms = [];
  for (const modelId of models) {
    const tiers = byModel.get(modelId);
    const present = new Set(tiers.keys());
    for (const group of tiers.values()) arms.push(buildArm(group, manifest.samples, entries, contexts));
    for (const tier of CANONICAL_TIERS) {
      if (present.has(tier)) continue;
      arms.push(
        buildArm(null, manifest.samples, entries, contexts, {
          missing: true,
          reason: `not-evaluated: no records for PREREG tier ${tier} from this model harness`,
        }),
      );
      arms[arms.length - 1].modelId = modelId;
      arms[arms.length - 1].key = `${modelId}/${tier}`;
      arms[arms.length - 1].tier = tier;
      arms[arms.length - 1].metadata = {
        ...arms[arms.length - 1].metadata,
        modelRevision: tiers.values().next().value?.metadata.modelRevision ?? null,
        modelFamily: tiers.values().next().value?.metadata.modelFamily ?? null,
        promptVersion: tiers.values().next().value?.metadata.promptVersion ?? null,
      };
    }
  }
  arms.sort((left, right) => left.modelId.localeCompare(right.modelId) || tierOrder(left.tier) - tierOrder(right.tier));

  for (const arm of arms) {
    const sibling = arms.find(
      (candidate) => candidate.modelId === arm.modelId && candidate.tier === 'no-context' && candidate !== arm,
    );
    if (arm.tier !== 'no-context' && sibling && arm.aggregate.evaluated > 0 && sibling.aggregate.evaluated > 0) {
      const paired = arm.samples.filter(
        (reading) =>
          reading.status === 'evaluated' &&
          sibling.samples.some((other) => other.sampleId === reading.sampleId && other.status === 'evaluated'),
      );
      const meanCerDelta =
        paired.length === 0
          ? null
          : round(
              paired.reduce((sum, reading) => {
                const other = sibling.samples.find((candidate) => candidate.sampleId === reading.sampleId);
                return sum + (reading.cer - other.cer);
              }, 0) / paired.length,
            );
      arm.contextGain = {
        pairedSamples: paired.length,
        meanCerDelta,
        pooledCerDelta:
          arm.aggregate.cer.pooled !== null && sibling.aggregate.cer.pooled !== null
            ? round(arm.aggregate.cer.pooled - sibling.aggregate.cer.pooled)
            : null,
        identifierRateDelta:
          arm.aggregate.identifier.rate !== null && sibling.aggregate.identifier.rate !== null
            ? round(arm.aggregate.identifier.rate - sibling.aggregate.identifier.rate)
            : null,
        harmfulDelta: arm.aggregate.harmful.total - sibling.aggregate.harmful.total,
        echoRate: arm.aggregate.echo.rate,
        verdict:
          arm.aggregate.identifier.rate > sibling.aggregate.identifier.rate &&
          arm.aggregate.harmful.total <= sibling.aggregate.harmful.total
            ? 'gain'
            : 'no-gain',
      };
    }
    arm.gate = gateArm(arm, arms.find((candidate) => candidate.modelId === arm.modelId && candidate.tier === 'no-context'));
    arm.thresholds = thresholds;
  }

  const counts = {
    arms: arms.length,
    evaluated: arms.filter((arm) => arm.status === 'evaluated').length,
    partial: arms.filter((arm) => arm.status === 'partial').length,
    notEvaluated: arms.filter((arm) => arm.status === 'not-evaluated').length,
    missing: arms.filter((arm) => arm.status === 'missing').length,
  };

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    corpusId: manifest.corpusId ?? null,
    inputs: { dir: inputsDir, files },
    manifest: manifestPath,
    references: referencesPath,
    samples: { expected: manifest.samples.length, ...counts },
    contexts: Object.fromEntries(CANONICAL_TIERS.map((tier) => [tier, (contexts[tier] ?? []).length])),
    referenceAudit: {
      secondPassSamples: references.secondPass?.sampleIds?.length ?? null,
      secondPassMethod: references.secondPass?.method ?? null,
      flaggedForHuman: Object.values(entries)
        .filter((entry) => entry.secondPass?.flaggedForHuman === true)
        .map((entry) => entry.sampleId),
      note: references.note ?? null,
    },
    thresholds,
    baseline: {
      kind: 'relay-recorded-output',
      source: 'references.entries[].verbatim (baseline-asr-of-record, qwen3.8-omni-flash)',
      isIndependentGold: false,
      cer: 0,
      wer: 0,
      identifierFidelity: 1,
      harmfulErrors: 0,
      note:
        'The baseline is the reference text itself, so its CER/WER are 0 by construction. Candidate readings are paired agreement with the recorded relay output, not accuracy against an independent transcription.',
    },
    notes: {
      referenceKind:
        'verbatim = baseline ASR of record from the relay; this window has no independent human verbatim gold standard.',
      intentKind: 'intent = relay rewrite (finalText), semantic intent only, not a verbatim reference.',
      contextKind:
        'oracle-hotwords is a diagnostic upper bound extracted from the reference and is not deployable; project-index-hotwords was reconstructed from git/tasks/goals at freeze time; the recent voice-data did not save the live context, so no run replays the original context.',
      relayBaseline: 'relay output is read from references.json; no audio was re-sent to any service.',
      latency:
        'CPU/local latency and peak RSS are not production representatives and are not a go/no-go threshold.',
      semantic:
        'PREREG §3 requires a fixed judge model with a recorded revision; no fixed judge is configured in this environment, so semantic verdicts are not-evaluated rather than 0.',
      harmful:
        'mechanical proxy = invented identifiers + lost numbers + lost negation + no-speech hallucination + excessive insertion (degenerate repetition); it is not the fixed judge.',
      echo:
        'a hotword found in the output but absent from the reference; a hotword found in both is a correct hit, not echo.',
      thresholdScope: 'gate readings here are PREREG §4 readings; the go/no-go decision belongs to gap-voice-validation-go-no-go.',
    },
    arms: Object.fromEntries(arms.map((arm) => [arm.key, arm])),
    models: models.map((modelId) => {
      const own = arms.filter((arm) => arm.modelId === modelId);
      return {
        modelId,
        family: own.find((arm) => arm.metadata.modelFamily !== null)?.metadata.modelFamily ?? null,
        revision: own.find((arm) => arm.metadata.modelRevision !== null)?.metadata.modelRevision ?? null,
        quant: own.find((arm) => arm.metadata.quant !== null)?.metadata.quant ?? null,
        tiers: own.map((arm) => ({ tier: arm.tier, status: arm.status, gate: arm.gate.overall })),
      };
    }),
  };
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!flag.startsWith('--')) throw new Error(`unexpected argument ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    values[flag.slice(2)] = value;
    index += 1;
  }
  return values;
}

export function main(argv) {
  const args = parseArgs(argv);
  for (const required of ['manifest', 'inputs', 'references']) {
    if (!args[required]) throw new Error(`--${required} is required`);
  }
  const manifestPath = resolve(args.manifest);
  const referencesPath = resolve(args.references);
  const inputsDir = resolve(args.inputs);
  const contextsDir = resolve(args.contexts ?? join(dirname(referencesPath), 'contexts'));
  const manifest = readJson(manifestPath);
  const references = readJson(referencesPath);
  const { files, items } = loadInputs(inputsDir);
  const contexts = loadContexts(contextsDir);
  const scores = buildScores({
    manifest,
    references,
    items,
    contexts,
    inputsDir,
    files,
    manifestPath,
    referencesPath,
  });
  // AC-531 owns `<DATA_ROOT>/out/goal-066/scores.json`; the shared `scores.json` under `out/` belongs to AC-541.
  const outPath = resolve(args.out ?? SCORES_ARTIFACT);
  mkdirSync(dirname(outPath), { recursive: true, mode: 0o700 });
  writeFileSync(outPath, `${JSON.stringify(scores, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync keeps an existing file's mode; the artifact must stay 0600 even on re-run.
  chmodSync(outPath, 0o600);
  process.stdout.write(
    `score: wrote ${outPath} — arms=${scores.samples.arms} evaluated=${scores.samples.evaluated} ` +
      `partial=${scores.samples.partial} not-evaluated=${scores.samples.notEvaluated} missing=${scores.samples.missing}\n`,
  );
  return scores;
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (entry !== '' && import.meta.url === entry) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`score: FAIL ${error.message}\n`);
    process.exitCode = 1;
  }
}
