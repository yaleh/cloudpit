#!/usr/bin/env node
/** Generate REPORT.md for the Voxt portable ablation. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const scoresPath = resolve(flag('--scores', '/data/home/yale/voice-validation-data/out/scores.json'));
const outPath = resolve(flag('--out', 'experiments/voxt-validation/REPORT.md'));
if (!existsSync(scoresPath)) throw new Error(`missing ${scoresPath}`);
const scores = JSON.parse(readFileSync(scoresPath, 'utf8'));
const arms = Object.values(scores.arms);

function n(value, digits = 4) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
}
function pct(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a';
}
function cell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
function statusIcon(status) {
  return status === 'evaluated' ? '✅' : status === 'partial' ? '◐' : status === 'not-evaluated' ? '❌' : '·';
}

const lines = [];
lines.push('# Voxt portable mechanism validation — REPORT', '');
lines.push('**Native Voxt is not runnable on Linux CPU.** This report evaluates a portable Voxt-style analogue: Qwen3-ASR/MOSS recognition + local Qwen3-4B revision. It is not MLX, not the Voxt app, and not DFlash/streaming.', '');
lines.push(`Corpus \`${scores.corpus.id}\`, N=${scores.corpus.samples}, 36 configurations. Generated from \`${scoresPath}\`.`, '');
lines.push('## 1. What this can and cannot decide', '');
lines.push('- The reference layer is the recorded relay ASR output (`verbatim`), not an independent human verbatim gold. CER/WER/identifier readings are paired against relay-as-reference.', '');
lines.push('- `oracle-hotwords` is selected from references and is **not deployable**. `project-index-hotwords` uses git/tasks/goals/branches and is the deployable approximation.', '');
lines.push('- The revision model is Qwen3-4B-Instruct-2507 Q4_K_M on llama.cpp CPU. It is not Voxt’s local LLM stack and no semantic judge is independent.', '');
lines.push('- There are no true streaming timestamps. “post-stop” below is **batch latency after the full audio is available**; this report does not claim post-stop optimisation.', '');
lines.push('- CPU latency is not production-representative; it is reported separately and is not a go threshold.', '');
lines.push('## 2. Aggregate readings', '');
lines.push('| configuration | status | CER pooled | WER pooled | identifier | harmful | echo | intent F1 | content recall | halluc. | p50/p90 ms | RTF p50/p90 | gate |');
lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
for (const arm of arms) {
  const a = arm.aggregate;
  lines.push(`| ${cell(arm.id)} | ${statusIcon(arm.status)} ${arm.status} | ${n(a.cer.pooled)} | ${n(a.wer.pooled)} | ${pct(a.identifier.rate)} (${a.identifier.survived}/${a.identifier.total}) | ${a.harmful.total} | ${pct(a.echo.rate)} | ${n(a.intentF1)} | ${n(a.contentRecall)} | ${pct(a.hallucinationRate)} | ${n(a.latency.total.p50, 0)}/${n(a.latency.total.p90, 0)} | ${n(a.latency.rtf.p50, 2)}/${n(a.latency.rtf.p90, 2)} | ${arm.gate?.overall ?? 'n/a'} |`);
}
lines.push('');
lines.push('## 3. Go/no-go by configuration', '');
lines.push('| configuration | deployable | gate | failed checks |');
lines.push('| --- | --- | --- | --- |');
for (const arm of arms) {
  const failed = (arm.gate?.checks ?? []).filter((check) => !check.pass).map((check) => check.id).join(', ') || '—';
  lines.push(`| ${cell(arm.id)} | ${arm.gate?.deployable ? 'yes' : 'no (oracle diagnostic)'} | ${arm.gate?.overall ?? 'n/a'} | ${cell(failed)} |`);
}
lines.push('');
lines.push('## 4. Per-sample readings', '');
for (const arm of arms) {
  lines.push(`### ${arm.id}`, '');
  lines.push('| sampleId | status | CER | WER | id | harmful | intent F1 | content recall | halluc. | total ms |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const reading of arm.samples) {
    lines.push(`| ${reading.sampleId} | ${reading.status} | ${n(reading.cer)} | ${n(reading.wer)} | ${reading.identifier.survived}/${reading.identifier.total} | ${reading.harmful} | ${n(reading.intentF1)} | ${n(reading.contentRecall)} | ${pct(reading.hallucinationRate)} | ${reading.totalLatencyMs ?? 'n/a'} |`);
  }
  lines.push('');
}
lines.push('## 5. Latency and CPU resources', '');
lines.push('| configuration | ASR p50/p90 ms | revision p50/p90 ms | total p50/p90/p99 ms | RTF p50/p90 | peak RSS MB |');
lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const arm of arms) {
  const l = arm.aggregate.latency;
  lines.push(`| ${cell(arm.id)} | ${n(l.asr.p50, 0)}/${n(l.asr.p90, 0)} | ${n(l.revision.p50, 0)}/${n(l.revision.p90, 0)} | ${n(l.total.p50, 0)}/${n(l.total.p90, 0)}/${n(l.total.p99, 0)} | ${n(l.rtf.p50, 2)}/${n(l.rtf.p90, 2)} | ${l.peakRssKb ? (l.peakRssKb / 1024).toFixed(0) : 'n/a'} |`);
}
lines.push('');
lines.push('CPU latency non-production: all latency/RSS readings are local CPU, not production-representative. No true streaming timestamps exist; “post-stop” is batch only. No post-stop optimisation is claimed.', '');
lines.push('## 6. not-evaluated', '');
const ne = arms.flatMap((arm) => arm.samples.filter((reading) => reading.status !== 'evaluated').map((reading) => `${arm.id}/${reading.sampleId}: ${reading.error ?? 'not-evaluated'}`));
lines.push(ne.length ? ne.map((item) => `- ${item}`).join('\n') : '- None. All 36 × 48 readings evaluated.', '');
lines.push('## 7. Limits', '');
lines.push('- Native Voxt (macOS/Apple silicon/MLX) cannot run on this Linux CPU host; see `PLATFORM.md` and `/data/home/yale/voxt-validation/evidence/`.', '');
lines.push('- The portable analogue does not reproduce Voxt’s 8-bit/4-bit MLX quantisation, DFlash, live preview, KV reuse, speculative revision or turn-based revision.', '');
lines.push('- relay `verbatim` is baseline-asr-of-record, not independent human gold; semantic quality is not an independent judge verdict.', '');
lines.push('- Oracle is diagnostic only; no oracle arm can make a deployable go.', '');
lines.push('- No production path (`server/`, `src/`, `shared/`, `package.json`) was modified; audio/weights/references stay outside git.', '');
writeFileSync(outPath, lines.join('\n') + '\n');
console.log(`report: wrote ${outPath} (${lines.length} lines)`);
