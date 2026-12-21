#!/usr/bin/env node
/**
 * GOAL-066 / AC-531 exit reading. Read-only: checks the frozen inputs, the scored arms,
 * the report/adjudication and the production-path boundary. It does not score or write.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { DATA_ROOT, readAc531Scores, scoresArtifactPath } from './artifact.mjs';
import { MEDIA_PATHSPECS, PRODUCTION_PATHS, classifyBoundary, readBoundary } from './production-boundary.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
function fail(message) {
  console.error(`check-goal: FAIL ${message}`);
  process.exit(1);
}
function ok(message) { console.log(`check-goal: ok ${message}`); }
function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) {
    fail(`${path} is not readable JSON: ${error.message}`);
  }
}
function git(argsIn, cwd) {
  return execFileSync('git', argsIn, { cwd, encoding: 'utf8' }).trim();
}
function readJsonl(path) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, index) => {
      try { return JSON.parse(line); } catch (error) {
        fail(`${path}:${index + 1} is not JSON: ${error.message}`);
      }
    });
}
function frontmatter(path) {
  const text = readFileSync(path, 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) fail(`${path} has no frontmatter`);
  const fields = {};
  let current = null;
  for (const line of match[1].split('\n')) {
    const key = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (key) {
      current = key[1];
      fields[current] = key[2];
      continue;
    }
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && current) {
      if (!Array.isArray(fields[current])) fields[current] = [];
      fields[current].push(item[1].replace(/^["']|["']$/g, ''));
    }
  }
  return fields;
}

const repoRoot = resolve('.');
const preregPath = resolve(flag('--prereg', 'experiments/voice-model-validation/PREREG.md'));
const reportPath = resolve(flag('--report', 'experiments/voice-model-validation/REPORT.md'));
const dataRoot = flag('--data-root', DATA_ROOT);
const manifestPath = resolve(flag('--manifest', 'experiments/voice-model-validation/manifest/voice-corpus.json'));
const inputDir = join(dataRoot, 'out-final');
// AC-531 独占产物；默认 <DATA_ROOT>/out/goal-066/scores.json。AC-541 写在 `out/` 根下的 scores.json 不在读取面。
const scoresPath = resolve(flag('--scores', scoresArtifactPath(dataRoot)));
const adjudicationPath = join(dirname(reportPath), 'ADJUDICATION.md');

for (const path of [preregPath, reportPath, adjudicationPath, manifestPath, scoresPath]) {
  if (!existsSync(path)) fail(`missing required file ${path}`);
}
ok('PREREG, REPORT, ADJUDICATION and the AC-531 scores artifact exist');

const outputs = [
  'lfm3.jsonl', 'lfm3-project-index.jsonl',
  'lfm3-audio.jsonl', 'lfm3-audio-project-index.jsonl',
  'qwen3-asr.jsonl', 'qwen3-asr-project-index.jsonl',
  'moss.jsonl', 'moss-project-index.jsonl',
];
for (const name of outputs) {
  const path = join(inputDir, name);
  if (!existsSync(path)) fail(`missing final model output ${path}`);
}
ok(`all ${outputs.length} final model JSONL files exist`);

const corpus = readJson(manifestPath);
const sampleIds = new Set((corpus.samples ?? []).map((sample) => sample.id));
if (sampleIds.size !== 48) fail(`expected 48 manifest samples, got ${sampleIds.size}`);
for (const sample of corpus.samples) {
  const audioPath = join(dataRoot, sample.audio);
  if (!existsSync(audioPath)) fail(`manifest audio is missing: ${audioPath}`);
  const digest = createHash('sha256').update(readFileSync(audioPath)).digest('hex');
  if (digest !== sample.sha256) fail(`manifest hash mismatch for ${sample.id}: ${digest} != ${sample.sha256}`);
}
ok('48 manifest audio hashes recompute from the external data root');

for (const name of outputs) {
  const rows = readJsonl(join(inputDir, name));
  if (rows.length % 48 !== 0) fail(`${name} has ${rows.length} rows, not a multiple of 48`);
  const seen = new Set();
  const sampleSeen = new Set();
  for (const row of rows) {
    if (!sampleIds.has(row.sampleId)) fail(`${name} has unknown sampleId ${row.sampleId}`);
    sampleSeen.add(row.sampleId);
    const rowKey = `${row.modelId ?? row.model}/${row.sampleId}/${row.arm}`;
    if (seen.has(rowKey)) fail(`${name} duplicates ${rowKey}`);
    seen.add(rowKey);
    if (!row.arm) fail(`${name} row ${row.sampleId} has no arm`);
    if (!row.promptVersion) fail(`${name} row ${row.sampleId}/${row.arm} has no promptVersion`);
    if (!('latencyMs' in row) || !('peakRss' in row)) fail(`${name} row ${row.sampleId}/${row.arm} lacks latencyMs/peakRss`);
    if (!row.modelRevision && !row.revision) fail(`${name} row ${row.sampleId}/${row.arm} lacks modelRevision/revision`);
    if (!('quant' in row) && !Array.isArray(row.weights)) fail(`${name} row ${row.sampleId}/${row.arm} lacks quant/weights`);
  }
  for (const id of sampleIds) {
    if (!sampleSeen.has(id)) fail(`${name} misses sample ${id}`);
  }
}
ok('all model JSONL rows cover the 48 samples and carry revision, promptVersion, arm and latency/memory readings');

const taskDir = join(repoRoot, 'tasks');
const taskEdges = {
  'gap-voice-validation-corpus-prereg': [],
  'gap-voice-validation-lfm3': ['gap-voice-validation-corpus-prereg'],
  'gap-voice-validation-qwen3-asr': ['gap-voice-validation-corpus-prereg'],
  'gap-voice-validation-moss': ['gap-voice-validation-corpus-prereg'],
  'gap-voice-validation-scoring': ['gap-voice-validation-lfm3', 'gap-voice-validation-qwen3-asr', 'gap-voice-validation-moss'],
  'gap-voice-validation-go-no-go': ['gap-voice-validation-scoring'],
};
for (const [id, expectedDeps] of Object.entries(taskEdges)) {
  const path = join(taskDir, `${id}.md`);
  if (!existsSync(path)) fail(`missing task file ${path}`);
  const fields = frontmatter(path);
  if (fields.status !== 'done') fail(`${id} is ${fields.status}, not done`);
  const actualDeps = Array.isArray(fields.depends_on) ? fields.depends_on : [];
  if (actualDeps.slice().sort().join(',') !== expectedDeps.slice().sort().join(',')) {
    fail(`${id} depends_on ${JSON.stringify(actualDeps)} != ${JSON.stringify(expectedDeps)}`);
  }
}
ok('six tasks are done with the corpus -> models -> scoring -> go/no-go dependency edges');

const preregCommit = Number(git(['log', '-1', '--format=%ct', '--', preregPath], repoRoot));
if (!Number.isFinite(preregCommit) || preregCommit <= 0) fail('PREREG has no git commit time');
const earliestOutput = Math.min(...outputs.map((name) => statSync(join(inputDir, name)).mtimeMs));
if (preregCommit * 1000 >= earliestOutput) fail(`PREREG commit ${preregCommit}s is not before earliest output ${new Date(earliestOutput).toISOString()}`);
ok('PREREG freeze predates every final model output');

// Identity first: a foreign artifact (e.g. AC-541's 36-arm file under `out/`) must fail with its
// own named reason, never as "expected 15 scored arms, got 36".
let scores;
try {
  scores = readAc531Scores(scoresPath);
} catch (error) {
  fail(error.message);
}
ok('scores artifact identifies as AC-531 (corpus, thresholds shape, arms object)');

const arms = Object.values(scores.arms);
if (arms.length !== 15) fail(`expected 15 scored arms, got ${arms.length}`);
if (!arms.every((arm) => arm.status === 'evaluated')) fail('not every arm is evaluated');
if (!arms.every((arm) => arm.aggregate?.n === 48)) fail('not every arm has N=48');
ok('15/15 arms evaluated with N=48');

const expectedThresholds = {
  cerWerAbsolute: 0.02,
  identifierAbsolute: -0.05,
  echoRateMax: 0.02,
  semanticAbsolute: -0.05,
  expectedSamples: 48,
};
for (const [key, value] of Object.entries(expectedThresholds)) {
  if (scores.thresholds?.[key] !== value) fail(`threshold ${key} moved: ${scores.thresholds?.[key]} != ${value}`);
}
ok('PREREG thresholds are unchanged');

const report = readFileSync(reportPath, 'utf8');
const adjudication = readFileSync(adjudicationPath, 'utf8');
for (const token of ['go', 'no-go', 'not-evaluated', 'lfm3', 'qwen3-asr', 'moss']) {
  if (!report.includes(token)) fail(`REPORT.md is missing '${token}'`);
  if (!adjudication.includes(token)) fail(`ADJUDICATION.md is missing '${token}'`);
}
ok('REPORT and ADJUDICATION carry every model and verdict vocabulary');

for (const token of ['CER', 'WER', '标识符', '有害', '语义', '回声', 'p50', 'p90', 'CPU 延迟不代表生产']) {
  if (!report.includes(token)) fail(`REPORT.md is missing the metric/disclaimer '${token}'`);
}
ok('REPORT carries per-sample/aggregate metrics and the CPU non-production disclaimer');

// The boundary is read in two surfaces. The COMMITTED surface (`develop..HEAD`) is the
// real gate: a committed production-path or media change fails with a named reason. The
// UNCOMMITTED surface (working tree + untracked files) is disclosure only — a shared
// checkout can be dirtied by a concurrent session's work-in-progress, which is not this
// goal's work and must not turn the criterion red.
function disclosureSuffix(disclosure) {
  return disclosure ? `; uncommitted changes outside this goal: ${disclosure}` : '';
}

let productionDisclosure;
let mediaDisclosure;
try {
  const productionBoundary = readBoundary({
    cwd: repoRoot,
    baseRef: 'develop',
    pathspecs: PRODUCTION_PATHS,
    label: 'production paths',
  });
  productionDisclosure = classifyBoundary({ ...productionBoundary, label: 'production paths' });

  const mediaBoundary = readBoundary({
    cwd: repoRoot,
    baseRef: 'develop',
    pathspecs: MEDIA_PATHSPECS,
    label: 'audio or model weights',
  });
  mediaDisclosure = classifyBoundary({ ...mediaBoundary, label: 'audio or model weights' });
} catch (error) {
  fail(error.message);
}

ok(`production paths have no committed diff against develop${disclosureSuffix(productionDisclosure)}`);
ok(`no audio or model weights added on committed history relative to develop${disclosureSuffix(mediaDisclosure)}`);

console.log('check-goal: PASS');
