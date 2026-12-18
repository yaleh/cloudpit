/**
 * Deterministic metrics for the Voxt portable revision ablation.
 * No semantic judge is invented; intent F1 is against the relay rewrite.
 */
import { editDistance } from '../../../scripts/voice-phase0-report.mjs';
import { hasNegation, normalizeText, numbersIn, percentile, wordUnits } from '../../voice-model-validation/normalize.mjs';

export const FILLERS = ['嗯', '呃', '啊', '哦', '那个', '就是', '然后', '欸', '哎'];
export const THRESHOLDS = Object.freeze({
  cerDeltaMax: 0.02,
  identifierDeltaMin: -0.05,
  harmfulRateDeltaMax: 0.02,
  contentRecallMin: 0.8,
  hallucinationRateMax: 0.02,
  intentF1Min: 0.8,
  intentF1DeltaMin: -0.05,
  contextIdentifierGainMin: 0.05,
  expectedSamples: 48,
});

function tokenDistance(reference, hypothesis) {
  let previous = Array.from({ length: hypothesis.length + 1 }, (_, i) => i);
  let current = new Array(hypothesis.length + 1);
  for (let row = 1; row <= reference.length; row += 1) {
    current[0] = row;
    for (let column = 1; column <= hypothesis.length; column += 1) {
      const substitution = reference[row - 1] === hypothesis[column - 1] ? 0 : 1;
      current[column] = Math.min(previous[column] + 1, current[column - 1] + 1, previous[column - 1] + substitution);
    }
    [previous, current] = [current, previous];
  }
  return previous[hypothesis.length];
}

function multiset(tokens) {
  const map = new Map();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
}
function multisetIntersectionSize(left, right) {
  const a = multiset(left);
  const b = multiset(right);
  let total = 0;
  for (const [token, count] of a) total += Math.min(count, b.get(token) ?? 0);
  return total;
}
function f1(reference, output) {
  if (!reference.length || !output.length) return 0;
  const overlap = multisetIntersectionSize(reference, output);
  const precision = overlap / output.length;
  const recall = overlap / reference.length;
  return precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
}
function recall(reference, output) {
  if (!reference.length) return 1;
  return multisetIntersectionSize(reference, output) / reference.length;
}
function charUnits(text) {
  return [...normalizeText(text).replace(/[\p{P}\s]/gu, '')];
}
function fillerCount(text) {
  const normal = normalizeText(text);
  return FILLERS.reduce((total, filler) => total + (normal.split(filler).length - 1), 0);
}
function isDegenerate(text) {
  const tokens = wordUnits(text);
  const seen = new Map();
  for (let i = 0; i + 8 <= tokens.length; i += 1) {
    const key = tokens.slice(i, i + 8).join(' ');
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (seen.get(key) >= 6) return true;
  }
  return false;
}
function hanRatio(text) {
  const normal = normalizeText(text);
  const chars = [...normal].filter((ch) => /\p{Script=Han}/u.test(ch)).length;
  return chars / Math.max(1, [...normal.replace(/\s/g, '')].length);
}
function identifiersIn(text) {
  return normalizeText(text).match(/[A-Za-z][A-Za-z0-9_.-]*\d[A-Za-z0-9_.-]*|\b[A-Za-z]+(?:[._-][A-Za-z0-9]+)+\b/g) ?? [];
}

