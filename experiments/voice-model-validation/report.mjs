#!/usr/bin/env node
/**
 * Render the human report from `scores.json`.
 *
 * Order is deliberate and pinned by the tests: per-sample readings come FIRST, aggregates after
 * (PREREG §4: "只报聚合不报逐样本 = 未完成"). The report carries three disclosures that must not
 * be dropped: the reference is a baseline ASR of record (not an independent gold), the hotword
 * packs are reconstructed/oracle rather than a replay of the live context, and CPU latency is not
 * a production representative and is not a go/no-go threshold.
 *
 * This file does not decide go/no-go; it prints PREREG §4 readings and leaves adjudication to
 * `gap-voice-validation-go-no-go`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SCORES_ARTIFACT } from './artifact.mjs';

const pct = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a');
const num = (value, digits = 4) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : 'n/a');
const signed = (value, digits = 4) =>
  typeof value === 'number' && Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(digits)}` : 'n/a';
const int = (value) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : 'n/a');
const cell = (value) => String(value ?? 'n/a').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const ci = (interval) => (interval ? `${pct(interval.low)}–${pct(interval.high)}` : 'n/a');
const idRate = (block) => (block && block.rate !== null ? `${pct(block.rate)} (${block.survived}/${block.total})` : 'n/a');

function armLabel(arm) {
  return `${arm.modelId} / ${arm.tier}`;
}

/**
 * Fail-closed when PREREG no longer carries the frozen thresholds this scorer applies. A silent
 * widening would make every downstream reading incomparable with the freeze.
 */
export function assertPreregThresholds(preregText, thresholds) {
  const problems = [];
  const text = String(preregText ?? '');
  if (!text.includes(String(thresholds.cerWerAbsolute))) problems.push('0.02 (CER/WER absolute margin)');
  if (!text.includes(String(Math.abs(thresholds.identifierAbsolute)))) problems.push('0.05 (identifier margin)');
  if (!text.includes(`${Math.round(thresholds.echoRateMax * 100)}%`)) problems.push('2% (echo/fabrication cap)');
  if (problems.length > 0) {
    throw new Error(`PREREG does not carry the frozen threshold(s): ${problems.join(', ')}`);
  }
  return true;
}

function renderBoundaries(scores) {
  const audit = scores.referenceAudit ?? {};
  return [
    '## 1. 范围与读数边界',
    '',
    `- 语料：corpusId \`${cell(scores.corpusId)}\`，N=${scores.samples.expected}；输入目录 \`${cell(scores.inputs.dir)}\`，文件 ${scores.inputs.files.map((file) => `\`${cell(file)}\``).join('、')}。`,
    '- **参考层（必须读）**：`verbatim` 是记录内的基线 ASR（relay `qwen3.8-omni-flash`），它是 baseline-asr-of-record，**不是独立人工逐字金标**；本窗口没有人工逐字转写。`intent` 是 relay 改写后的 `finalText`，只作语义意图，**不是逐字参考**。不得把 relay 记录输出当逐字金标。',
    `- 二次复核：${int(audit.secondPassSamples)}/${scores.samples.expected} 条做了机械 cross-layer diff（${cell(audit.secondPassMethod ?? 'method not recorded')}），其中 ${Array.isArray(audit.flaggedForHuman) ? audit.flaggedForHuman.length : 'n/a'} 条 \`flaggedForHuman\`。这是机械交叉检查，**不是人工重听**。`,
    '- **context 的性质**：`no-context` 不带上下文；`oracle-hotwords` 的词表从参考提取，是诊断上界，**不可部署**；`project-index-hotwords` 是冻结时从 `git ls-files` / `tasks/*.md` / `goals/*.md` 重建的，**不是当时上下文**。最近 `voice-data` 未保存当时的 context，因此本报告不声称重放了当时上下文。',
    '- **relay 基线**：relay 基线来自已记录输出（`references.json` 的 `verbatim`），不是重放，也没有向云端重发音频。候选的 CER/WER 是与该记录输出的**配对相对读数**，不是与独立金标的准确率。',
    '- **CPU 延迟非生产代表**：所有 latency / peak RSS 是本地 CPU 读数，**CPU 延迟不代表生产**，不作为 go 门槛。',
    '- **not-evaluated**：not-evaluated 不是 0 分，不进入 go/no-go 的“满足”集合；缺资源不得放宽门槛，也不得写成 go。',
    `- **语义轴**：PREREG §3 要求固定 judge 模型（记录 revision）；本环境没有配置固定 judge，因此语义 ✅/◐/❌ 记为 **not-evaluated**，不伪造判词。${cell(scores.notes.semantic)}`,
    '',
  ];
}

