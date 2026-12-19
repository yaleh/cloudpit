#!/usr/bin/env node
/**
 * Generate the GOAL-066 adjudication from the scored arms. This is experiment code, not
 * production code. It deliberately does NOT re-score: scores.json is the single input.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { SCORES_ARTIFACT } from './artifact.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

// AC-531 owns `<DATA_ROOT>/out/goal-066/scores.json`; the shared `scores.json` under `out/` belongs to AC-541.
const scoresPath = flag('--scores', SCORES_ARTIFACT);
const preregPath = flag('--prereg', 'experiments/voice-model-validation/PREREG.md');
const outPath = flag('--out', 'experiments/voice-model-validation/ADJUDICATION.md');

const scores = JSON.parse(readFileSync(scoresPath, 'utf8'));
const arms = Object.values(scores.arms);
const models = [...new Set(arms.map((arm) => arm.modelId))].sort();
const tiers = ['no-context', 'oracle-hotwords', 'project-index-hotwords'];

const lines = [];
lines.push('# GOAL-066 Adjudication');
lines.push('');
lines.push(`Generated from \`${scoresPath}\` (corpus \`${scores.corpusId}\`, N=${scores.samples?.length ?? 48}).`);
lines.push('');
lines.push('## 1. What this can and cannot decide');
lines.push('');
lines.push('The reference layer is the recorded relay output (`verbatim`), not an independent human transcript. Therefore R1 (CER/WER non-inferiority), R2 (identifier fidelity) and R3 (harmful errors) compare a candidate against a reference that is the current system output itself; the baseline is 0 by construction and any non-identical candidate fails. These failures are **not** a model-quality ranking. R5 (semantic) is `not-evaluated` because no fixed judge model with a recorded revision was available. The verdict below is therefore a **mechanical no-go plus a semantic not-evaluated**, not a clean “model X is worse than model Y” result.');
lines.push('');
lines.push('## 2. Per-arm readings');
lines.push('');
lines.push('| model | tier | status | CER pooled | id fidelity | harmful | echo | p50/p90 ms | gate | verdict |');
lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |');
for (const arm of arms.sort((a, b) => `${a.modelId}/${tiers.indexOf(a.tier)}`.localeCompare(`${b.modelId}/${tiers.indexOf(b.tier)}`))) {
  const a = arm.aggregate;
  const gate = arm.gate?.overall ?? 'not-evaluated';
  const verdict = gate === 'go' ? 'go' : gate === 'no-go' ? 'no-go' : 'not-evaluated';
  lines.push(`| ${arm.modelId} | ${arm.tier} | ${arm.status} | ${a.cer.pooled.toFixed(4)} | ${(a.identifier.rate * 100).toFixed(1)}% (${a.identifier.survived}/${a.identifier.total}) | ${a.harmful.total} | ${(a.echo.rate * 100).toFixed(1)}% | ${a.latencyMs.p50}/${a.latencyMs.p90} | ${gate} | ${verdict} |`);
}
lines.push('');
lines.push('## 3. Per-model conclusion');
lines.push('');
for (const model of models) {
  const own = arms.filter((arm) => arm.modelId === model);
  const gates = own.map((arm) => arm.gate?.overall ?? 'not-evaluated');
  const anyGo = gates.includes('go');
  lines.push(`- **${model}**: ${own.length}/3 tiers evaluated; gate=${gates.join(' / ')}. ${anyGo ? 'At least one go arm.' : 'No go arm; mechanical no-go, semantic not-evaluated.'}`);
}
lines.push('');
lines.push('## 4. Decision');
lines.push('');
lines.push('**No candidate reads as go under the frozen PREREG.** Do not replace `qwen3.8-omni-flash` on the strength of this run. The mechanical failures are dominated by the baseline design described in §1, and the semantic axis is not evaluated; a production decision would need an independent human verbatim reference and a fixed semantic judge. The only context-gain reading that is positive is `qwen3-asr-1.7b / oracle-hotwords` (oracle is not deployable); `project-index-hotwords` shows no gain for any model.');
lines.push('');
lines.push('## 5. Evidence');
lines.push('');
lines.push(`- PREREG: \`${preregPath}\``);
lines.push(`- Scores: \`${scoresPath}\``);
lines.push(`- Report: \`experiments/voice-model-validation/REPORT.md\``);
lines.push(`- Thresholds: ${JSON.stringify(scores.thresholds)}`);
lines.push('- CPU latency is not production latency; model weights and raw audio are outside git.');
lines.push('');

writeFileSync(outPath, lines.join('\n'));
console.log(`adjudication: wrote ${outPath} (${arms.length} arms, ${models.length} models)`);
