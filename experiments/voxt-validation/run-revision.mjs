#!/usr/bin/env node
/**
 * Voxt portable revision ablation on Linux CPU.
 * Native Voxt is not runnable here; this harness is a portable analogue, not MLX.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { cpus, hostname, loadavg, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  ASR_MODELS,
  PROMPT_VERSION,
  REVISION_MODEL_FILE,
  REVISION_MODEL_ID,
  REVISION_MODEL_REPO,
  REVISION_MODEL_SHA256,
  asrText,
  buildConfigs,
  buildRevisionSystemText,
  buildRevisionUserText,
  loadAsrOutputs,
  loadContexts,
  parseRevisionOutput,
  readJsonl,
  sha256Text,
} from './lib/revision.mjs';
import { chatCompletion, readRssKb, startLlamaServer } from './lib/llama.mjs';

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
function has(name) { return args.includes(name); }
function fail(message) { console.error(`run-revision: FAIL ${message}`); process.exit(1); }

const dataRoot = flag('--data-root', '/data/home/yale/voice-validation-data');
const manifestPath = resolve(flag('--manifest', 'experiments/voice-model-validation/manifest/voice-corpus.json'));
const outPath = resolve(flag('--out', join(dataRoot, 'out', 'REVISION.jsonl')));
const reportPath = resolve(flag('--report', join(dataRoot, 'out', 'REVISION.report.json')));
const runPath = resolve(flag('--run-metadata', join(dataRoot, 'out', 'REVISION.run.json')));
const logPath = resolve(flag('--log', join(dataRoot, 'out', 'REVISION.server.log')));
const serverBin = flag('--server-bin', '/data/home/yale/tools/llama-b11960/llama-server');
const modelPath = resolve(flag('--model', '/data/home/yale/models/voxt-validation/qwen3-4b-instruct-2507-gguf/' + REVISION_MODEL_FILE));
const baseUrl = flag('--base-url', null);
const port = Number(flag('--port', '18081'));
const threads = Number(flag('--threads', '32'));
const ctxSize = Number(flag('--ctx-size', '4096'));
const maxTokens = Number(flag('--max-tokens', '512'));
const timeoutMs = Number(flag('--timeout-ms', '180000'));
const configLimit = Number(flag('--config-limit', '0'));
const sampleLimit = Number(flag('--sample-limit', '0'));
const dryRun = has('--dry-run');
const fresh = has('--fresh');

if (has('--help')) {
  console.log('run-revision.mjs [--data-root DIR] [--manifest FILE] [--out FILE] [--model GGUF]');
  console.log('  --dry-run          print the 36-configuration matrix and exit');
  console.log('  --config-limit N   run first N configs (smoke)');
  console.log('  --sample-limit N   run first N samples (smoke)');
  console.log('  --fresh            truncate an existing REVISION.jsonl');
  console.log('  --base-url URL     use an already-running loopback llama-server');
  console.log('  --port N           loopback port for the managed llama-server (default 18081)');
  process.exit(0);
}

if (!existsSync(manifestPath)) fail(`missing manifest ${manifestPath}`);
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const samples = sampleLimit > 0 ? manifest.samples.slice(0, sampleLimit) : manifest.samples;
const configs = buildConfigs({ limit: configLimit });
const asrRows = loadAsrOutputs(dataRoot);
const contexts = loadContexts(dataRoot);
const expectedRows = configs.length * samples.length;

if (dryRun) {
  console.log(JSON.stringify({ configs: configs.length, samples: samples.length, expectedRows, configs }, null, 2));
  process.exit(0);
}

if (!existsSync(outPath) || fresh) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, '');
}
mkdirSync(dirname(logPath), { recursive: true });

function sha256File(path) {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
  try {
    for (;;) {
      const bytes = readSync(fd, chunk, 0, chunk.length, null);
      if (bytes === 0) break;
      hash.update(chunk.subarray(0, bytes));
    }
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

/** Host CPU model string (kept verbatim so the reading is reproducible off-host). */
function readCpuModel() {
  try {
    const info = readFileSync('/proc/cpuinfo', 'utf8');
    const match = info.match(/^model name\s*:\s*(.+)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/** llama-server build banner, so the run metadata names the exact binary. */
function readLlamaBuild(bin) {
  const result = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 30000 });
  const raw = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error) return { error: String(result.error.message), raw };
  return {
    version: raw.match(/version:\s*(\S+)/)?.[1] ?? null,
    build: raw.match(/build\s+(\d+)/)?.[1] ?? null,
    commit: raw.match(/commit\s+([0-9a-f]+)/)?.[1] ?? null,
    raw,
  };
}