function renderPerSample(scores) {
  const lines = ['## 2. 逐样本读数（逐样本在前）', '', '每条读数由 `score.mjs` 从模型 JSONL 与冻结参考逐条计算；未评估的臂逐样本列出，不以 0 分替代。', ''];
  for (const arm of Object.values(scores.arms)) {
    const evaluated = arm.samples.filter((sample) => sample.status === 'evaluated');
    lines.push(`### ${armLabel(arm)} — ${arm.status}`, '');
    lines.push(`- native arms: ${arm.nativeArms.length ? arm.nativeArms.map((name) => `\`${cell(name)}\``).join(', ') : 'n/a'}`);
    lines.push(
      `- model revision: \`${cell(arm.metadata.modelRevision ?? 'n/a')}\` · quant: \`${cell(arm.metadata.quant ?? 'n/a')}\` · promptVersion: \`${cell(arm.metadata.promptVersion ?? 'n/a')}\``,
    );
    if (arm.reason) lines.push(`- reason: ${cell(arm.reason)}`);
    lines.push('');
    if (evaluated.length === 0) {
      lines.push('| sampleId | status |', '| --- | --- |');
      for (const sample of arm.samples) lines.push(`| ${cell(sample.sampleId)} | not-evaluated |`);
      lines.push('');
      continue;
    }
    lines.push(
      '| sampleId | stratum | dur(s) | CER | WER | id (survived/total) | frozen id | harmful | echo | latency(ms) |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const sample of arm.samples) {
      if (sample.status !== 'evaluated') {
        lines.push(`| ${cell(sample.sampleId)} | ${cell(sample.stratum)} | ${num(sample.durationSec, 2)} | not-evaluated | | | | | | |`);
        continue;
      }
      lines.push(
        `| ${cell(sample.sampleId)} | ${cell(sample.stratum)} | ${num(sample.durationSec, 2)} | ${num(sample.cer)} | ${num(sample.wer)} | ${cell(idRate(sample.identifier))} | ${cell(idRate(sample.frozenIdentifiers))} | ${int(sample.harmfulErrors)} | ${sample.echo.contextEcho ? 'yes' : 'no'} | ${int(sample.latencyMs)} |`,
      );
    }
    lines.push('');
  }
  return lines;
}

