#!/usr/bin/env node
/**
 * GOAL-066 / AC-531 exit reading. Read-only: checks the frozen inputs, the scored arms,
 * the report/adjudication and the production-path boundary. It does not score or write.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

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

const repoRoot = resolve('.');
const preregPath = resolve(flag('--prereg', 'experiments/voice-model-validation/PREREG.md'));
const reportPath = resolve(flag('--report', 'experiments/voice-model-validation/REPORT.md'));
const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const inputDir = join(dataRoot, 'out-final');
const scoresPath = join(dataRoot, 'out', 'scores.json');
const adjudicationPath = join(dirname(reportPath), 'ADJUDICATION.md');

for (const path of [preregPath, reportPath, adjudicationPath, scoresPath]) {
  if (!existsSync(path)) fail(`missing required file ${path}`);
}
ok('PREREG, REPORT, ADJUDICATION and scores.json exist');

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

const preregCommit = Number(git(['log', '-1', '--format=%ct', '--', preregPath], repoRoot));
if (!Number.isFinite(preregCommit) || preregCommit <= 0) fail('PREREG has no git commit time');
const earliestOutput = Math.min(...outputs.map((name) => statSync(join(inputDir, name)).mtimeMs));
if (preregCommit * 1000 >= earliestOutput) fail(`PREREG commit ${preregCommit}s is not before earliest output ${new Date(earliestOutput).toISOString()}`);
ok('PREREG freeze predates every final model output');

const scores = readJson(scoresPath);
const arms = Object.values(scores.arms ?? {});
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

const productionDiff = git(['diff', '--name-only', 'develop', '--', 'server', 'src', 'shared', 'package.json'], repoRoot);
if (productionDiff !== '') fail(`production paths changed:\n${productionDiff}`);
ok('production paths have no diff against develop');

// Compare against develop rather than `git ls-files`: this repository already tracks
// pre-existing audio fixtures used by other experiments. What this goal must not do is ADD
// audio or model weights, so the reading is the diff, not the absolute tracked set.
const addedMedia = git(['diff', '--name-only', 'develop', '--', '*.wav', '*.mp3', '*.gguf', '*.safetensors', '*.bin'], repoRoot);
if (addedMedia !== '') fail(`audio/model weights added in this tree: ${addedMedia}`);
ok('no audio or model weights added relative to develop');

console.log('check-goal: PASS');