function shellQuote(value) {
  return /[\s"']/.test(value) ? JSON.stringify(value) : value;
}

if (!existsSync(modelPath)) fail(`missing revision model ${modelPath}`);
const modelBytes = statSync(modelPath).size;
const modelSha = sha256File(modelPath);
if (modelSha !== REVISION_MODEL_SHA256) fail(`revision model hash mismatch: ${modelSha} != ${REVISION_MODEL_SHA256}`);

const llamaBuild = readLlamaBuild(serverBin);
const rerunCommand = [process.execPath, ...process.argv.slice(1)].map(shellQuote).join(' ');

const existing = new Set();
if (existsSync(outPath) && statSync(outPath).size > 0) {
  for (const row of readJsonl(outPath)) existing.add(`${row.asrModel}|${row.asrContext}|${row.revisionMode}|${row.sampleId}`);
}

let server = null;
try {
  if (!baseUrl) {
    server = await startLlamaServer({ serverBin, modelPath, port, threads, ctxSize, logPath });
    // Guard against a foreign service squatting the port: /props must name our model.
    if (server.props?.model_path !== modelPath) {
      fail(`port ${port} is not our llama-server: model_path=${JSON.stringify(server.props?.model_path ?? null)}`);
    }
    console.error(`run-revision: llama-server pid=${server.pid} url=${server.baseUrl}`);
  }
  const activeUrl = baseUrl || server.baseUrl;
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(activeUrl)) fail(`loopback URL required, got ${activeUrl}`);
  const startedAt = new Date().toISOString();
  const rows = [];
  let peakRssKb = null;

  for (const config of configs) {
    const dictionary = contexts[config.dictionaryTier] ?? [];
    const systemText = buildRevisionSystemText({ dictionary });
    const systemSha = sha256Text(systemText);
    let configRows = 0;
    for (const sample of samples) {
      const asr = asrRows.get(`${config.asrModel}|${config.asrContext}|${sample.id}`);
      const sourceText = asr ? asrText(asr) : '';
      const base = {
        sampleId: sample.id,
        asrModel: config.asrModel,
        asrFamily: config.asrFamily,
        asrRevision: config.asrRevision,
        asrContext: config.asrContext,
        revisionMode: config.revisionMode,
        revisionModel: REVISION_MODEL_ID,
        revisionModelRepo: REVISION_MODEL_REPO,
        revisionModelSha256: modelSha,
        promptVersion: PROMPT_VERSION,
        arm: config.id,
        dictionaryTier: config.dictionaryTier,
        dictionaryCount: dictionary.length,
        systemPromptSha256: systemSha,
        rawAsrText: sourceText,
        asrLatencyMs: asr?.latencyMs ?? null,
        asrPeakRssKb: asr?.peakRss ?? null,
        text: null,
        status: 'ok',
        error: null,
        latencyMs: null,
        totalLatencyMs: null,
        peakRssKb: asr?.peakRss ?? null,
      };
      const key = `${config.asrModel}|${config.asrContext}|${config.revisionMode}|${sample.id}`;
      if (existing.has(key)) { rows.push(base); continue; }
      if (!sourceText || asr?.status === 'not-evaluated') {
        base.status = 'not-evaluated';
        base.error = asr?.error ?? 'not-evaluated: ASR output missing';
      } else if (config.revisionMode === 'raw') {
        base.text = sourceText;
        base.latencyMs = asr?.latencyMs ?? null;
        base.totalLatencyMs = asr?.latencyMs ?? null;
      } else {
        try {
          const result = await chatCompletion({
            baseUrl: activeUrl,
            system: systemText,
            user: buildRevisionUserText(sourceText),
            maxTokens,
            timeoutMs,
          });
          base.text = parseRevisionOutput(result.text);
          base.latencyMs = Math.round(result.latencyMs);
          base.totalLatencyMs = (asr?.latencyMs ?? 0) + base.latencyMs;
          peakRssKb = Math.max(peakRssKb ?? 0, readRssKb(server?.pid ?? 0) ?? 0) || peakRssKb;
          base.peakRssKb = peakRssKb;
          base.usage = result.usage;
        } catch (error) {
          base.status = 'not-evaluated';
          base.error = `not-evaluated: ${error.message}`;
          base.latencyMs = null;
          base.totalLatencyMs = null;
        }
      }
      rows.push(base);
      appendFileSync(outPath, `${JSON.stringify(base)}\n`);
      configRows += 1;
      if (configRows % 12 === 0) console.error(`run-revision: ${config.id} ${configRows}/${samples.length}`);
    }
    const bad = rows.filter((row) => row.arm === config.id && row.status !== 'ok').length;
    console.error(`run-revision: done ${config.id} rows=${configRows} not-evaluated=${bad}`);
  }

  const finishedAt = new Date().toISOString();
  const allRows = readJsonl(outPath);
  const byConfig = {};
  for (const row of allRows) {
    const bucket = byConfig[row.arm] ??= { total: 0, ok: 0, notEvaluated: 0 };
    bucket.total += 1;
    if (row.status === 'ok') bucket.ok += 1; else bucket.notEvaluated += 1;
  }
  const run = {
    schemaVersion: 1,
    nativeVoxt: false,
    portableAnalogue: true,
    deployment: 'linux-cpu',
    production: false,
    deploymentNote: 'CPU-only portable analogue of Voxt mechanisms; not native Voxt and non-production',
    postStop: 'batch-only; no true streaming timestamps',
    streaming: false,
    startedAt,
    finishedAt,
    rerunCommand,
    host: {
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      cpus: cpus().length,
      cpuModel: readCpuModel(),
      memoryBytes: totalmem(),
      loadavg: loadavg(),
    },
    node: process.version,
    llamaCpp: {
      serverBin,
      build: llamaBuild,
      modelPath,
      modelBytes,
      modelRevision: REVISION_MODEL_SHA256,
      modelSha256: modelSha,
      threads,
      threadsBatch: threads,
      ctxSize,
      maxTokens,
      parallel: 1,
      baseUrl: activeUrl,
      serverPeakRssKb: peakRssKb,
      props: server?.props ?? null,
    },
    configs: configs.length,
    samples: samples.length,
    expectedRows,
    rows: allRows.length,
    skippedExisting: existing.size,
    byConfig,
  };
  writeFileSync(runPath, `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(reportPath, `${JSON.stringify({ ...run, outPath, reportPath, runPath, logPath }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: allRows.length === expectedRows, rows: allRows.length, expectedRows, outPath, reportPath, runPath }, null, 2));
} finally {
  if (server) {
    const exit = await server.stop();
    console.error(`run-revision: llama-server stopped ${JSON.stringify(exit)}`);
  }
}
