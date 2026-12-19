#!/usr/bin/env node
/**
 * ASR-time context probe: show the actual Qwen3-ASR system text and output for
 * no-context / project-index / oracle. This is decode-time context, not post-hoc
 * text replacement. Native Voxt is not runnable on Linux CPU.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildSystemText, PROMPT_VERSION } from '../voice-model-validation/qwen3-asr/prompt.mjs';
import { loadContexts } from './lib/revision.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const manifestPath = resolve(flag('--manifest', 'experiments/voice-model-validation/manifest/voice-corpus.json'));
const modelPath = resolve(flag('--model', '/data/home/yale/models/voice-validation/qwen3-asr-1.7b'));
const python = flag('--python', '/data/home/yale/voice-validation-runtime/venv/bin/python');
const inferPath = resolve(flag('--infer', 'experiments/voice-model-validation/qwen3-asr/infer.py'));
const outPath = resolve(flag('--out', join(dataRoot, 'out', 'context-probe.jsonl')));
const reportPath = resolve(flag('--report', join(dataRoot, 'out', 'context-probe.report.json')));
const limit = Number(flag('--limit', '4'));
const timeoutMs = Number(flag('--timeout-ms', '300000'));

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const samples = manifest.samples.slice(0, limit);
const contexts = loadContexts(dataRoot);
const tiers = ['no-context', 'project-index-hotwords', 'oracle-hotwords'];
mkdirSync(dirname(outPath), { recursive: true });

function spawnProbe() {
  if (!existsSync(python)) throw new Error(`python not found: ${python}`);
  if (!existsSync(modelPath)) throw new Error(`model not found: ${modelPath}`);
  const child = spawn(python, [inferPath, '--model', modelPath, '--device', 'cpu', '--max-new-tokens', '512'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: child.stdout });
  const queue = [];
  let ready = false;
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  rl.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === 'ready') { ready = true; return; }
    const pending = queue.shift();
    if (pending) pending.resolve(message);
  });
  child.on('exit', (code) => {
    while (queue.length) queue.shift().reject(new Error(`infer.py exited ${code}: ${stderr.slice(-500)}`));
  });
  return {
    child,
    async waitReady() {
      const deadline = Date.now() + timeoutMs;
      while (!ready) {
        if (Date.now() > deadline) throw new Error(`infer.py not ready: ${stderr.slice(-500)}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    transcribe({ id, audioPath, context }) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`probe timeout for ${id}`)), timeoutMs);
        queue.push({
          resolve: (message) => { clearTimeout(timer); resolve(message); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        });
        child.stdin.write(`${JSON.stringify({ id, audioPath, context })}\n`);
      });
    },
    async close() {
      child.stdin.end();
      await new Promise((resolve) => child.once('exit', resolve));
    },
  };
}

const probe = spawnProbe();
const rows = [];
try {
  await probe.waitReady();
  for (const sample of samples) {
    const audioPath = join(dataRoot, sample.audio);
    for (const tier of tiers) {
      const systemText = buildSystemText({ arm: tier === 'no-context' ? 'no-context' : tier, hotwords: contexts[tier] });
      const result = await probe.transcribe({ id: `${sample.id}|${tier}`, audioPath, context: systemText });
      rows.push({
        sampleId: sample.id,
        tier,
        arm: tier === 'no-context' ? 'no-context' : tier,
        promptVersion: PROMPT_VERSION,
        systemText,
        text: result.text ?? null,
        language: result.language ?? null,
        latencyMs: result.latencyMs ?? null,
        peakRssKb: result.peakRssKb ?? null,
        error: result.error ?? null,
        status: result.error ? 'not-evaluated' : (result.text ? 'ok' : 'no-speech'),
      });
    }
  }
} finally {
  await probe.close();
}

const expectedRows = samples.length * tiers.length;
if (rows.length !== expectedRows) {
  console.error(`context-probe: FAIL rows ${rows.length} != declared ${samples.length} samples x ${tiers.length} tiers (${expectedRows})`);
  process.exit(1);
}

const bySample = new Map();
for (const row of rows) {
  const bucket = bySample.get(row.sampleId) ?? [];
  bucket.push({ tier: row.tier, text: row.text });
  bySample.set(row.sampleId, bucket);
}
const distinct = [...bySample.entries()].map(([sampleId, outputs]) => {
  const distinctOutputs = new Set(outputs.map((item) => item.text)).size;
  const identical = distinctOutputs === 1;
  // Record an output-derived reason when all tiers produced the same text; never
  // fabricate a difference. The criterion rejects identical tiers without a reason.
  const reason = identical
    ? `all three tiers returned identical text '${String(outputs[0]?.text ?? '').slice(0, 40)}'; no context-driven difference observed`
    : null;
  return { sampleId, distinctOutputs, identical, reason, outputs };
});
const projectHotwords = contexts['project-index-hotwords'];
const oracleHotwords = contexts['oracle-hotwords'];
const systemChecks = tiers.map((tier) => {
  const systemText = buildSystemText({ arm: tier, hotwords: contexts[tier] });
  return {
    tier,
    hotwordCount: contexts[tier].length,
    hotwordsInSystem: contexts[tier].filter((word) => systemText.includes(word)).length,
    projectHotwordsInSystem: projectHotwords.filter((word) => systemText.includes(word)).length,
    oracleHotwordsInSystem: oracleHotwords.filter((word) => systemText.includes(word)).length,
    systemText,
  };
});
const report = {
  nativeVoxt: false,
  portableAnalogue: true,
  model: 'qwen3-asr-1.7b',
  modelPath,
  promptVersion: PROMPT_VERSION,
  samples: samples.length,
  tiers,
  rows: rows.length,
  contextPlacement: 'transformers context argument -> Qwen3-ASR system turn',
  systemChecks,
  distinct,
  rowsWithContext: rows.filter((row) => row.tier !== 'no-context').length,
  checkedAt: new Date().toISOString(),
};
writeFileSync(outPath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ok: rows.length === samples.length * tiers.length, rows: rows.length, outPath, reportPath, distinct: distinct.map((item) => ({ sampleId: item.sampleId, distinctOutputs: item.distinctOutputs })) }, null, 2));