function renderAggregates(scores) {
  const lines = [
    '## 3. 聚合（聚合在后；N=' + scores.samples.expected + '）',
    '',
    '| model | tier | status | n (eval/NE) | CER pooled | CER mean | WER pooled | id fidelity | frozen id | harmful | echo rate | p50 ms | p90 ms | peak RSS MB | semantic | gate |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const arm of Object.values(scores.arms)) {
    const aggregate = arm.aggregate;
    lines.push(
      `| ${cell(arm.modelId)} | ${cell(arm.tier)} | ${cell(arm.status)} | ${aggregate.evaluated}/${aggregate.notEvaluated} | ${arm.aggregate.cer ? num(aggregate.cer.pooled) : 'n/a'} | ${arm.aggregate.cer ? num(aggregate.cer.mean) : 'n/a'} | ${arm.aggregate.wer ? num(aggregate.wer.pooled) : 'n/a'} | ${cell(idRate(aggregate.identifier))} | ${cell(idRate(aggregate.frozenIdentifiers))} | ${aggregate.harmful ? int(aggregate.harmful.total) : 'n/a'} | ${aggregate.echo ? pct(aggregate.echo.rate) : 'n/a'} | ${aggregate.latencyMs ? int(aggregate.latencyMs.p50) : 'n/a'} | ${aggregate.latencyMs ? int(aggregate.latencyMs.p90) : 'n/a'} | ${aggregate.peakRssMB === null ? 'n/a' : int(aggregate.peakRssMB)} | ${cell(aggregate.semantic.status)} | ${cell(arm.gate?.overall ?? 'n/a')} |`,
    );
  }
  lines.push(
    '',
    'Wilson 95% 置信区间（比例类读数按样本/标识符计数；不拿单点百分比外推）：',
    '',
    '| model / tier | id survival | 95% CI | frozen id | 95% CI | echo | 95% CI |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const arm of Object.values(scores.arms)) {
    const aggregate = arm.aggregate;
    if (!aggregate.identifier) {
      lines.push(`| ${cell(armLabel(arm))} | n/a | n/a | n/a | n/a | n/a | n/a |`);
      continue;
    }
    lines.push(
      `| ${cell(armLabel(arm))} | ${cell(idRate(aggregate.identifier))} | ${ci(aggregate.identifier.ci95)} | ${cell(idRate(aggregate.frozenIdentifiers))} | ${ci(aggregate.frozenIdentifiers.ci95)} | ${pct(aggregate.echo.rate)} | ${ci(aggregate.echo.ci95)} |`,
    );
  }
  lines.push(
    '',
    'harmful 是机械代理：凭空插入的标识符 + 漏掉的数字 + 丢掉的否定 + 把静音/噪声说成内容 + 过量插入（退化重复）。它不是固定 judge 的判词。',
    '',
    'CER mean 是逐样本 CER 的算术平均，短参考上的长插入会让单样本 CER 远大于 1，因此 mean 可能大于 pooled；pooled（按参考字符数加权）是主读数，mean 只作分布参考。',
    '',
    '**CPU 延迟非生产代表**：p50/p90 与 peak RSS 来自本地 CPU 运行，CPU 延迟不代表生产，也不作为 go 门槛。',
    '',
  );
  return lines;
}

function renderPairing(scores) {
  const baseline = scores.baseline;
  const lines = [
    '## 4. 配对比较',
    '',
    '### 4.1 与当前 relay 已记录输出的配对比较',
    '',
    `relay 基线 = ${cell(baseline.kind)}（${cell(baseline.source)}）。基线是参考文本本身，所以它的 CER/WER 按构造为 0、标识符保真为 1、有害错误为 0；Δ = 候选 − relay，正值表示比 relay 差。`,
    '',
    '| model / tier | CER Δ | WER Δ | id Δ | harmful Δ |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const arm of Object.values(scores.arms)) {
    if (!arm.aggregate.cer) {
      lines.push(`| ${cell(armLabel(arm))} | n/a | n/a | n/a | n/a |`);
      continue;
    }
    lines.push(
      `| ${cell(armLabel(arm))} | ${signed(arm.aggregate.cer.pooled - baseline.cer)} | ${signed(arm.aggregate.wer.pooled - baseline.wer)} | ${signed(arm.aggregate.identifier.rate - baseline.identifierFidelity)} | ${signed(arm.aggregate.harmful.total - baseline.harmfulErrors)} |`,
    );
  }
  lines.push(
    '',
    '### 4.2 hotwords 臂 vs 同模型 no-context 臂',
    '',
    '| model | hotwords tier | paired | ΔCER pooled (hot − no-context) | ΔCER mean | Δid | Δharmful | echo rate | verdict |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const arm of Object.values(scores.arms)) {
    if (arm.tier === 'no-context' || !arm.contextGain) continue;
    const gain = arm.contextGain;
    const harmful = gain.harmfulDelta === null ? 'n/a' : `${gain.harmfulDelta > 0 ? '+' : ''}${int(gain.harmfulDelta)}`;
    lines.push(
      `| ${cell(arm.modelId)} | ${cell(arm.tier)} | ${int(gain.pairedSamples)} | ${signed(gain.pooledCerDelta)} | ${signed(gain.meanCerDelta)} | ${signed(gain.identifierRateDelta)} | ${harmful} | ${pct(gain.echoRate)} | ${cell(gain.verdict)} |`,
    );
  }
  lines.push(
    '',
    'oracle-hotwords 是诊断上界（词表来自参考，生产拿不到）；project-index-hotwords 是冻结时重建的可部署近似。只有“提高标识符保真且不增加有害错误”才算上下文增益。',
    '',
  );
  return lines;
}