export function metricRow({ sample, reference, row, dictionary = [] }) {
  const text = row.text ?? '';
  const raw = row.rawAsrText ?? '';
  const ref = reference.verbatim ?? '';
  const intent = reference.intent ?? '';
  const refChars = charUnits(ref);
  const outChars = charUnits(text);
  const refWords = wordUnits(ref);
  const outWords = wordUnits(text);
  const intentWords = wordUnits(intent);
  const rawWords = wordUnits(raw);
  const cerEdits = editDistance(refChars.join(''), outChars.join(''));
  const werEdits = tokenDistance(refWords, outWords);
  const source = new Set([...rawWords, ...refWords, ...intentWords, ...dictionary.flatMap((word) => wordUnits(word))]);
  const hallucinated = outWords.filter((token) => !source.has(token));
  const refIdentifiers = reference.identifiersVerbatim ?? [];
  const survived = refIdentifiers.filter((identifier) => text.includes(identifier));
  const insertedIdentifiers = identifiersIn(text).filter((identifier) => !refIdentifiers.includes(identifier) && !raw.includes(identifier));
  const refNumbers = numbersIn(ref);
  const outNumbers = numbersIn(text);
  const droppedNumbers = refNumbers.filter((number) => !outNumbers.includes(number));
  const newNumbers = outNumbers.filter((number) => !refNumbers.includes(number) && !numbersIn(raw).includes(number));
  const negationDrop = hasNegation(ref) && !hasNegation(text);
  const empty = text.trim() === '' && ref.trim() !== '';
  const echoTerms = dictionary.filter((word) => text.includes(word) && !ref.includes(word));
  const langDrift = Math.abs(hanRatio(text) - hanRatio(ref)) > 0.3;
  const harmful = insertedIdentifiers.length + droppedNumbers.length + newNumbers.length + (negationDrop ? 1 : 0) + (empty ? 1 : 0) + (isDegenerate(text) ? 1 : 0) + (langDrift ? 1 : 0);
  const totalLatencyMs = Number.isFinite(row.totalLatencyMs) ? row.totalLatencyMs : (Number.isFinite(row.latencyMs) ? row.latencyMs : null);
  return {
    sampleId: sample.id,
    stratum: sample.stratum ?? null,
    status: row.status === 'ok' ? 'evaluated' : 'not-evaluated',
    error: row.error ?? null,
    refChars: refChars.length,
    refWords: refWords.length,
    cerEdits,
    werEdits,
    cer: refChars.length ? cerEdits / refChars.length : null,
    wer: refWords.length ? werEdits / refWords.length : null,
    identifier: { survived: survived.length, total: refIdentifiers.length, rate: refIdentifiers.length ? survived.length / refIdentifiers.length : null },
    harmful,
    echoTerms,
    echoRate: dictionary.length ? echoTerms.length / dictionary.length : 0,
    intentF1: f1(intentWords, outWords),
    contentRecall: recall(refWords, outWords),
    hallucinationRate: outWords.length ? hallucinated.length / outWords.length : 0,
    fillerRemoved: fillerCount(raw) - fillerCount(text),
    negationDrop,
    languageDrift: langDrift,
    asrLatencyMs: row.asrLatencyMs ?? null,
    revisionLatencyMs: row.revisionMode === 'raw' ? 0 : (row.latencyMs ?? null),
    totalLatencyMs,
    rtf: totalLatencyMs && sample.durationSec ? totalLatencyMs / (sample.durationSec * 1000) : null,
    peakRssKb: row.peakRssKb ?? null,
  };
}

