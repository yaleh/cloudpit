#!/usr/bin/env node
/**
 * AC-541 / GOAL-068 criterion. Read-only. Asserts the frozen inputs, 36x48
 * portable revision outputs, context probe, report/adjudication, task graph,
 * and production boundary.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildConfigs, loadContexts } from './lib/revision.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
function fail(message) { console.error(`check-goal: FAIL ${message}`); process.exit(1); }
function ok(message) { console.log(`check-goal: ok ${message}`); }
function readJson(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) { fail(`${path} is not readable JSON: ${error.message}`); } }
function readJsonl(path) {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line.trim()).map((line, index) => {
    try { return JSON.parse(line); } catch (error) { fail(`${path}:${index + 1} is not JSON: ${error.message}`); }
  });
}
function git(argsIn, cwd) { return execFileSync('git', argsIn, { cwd, encoding: 'utf8' }).trim(); }
function frontmatter(path) {
  const text = readFileSync(path, 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) fail(`${path} has no frontmatter`);
  const fields = {};
  let current = null;
  for (const line of match[1].split('\n')) {
    const key = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (key) { current = key[1]; fields[current] = key[2]; continue; }
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && current) { if (!Array.isArray(fields[current])) fields[current] = []; fields[current].push(item[1]); }
  }
  return fields;
}

const repoRoot = resolve('.');
const preregPath = resolve(flag('--prereg', 'experiments/voxt-validation/PREREG.md'));
const reportPath = resolve(flag('--report', 'experiments/voxt-validation/REPORT.md'));
const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const manifestPath = resolve(flag('--manifest', 'experiments/voice-model-validation/manifest/voice-corpus.json'));
const revisionPath = resolve(flag('--revision', join(dataRoot, 'out', 'REVISION-final.jsonl')));
const probePath = join(dataRoot, 'out', 'context-probe.jsonl');
const scoresPath = join(dataRoot, 'out', 'scores.json');
const runPath = join(dataRoot, 'out', 'REVISION-final.run.json');
const adjudicationPath = join(dirname(reportPath), 'ADJUDICATION.md');

for (const path of [preregPath, reportPath, adjudicationPath, manifestPath, revisionPath, probePath, scoresPath, runPath]) {
  if (!existsSync(path)) fail(`missing required file ${path}`);
}
ok('PREREG, REPORT, ADJUDICATION, scores, revision JSONL, context probe and run metadata exist');

const manifest = readJson(manifestPath);
const sampleIds = new Set(manifest.samples.map((sample) => sample.id));
if (sampleIds.size !== 48) fail(`expected 48 samples, got ${sampleIds.size}`);
const configs = buildConfigs();
if (configs.length !== 36) fail(`expected 36 configs, got ${configs.length}`);
const configIds = new Set(configs.map((config) => config.id));
const rows = readJsonl(revisionPath);
if (rows.length !== 36 * 48) fail(`expected 1728 revision rows, got ${rows.length}`);
const byConfig = new Map();
for (const row of rows) {
  if (!configIds.has(row.arm)) fail(`unknown config ${row.arm}`);
  if (!sampleIds.has(row.sampleId)) fail(`unknown sample ${row.sampleId}`);
  for (const key of ['asrModel', 'asrContext', 'revisionMode', 'asrRevision', 'revisionModelSha256', 'promptVersion', 'arm', 'status']) {
    if (!(key in row)) fail(`${row.arm}/${row.sampleId} missing ${key}`);
  }
  if (!('latencyMs' in row) || !('peakRssKb' in row)) fail(`${row.arm}/${row.sampleId} missing latency/RSS`);
  if (row.status !== 'ok' && !row.error) fail(`${row.arm}/${row.sampleId} not-evaluated without reason`);
  const bucket = byConfig.get(row.arm) ?? new Set();
  bucket.add(row.sampleId);
  byConfig.set(row.arm, bucket);
}
for (const config of configs) {
  const bucket = byConfig.get(config.id);
  if (!bucket || bucket.size !== 48) fail(`${config.id} has ${bucket?.size ?? 0}/48 samples`);
}
ok('36 configurations x 48 samples present with revision/prompt/arm/latency/RSS fields');

const preregCommit = Number(git(['log', '-1', '--format=%ct', '--', preregPath], repoRoot));
if (!Number.isFinite(preregCommit) || preregCommit <= 0) fail('PREREG has no git commit time');
const earliestOutput = Math.min(statSync(revisionPath).mtimeMs, statSync(probePath).mtimeMs);
if (preregCommit * 1000 >= earliestOutput) fail(`PREREG commit ${preregCommit}s is not before earliest output ${new Date(earliestOutput).toISOString()}`);
ok('PREREG freeze predates all new revision/context outputs');

const scores = readJson(scoresPath);
const expectedThresholds = {
  cerDeltaMax: 0.02, identifierDeltaMin: -0.05, harmfulRateDeltaMax: 0.02, contentRecallMin: 0.8,
  hallucinationRateMax: 0.02, intentF1Min: 0.8, intentF1DeltaMin: -0.05, contextIdentifierGainMin: 0.05,
  expectedSamples: 48,
};
for (const [key, value] of Object.entries(expectedThresholds)) {
  if (scores.thresholds?.[key] !== value) fail(`threshold ${key} moved: ${scores.thresholds?.[key]} != ${value}`);
}
ok('PREREG thresholds are unchanged');
if (Object.keys(scores.arms ?? {}).length !== 36) fail(`expected 36 scored arms, got ${Object.keys(scores.arms ?? {}).length}`);

const report = readFileSync(reportPath, 'utf8');
const adjudication = readFileSync(adjudicationPath, 'utf8');
for (const token of ['native Voxt', 'Linux CPU', 'portable', 'oracle', 'not deployable', 'post-stop', 'no true streaming', 'qwen3-asr-1.7b', 'qwen3-asr-0.6b', 'moss-transcribe-diarize-0.9b']) {
  if (!report.toLowerCase().includes(token.toLowerCase())) fail(`REPORT.md missing '${token}'`);
  if (!adjudication.toLowerCase().includes(token.toLowerCase())) fail(`ADJUDICATION.md missing '${token}'`);
}
ok('REPORT/ADJUDICATION carry native/portable boundary, oracle, post-stop and all three models');

const run = readJson(runPath);
if (run.nativeVoxt !== false || run.portableAnalogue !== true) fail('run metadata does not mark portable analogue');
if (!/batch-only/.test(run.postStop) || run.streaming !== false) fail('run metadata claims streaming/post-stop optimization');
if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(run.llamaCpp?.baseUrl ?? '')) fail('revision server was not loopback-only');
ok('run metadata marks batch-only, no streaming, loopback-only revision server');

const probe = readJsonl(probePath);
if (probe.length !== 4 * 3) fail(`expected 12 context-probe rows, got ${probe.length}`);
const contexts = loadContexts(dataRoot);
const projectTerms = contexts['project-index-hotwords'];
const oracleTerms = contexts['oracle-hotwords'];
for (const sample of manifest.samples.slice(0, 4)) {
  const sampleRows = probe.filter((row) => row.sampleId === sample.id);
  if (sampleRows.length !== 3) fail(`probe ${sample.id} has ${sampleRows.length} tiers`);
  const no = sampleRows.find((row) => row.tier === 'no-context');
  const project = sampleRows.find((row) => row.tier === 'project-index-hotwords');
  const oracle = sampleRows.find((row) => row.tier === 'oracle-hotwords');
  if (!no || !project || !oracle) fail(`probe ${sample.id} missing tiers`);
  if (projectTerms.some((term) => no.systemText.includes(term))) fail(`no-context probe ${sample.id} contains project hotwords`);
  if (!projectTerms.every((term) => project.systemText.includes(term))) fail(`project probe ${sample.id} missing hotwords`);
  if (!oracleTerms.every((term) => oracle.systemText.includes(term))) fail(`oracle probe ${sample.id} missing hotwords`);
}
ok('ASR context probe proves hotwords enter the Qwen3-ASR system context');

const taskDir = join(repoRoot, 'tasks');
const taskEdges = {
  'gap-voxt-platform-audit': [],
  'gap-voxt-prereg-corpus': ['gap-voxt-platform-audit'],
  'gap-voxt-portable-harness': ['gap-voxt-prereg-corpus'],
  'gap-voxt-cpu-run': ['gap-voxt-portable-harness'],
  'gap-voxt-scoring-report': ['gap-voxt-cpu-run'],
};
for (const [id, expectedDeps] of Object.entries(taskEdges)) {
  const path = join(taskDir, `${id}.md`);
  if (!existsSync(path)) fail(`missing task ${path}`);
  const fields = frontmatter(path);
  if (fields.status !== 'done') fail(`${id} is ${fields.status}, not done`);
  const actual = Array.isArray(fields.depends_on) ? fields.depends_on : [];
  if (actual.slice().sort().join(',') !== expectedDeps.slice().sort().join(',')) fail(`${id} deps ${JSON.stringify(actual)}`);
}
ok('five tasks are done with platform-audit -> prereg -> harness -> cpu-run -> scoring edges');

const productionDiff = git(['diff', '--name-only', 'develop', '--', 'server', 'src', 'shared', 'package.json'], repoRoot);
if (productionDiff !== '') fail(`production paths changed:\n${productionDiff}`);
const media = git(['diff', '--name-only', 'develop', '--', '*.wav', '*.mp3', '*.gguf', '*.safetensors', '*.bin'], repoRoot);
if (media !== '') fail(`audio/model weights added: ${media}`);
ok('production paths zero diff; no audio/model weights added');

console.log('check-goal: PASS');