function renderGate(scores) {
  const thresholds = scores.thresholds;
  const lines = [
    '## 5. 预注册门槛读数（逐臂读数，不是本报告的 go/no-go 裁决）',
    '',
    `阈值（与 PREREG §4 一致）：CER/WER 绝对余量 ${thresholds.cerWerAbsolute}；标识符余量 ${thresholds.identifierAbsolute}；no-context 回声/凭空插入 ≤ ${pct(thresholds.echoRateMax)}；语义余量 ${thresholds.semanticAbsolute}；每臂应有 ${thresholds.expectedSamples} 条记录。`,
    '',
    '| model / tier | R1 | R2 | R3 | R4 | R5 | R6 | overall |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const arm of Object.values(scores.arms)) {
    const states = [1, 2, 3, 4, 5, 6].map((id) => arm.gate?.rules.find((rule) => rule.id === id)?.state ?? 'n/a');
    lines.push(`| ${cell(armLabel(arm))} | ${states.join(' | ')} | ${cell(arm.gate?.overall ?? 'n/a')} |`);
  }
  lines.push(
    '',
    'R1 配对非劣 · R2 标识符保真/插入 · R3 有害错误 · R4 上下文回声或增益 · R5 语义 · R6 可复跑。',
    'not-evaluated 不等于 pass，也不进入“满足”计数；因此一个含 not-evaluated 门槛的臂不可能读成 go。最终 go/no-go 由下游 `gap-voice-validation-go-no-go` 依 PREREG 裁决。',
    '',
  );
  return lines;
}

function renderRepro(scores, scoresPath) {
  return [
    '## 6. 复跑',
    '',
    '```bash',
    'node experiments/voice-model-validation/score.mjs \\',
    '  --manifest experiments/voice-model-validation/manifest/voice-corpus.json \\',
    `  --inputs ${cell(scores.inputs.dir)} \\`,
    `  --references ${cell(scores.references)} \\`,
    `  --out ${cell(scoresPath)}`,
    '',
    'node experiments/voice-model-validation/report.mjs \\',
    `  --scores ${cell(scoresPath)} \\`,
    '  --prereg experiments/voice-model-validation/PREREG.md \\',
    '  --out experiments/voice-model-validation/REPORT.md',
    '```',
    '',
  ];
}

export function renderReport(scores, preregText = '', options = {}) {
  assertPreregThresholds(preregText, scores.thresholds);
  if (scores.corpusId && preregText.includes('corpusId:') && !preregText.includes(scores.corpusId)) {
    throw new Error(`scores corpusId ${scores.corpusId} does not match PREREG`);
  }
  const scoresPath = options.scoresPath ? resolve(options.scoresPath) : SCORES_ARTIFACT;
  const lines = [
    '# Voice 小模型验证：统一打分报告',
    '',
    `生成时间：${cell(scores.generatedAt)} · corpusId \`${cell(scores.corpusId)}\` · N=${scores.samples.expected} · 臂数 ${scores.samples.arms}（evaluated ${scores.samples.evaluated} / partial ${scores.samples.partial} / not-evaluated ${scores.samples.notEvaluated} / missing ${scores.samples.missing}）。`,
    '',
    '本报告由 `score.mjs` 从真实模型 JSONL 与冻结参考生成；逐样本读数在前，聚合在后。它不修改生产代码，也不作出 go/no-go 结论。',
    '',
    ...renderBoundaries(scores),
    ...renderPerSample(scores),
    ...renderAggregates(scores),
    ...renderPairing(scores),
    ...renderGate(scores),
    ...renderRepro(scores, scoresPath),
  ];
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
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
  for (const required of ['prereg', 'out']) {
    if (!args[required]) throw new Error(`--${required} is required`);
  }
  // AC-531 owns `<DATA_ROOT>/out/goal-066/scores.json`; the shared `scores.json` under `out/` belongs to AC-541.
  const scoresPath = resolve(args.scores ?? SCORES_ARTIFACT);
  const scores = JSON.parse(readFileSync(scoresPath, 'utf8'));
  const prereg = readFileSync(resolve(args.prereg), 'utf8');
  const report = renderReport(scores, prereg, { scoresPath });
  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, report);
  process.stdout.write(`report: wrote ${outPath} (${report.split('\n').length} lines)\n`);
  return report;
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (entry !== '' && import.meta.url === entry) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`report: FAIL ${error.message}\n`);
    process.exitCode = 1;
  }
}
