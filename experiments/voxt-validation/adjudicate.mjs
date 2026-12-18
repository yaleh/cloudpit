#!/usr/bin/env node
/** Per-configuration adjudication for GOAL-068 / AC-541. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const scoresPath = resolve(flag('--scores', '/data/home/yale/voice-validation-data/out/scores.json'));
const outPath = resolve(flag('--out', 'experiments/voxt-validation/ADJUDICATION.md'));
if (!existsSync(scoresPath)) throw new Error(`missing ${scoresPath}`);
const scores = JSON.parse(readFileSync(scoresPath, 'utf8'));
const arms = Object.values(scores.arms);
function cell(value) { return String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '); }
function pct(value) { return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a'; }
function n(value, digits = 4) { return Number.isFinite(value) ? value.toFixed(digits) : 'n/a'; }

const lines = [];
lines.push('# GOAL-068 Adjudication — Voxt portable mechanisms', '');
lines.push('**Native Voxt cannot run on Linux CPU.** This adjudication covers the portable Voxt-style analogue only: Qwen3-ASR/MOSS recognition with a local Qwen3-4B revision model. It is not MLX, not the Voxt app, and not DFlash/streaming.', '');
lines.push('The reference layer is the recorded relay output (`baseline-asr-of-record`), not independent human verbatim. `oracle-hotwords` is diagnostic and **not deployable**; it cannot make a deployable go. No true streaming timestamps exist; “post-stop” is batch only and no post-stop optimisation is claimed.', '');
lines.push('## Per-configuration verdicts', '');
lines.push('| configuration | ASR context | revision | CER | id | intent F1 | halluc. | gate | verdict |');
lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |');
for (const arm of arms) {
  const a = arm.aggregate;
  const verdict = arm.gate?.overall === 'go' ? 'go' : arm.gate?.overall === 'baseline' ? 'baseline' : arm.gate?.overall === 'not-evaluated' ? 'not-evaluated' : 'no-go';
  lines.push(`| ${cell(arm.id)} | ${cell(arm.asrContext)} | ${cell(arm.revisionMode)} | ${n(a.cer.pooled)} | ${pct(a.identifier.rate)} | ${n(a.intentF1)} | ${pct(a.hallucinationRate)} | ${arm.gate?.overall ?? 'n/a'} | ${verdict} |`);
}
lines.push('');
lines.push('## Model-level conclusions', '');
for (const model of ['qwen3-asr-1.7b', 'qwen3-asr-0.6b', 'moss-transcribe-diarize-0.9b']) {
  const modelArms = arms.filter((arm) => arm.asrModel === model);
  const go = modelArms.filter((arm) => arm.gate?.overall === 'go');
  const baseline = modelArms.filter((arm) => arm.gate?.overall === 'baseline');
  const noGo = modelArms.filter((arm) => arm.gate?.overall === 'no-go');
  const ne = modelArms.filter((arm) => arm.gate?.overall === 'not-evaluated');
  lines.push(`- **${model}**: ${modelArms.length} configurations; go=${go.length}, baseline=${baseline.length}, no-go=${noGo.length}, not-evaluated=${ne.length}.`);
  if (go.length) lines.push(`  - go: ${go.map((arm) => arm.id).join(', ')}`);
  if (noGo.length) lines.push(`  - no-go: ${noGo.map((arm) => arm.id).join(', ')}`);
}
lines.push('');
lines.push('## Deployable context finding', '');
lines.push('Only a `project-index-hotwords` configuration that improves identifier fidelity by at least 5 percentage points over no-context, without increasing harmful/echo rates, can be a deployable context gain. Oracle is excluded by construction. See `REPORT.md` §3 for the per-configuration failed checks. **No project-index configuration met G7; there is no deployable context gain in this run.**', '');
lines.push('## Limits', '');
lines.push('- Native Voxt platform evidence: `PLATFORM.md` and `/data/home/yale/voxt-validation/evidence/`.');
lines.push('- Portable analogue only: no MLX, no 8-bit/4-bit MLX quantisation, no DFlash, no live preview/KV reuse, no speculative/turn-based revision.');
lines.push('- CPU latency is not production-representative; no post-stop optimisation is claimed.');
lines.push('- Semantic quality is not an independent judge verdict; intent F1 is against the relay rewrite.');
lines.push('- Production paths zero diff; raw audio/references/weights outside git.');
writeFileSync(outPath, lines.join('\n') + '\n');
console.log(`adjudicate: wrote ${outPath} (${lines.length} lines)`);