export function aggregate(readings) {
  const evaluated = readings.filter((reading) => reading.status === 'evaluated');
  const nums = (key) => evaluated.map((reading) => reading[key]).filter(Number.isFinite).sort((a, b) => a - b);
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const mean = (values) => values.length ? sum(values) / values.length : null;
  const idSurvived = sum(evaluated.map((reading) => reading.identifier.survived));
  const idTotal = sum(evaluated.map((reading) => reading.identifier.total));
  const cerEdits = sum(evaluated.map((r) => r.cerEdits));
  const refChars = sum(evaluated.map((r) => r.refChars));
  const werEdits = sum(evaluated.map((r) => r.werEdits));
  const refWords = sum(evaluated.map((r) => r.refWords));
  return {
    n: readings.length,
    evaluated: evaluated.length,
    notEvaluated: readings.length - evaluated.length,
    cer: { pooled: refChars ? cerEdits / refChars : null, mean: mean(evaluated.map((r) => r.cer)) },
    wer: { pooled: refWords ? werEdits / refWords : null, mean: mean(evaluated.map((r) => r.wer)) },
    identifier: { survived: idSurvived, total: idTotal, rate: idTotal ? idSurvived / idTotal : null },
    harmful: { total: sum(evaluated.map((r) => r.harmful)), rate: evaluated.length ? sum(evaluated.map((r) => r.harmful)) / evaluated.length : null },
    echo: { rate: mean(evaluated.map((r) => r.echoRate)) },
    intentF1: mean(evaluated.map((r) => r.intentF1)),
    contentRecall: mean(evaluated.map((r) => r.contentRecall)),
    hallucinationRate: mean(evaluated.map((r) => r.hallucinationRate)),
    fillerRemoved: mean(evaluated.map((r) => r.fillerRemoved)),
    negationDrop: evaluated.filter((r) => r.negationDrop).length,
    languageDrift: evaluated.filter((r) => r.languageDrift).length,
    latency: {
      asr: { p50: percentile(nums('asrLatencyMs'), 0.5), p90: percentile(nums('asrLatencyMs'), 0.9) },
      revision: { p50: percentile(nums('revisionLatencyMs'), 0.5), p90: percentile(nums('revisionLatencyMs'), 0.9) },
      total: { p50: percentile(nums('totalLatencyMs'), 0.5), p90: percentile(nums('totalLatencyMs'), 0.9), p99: percentile(nums('totalLatencyMs'), 0.99) },
      rtf: { p50: percentile(nums('rtf'), 0.5), p90: percentile(nums('rtf'), 0.9) },
      peakRssKb: evaluated.length ? Math.max(...evaluated.map((r) => r.peakRssKb ?? 0)) : null,
    },
  };
}

export function gateConfig({ config, aggregate: agg, rawAggregate: raw, contextAggregate: contextAgg, thresholds = THRESHOLDS }) {
  if (!agg || agg.evaluated === 0) return { overall: 'not-evaluated', deployable: false, checks: [] };
  if (config.revisionMode === 'raw') return { overall: 'baseline', deployable: true, checks: [] };
  const checks = [];
  const add = (id, pass, reading) => checks.push({ id, pass, reading });
  add('G1-cer-non-inferiority', agg.cer.pooled - raw.cer.pooled <= thresholds.cerDeltaMax, agg.cer.pooled - raw.cer.pooled);
  add('G2-identifier', agg.identifier.rate - raw.identifier.rate >= thresholds.identifierDeltaMin, agg.identifier.rate - raw.identifier.rate);
  add('G3-harmful', agg.harmful.rate - raw.harmful.rate <= thresholds.harmfulRateDeltaMax, agg.harmful.rate - raw.harmful.rate);
  add('G4-content-recall', agg.contentRecall >= thresholds.contentRecallMin, agg.contentRecall);
  add('G5-hallucination', agg.hallucinationRate <= thresholds.hallucinationRateMax, agg.hallucinationRate);
  add('G6-intent-f1', agg.intentF1 >= thresholds.intentF1Min && agg.intentF1 - raw.intentF1 >= thresholds.intentF1DeltaMin, agg.intentF1);
  const deployable = config.revisionMode !== 'oracle' && config.asrContext !== 'oracle-hotwords';
  let contextGain = null;
  if (config.revisionMode === 'project-index' && config.asrContext === 'project-index-hotwords' && contextAgg) {
    contextGain = agg.identifier.rate - contextAgg.identifier.rate;
    add('G7-context-gain', contextGain >= thresholds.contextIdentifierGainMin && agg.harmful.rate <= contextAgg.harmful.rate && agg.echo.rate <= contextAgg.echo.rate, contextGain);
  }
  const overall = deployable && checks.every((check) => check.pass) ? 'go' : 'no-go';
  return { overall, deployable, contextGain, checks };
}
