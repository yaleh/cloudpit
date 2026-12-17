#!/usr/bin/env node
/**
 * Qwen3-ASR validation runner (GOAL-066 task `gap-voice-validation-qwen3-asr`).
 *
 * Runs the frozen corpus (`manifest/voice-corpus.json`, 48 real samples) through both
 * Qwen3-ASR checkpoints (1.7B, 0.6B) and both arms (no-context, hotwords), greedy, and
 * writes one JSONL row per sample x model x arm plus a report and a run log.
 *
 * Runtimes (Proposal): vLLM `/v1/chat/completions` with `audio_url` when an endpoint is
 * configured, otherwise the transformers backend on CPU via `infer.py`. Weights are never
 * downloaded: the local checkpoint is verified against `manifest/models.json`
 * (revision + bytes + sha256) and a missing/mismatching checkpoint makes that model's arms
 * `not-evaluated` instead of running unverified weights (fail-closed).
 *
 * not-evaluated is not success: PREREG §6 says such arms do not count toward completion, so
 * the report records `completedArms: 0` and the exact blockers.
 *
 * Usage:
 *   node experiments/voice-model-validation/qwen3-asr/run.mjs \
 *     --manifest experiments/voice-model-validation/manifest/voice-corpus.json \
 *     --models /data/home/yale/models/voice-validation \
 *     --out /data/home/yale/voice-validation-data/out/qwen3-asr.jsonl
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { detectContextEcho, isEmptyTranscript, NO_SPEECH, parseAsrOutput } from './parse.mjs';
import {
  BASE_INSTRUCTION,
  buildChatRequest,
  HOTWORDS_TIERS,
  NO_CONTEXT_ARM,
  PROMPT_VERSION,
  buildSystemText,
  wavDataUri,
} from './prompt.mjs';

export const DEFAULT_DATA_ROOT = '/data/home/yale/voice-validation-data';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export class NotEvaluatedError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'NotEvaluatedError';
  }
}

export function sha256File(path) {
  // Stream the file in bounded chunks. `readFileSync` throws ERR_FS_FILE_TOO_LARGE for the
  // 1.7B checkpoint's first shard (4.2 GB); hashing is the same bytes either way.
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
  try {
    for (;;) {
      const bytes = readSync(fd, chunk, 0, chunk.length, null);
      if (bytes === 0) break;
      hash.update(chunk.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function isInside(root, path) {
  const rel = resolve(path).startsWith(resolve(root) + '/');
  return rel || resolve(path) === resolve(root);
}

export function parseArgs(argv) {
  const opts = {
    dataRoot: process.env.VOICE_VALIDATION_DATA_DIR || DEFAULT_DATA_ROOT,
    hotwordsTier: 'oracle-hotwords',
    runtime: 'auto',
    python: process.env.QWEN3_ASR_PYTHON || 'python3',
    maxNewTokens: 512,
    hashWeights: true,
    limit: 0,
    allowExternalEndpoint: false,
    json: false,
  };
  const takesValue = new Set([
    '--manifest', '--models', '--models-manifest', '--out', '--data-root', '--contexts',
    '--hotwords-tier', '--runtime', '--endpoint', '--python', '--max-new-tokens', '--limit',
  ]);
  const key = {
    '--manifest': 'manifestPath', '--models': 'modelsDir', '--models-manifest': 'modelsManifestPath',
    '--out': 'outPath', '--data-root': 'dataRoot', '--contexts': 'contextsDir',
    '--hotwords-tier': 'hotwordsTier', '--runtime': 'runtime', '--endpoint': 'endpoint',
    '--python': 'python', '--max-new-tokens': 'maxNewTokens', '--limit': 'limit',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-external-endpoint') { opts.allowExternalEndpoint = true; continue; }
    if (arg === '--no-hash') { opts.hashWeights = false; continue; }
    if (arg === '--json') { opts.json = true; continue; }
    if (!takesValue.has(arg)) throw new Error(`unknown argument: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${arg} requires a value`);
    i += 1;
    if (arg === '--max-new-tokens' || arg === '--limit') opts[key[arg]] = Number(value);
    else opts[key[arg]] = value;
  }
  const requiredFlags = [['--manifest', 'manifestPath'], ['--models', 'modelsDir'], ['--out', 'outPath']];
  for (const [flag, field] of requiredFlags) {
    if (!opts[field]) throw new Error(`missing required ${flag}`);
  }
  if (!HOTWORDS_TIERS.includes(opts.hotwordsTier)) {
    throw new Error(`--hotwords-tier must be one of ${HOTWORDS_TIERS.join(', ')}`);
  }
  if (!['auto', 'vllm', 'transformers'].includes(opts.runtime)) {
    throw new Error('--runtime must be auto, vllm or transformers');
  }
  return opts;
}

export function selectQwenModels(modelsManifest) {
  return (modelsManifest.models || []).filter((model) => model.family === 'Qwen3-ASR');
}

export function loadContexts({ dataRoot, contextsDir, tier }) {
  const root = contextsDir || join(dataRoot, 'contexts');
  const file = join(root, 'no-context.json');
  const noContext = JSON.parse(readFileSync(file, 'utf8'));
  if (noContext.tier !== 'no-context' || (noContext.hotwords || []).length !== 0) {
    throw new Error(`no-context pack is malformed: ${file}`);
  }
  const hotFile = join(root, `${tier}.json`);
  const pack = JSON.parse(readFileSync(hotFile, 'utf8'));
  if (pack.tier !== tier) throw new Error(`hotwords pack tier mismatch: ${hotFile} says ${pack.tier}`);
  if (!Array.isArray(pack.hotwords) || pack.hotwords.length === 0) {
    throw new Error(`hotwords pack has no hotwords: ${hotFile}`);
  }
  return { arms: [{ arm: NO_CONTEXT_ARM, hotwords: [] }, { arm: tier, hotwords: pack.hotwords.map(String) }], files: { noContext: file, hotwords: hotFile } };
}

/** Fail-closed checkpoint verification against models.json (bytes + sha256 + inside --models). */
export function verifyModelWeights(model, { modelsDir, hash = true } = {}) {
  const files = [];
  const problems = [];
  for (const file of model.files || []) {
    const candidates = [file.externalPath, join(modelsDir, model.id, file.filename)].filter(Boolean);
    const found = candidates.find((path) => existsSync(path));
    if (!found) {
      problems.push(`weights missing: ${file.filename} not found under ${modelsDir}/${model.id}`);
      files.push({ filename: file.filename, present: false });
      continue;
    }
    if (!isInside(modelsDir, found)) {
      problems.push(`weights outside --models: ${found}`);
      files.push({ filename: file.filename, present: false, path: found });
      continue;
    }
    const bytes = statSync(found).size;
    if (typeof file.bytes === 'number' && bytes !== file.bytes) {
      problems.push(`bytes mismatch: ${file.filename} expected ${file.bytes} got ${bytes}`);
      files.push({ filename: file.filename, present: true, path: found, bytes });
      continue;
    }
    const actualSha256 = hash ? sha256File(found) : null;
    if (hash && actualSha256 !== file.sha256) {
      problems.push(`sha256 mismatch: ${file.filename} expected ${file.sha256} got ${actualSha256}`);
    }
    files.push({ filename: file.filename, present: true, path: found, bytes, expectedSha256: file.sha256, actualSha256 });
  }
  return { ok: problems.length === 0, problems, files };
}

export function detectGpu() {
  try {
    const probe = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8', timeout: 3000 });
    return probe.status === 0 && String(probe.stdout || '').trim().length > 0;
  } catch {
    return false;
  }
}

export function hostInfo() {
  const list = cpus();
  return {
    platform: process.platform,
    arch: process.arch,
    cpuModel: list[0]?.model || null,
    cpuCount: list.length,
    totalMemBytes: totalmem(),
    node: process.version,
    gpu: detectGpu(),
  };
}

export function probeTransformersRuntime({ python = 'python3' } = {}) {
  const probe = spawnSync(python, ['-c', 'import qwen_asr, torch, transformers'], { encoding: 'utf8', timeout: 30000 });
  if (probe.status === 0) return { kind: 'transformers', available: true };
  const last = String(probe.stderr || probe.error?.message || '').trim().split('\n').filter(Boolean).pop();
  return { kind: 'transformers', available: false, reason: `GPU/runtime unavailable (${last || 'qwen_asr/transformers not importable'})` };
}

function vllmBase(endpoint) {
  return endpoint.replace(/\/$/, '').replace(/\/v1$/, '');
}

export async function probeVllmRuntime({ endpoint, allowExternalEndpoint = false, apiKey }) {
  const url = new URL(endpoint);
  if (!LOOPBACK_HOSTS.has(url.hostname) && !allowExternalEndpoint) {
    throw new Error(`external endpoint refused: ${endpoint} (user authorization required; pass --allow-external-endpoint)`);
  }
  const base = vllmBase(endpoint);
  const response = await fetch(`${base}/v1/models`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return { kind: 'vllm', available: false, reason: `GPU/runtime unavailable (vLLM ${base}/v1/models -> HTTP ${response.status})` };
  return { kind: 'vllm', available: true, endpoint: base };
}

function lineReader(stream, onLine) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) onLine(line);
    }
  });
}

export function createTransformersTransport({ modelPath, python = 'python3', maxNewTokens = 512, device = 'cpu', dtype = 'float32' }) {
  const script = fileURLToPath(new URL('./infer.py', import.meta.url));
  const child = spawn(python, [script, '--model', modelPath, '--max-new-tokens', String(maxNewTokens), '--device', device, '--dtype', dtype], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let stderrTail = '';
  let nextId = 0;
  let settleReady;
  const ready = new Promise((resolveReady, rejectReady) => { settleReady = { resolveReady, rejectReady }; });
  ready.catch(() => {});
  child.stderr.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-2000); });
  const failAll = (error) => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); settleReady.rejectReady(error); };
  lineReader(child.stdout, (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      failAll(new Error(`unparseable infer.py line: ${line.slice(0, 200)}`));
      return;
    }
    if (message.event === 'ready') return settleReady.resolveReady(message);
    if (message.event === 'runtime-unavailable') return failAll(new NotEvaluatedError(message.reason));
    if (message.event === 'load-error') return failAll(new Error(`model load failed: ${message.reason}`));
    const waiter = pending.get(message.id); if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error)); else waiter.resolve(message);
  });
  child.on('error', (error) => failAll(new Error(`could not spawn ${python}: ${error.message}`)));
  child.on('exit', (code) => failAll(new Error(`infer.py exited (${code}): ${stderrTail.trim()}`)));
  return {
    name: 'transformers-cpu',
    transcribe({ sampleId, audioPath, systemText }) {
      return ready.then(() => new Promise((resolveMessage, rejectMessage) => {
        const id = `${sampleId}#${nextId++}`;
        pending.set(id, { resolve: resolveMessage, reject: rejectMessage });
        child.stdin.write(`${JSON.stringify({ id, audioPath, context: systemText })}\n`);
      })).then((message) => ({
        text: message.text,
        language: message.language,
        peakRss: message.peakRssKb == null ? null : message.peakRssKb * 1024,
        promptTokens: message.promptTokens ?? null,
        audioTokens: message.audioTokens ?? null,
      }));
    },
    async close() {
      if (child.exitCode !== null) return;
      child.stdin.end();
      await new Promise((done) => child.once('exit', done));
    },
  };
}

export function createVllmTransport({ endpoint, modelName, maxTokens = 512, apiKey, network }) {
  const base = vllmBase(endpoint);
  return {
    name: 'vllm-chat',
    async transcribe({ sampleId, audioPath, systemText, arm, hotwords }) {
      const audioUrl = wavDataUri(readFileSync(audioPath));
      const body = buildChatRequest({ model: modelName, arm, hotwords, audioUrl, maxTokens });
      if (body.messages[0].content !== systemText) throw new Error('system text placement mismatch');
      const response = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(600000),
      });
      if (network) network.requests += 1;
      if (!response.ok) throw new Error(`vLLM HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      const payload = await response.json();
      const content = payload.choices?.[0]?.message?.content ?? '';
      return {
        text: content,
        language: null,
        peakRss: null,
        promptTokens: payload.usage?.prompt_tokens ?? null,
        audioTokens: payload.usage?.prompt_tokens_details?.audio_tokens ?? null,
        sampleId,
      };
    },
    async close() {},
  };
}

export function planJobs(samples, models, arms) {
  const jobs = [];
  for (const model of models) for (const { arm, hotwords } of arms) for (const sample of samples) jobs.push({ model, arm, hotwords, sample });
  return jobs;
}

const baseRow = (job, extra) => ({
  sampleId: job.sample.id,
  model: job.model.id,
  modelFamily: job.model.family,
  parameters: job.model.parameters ?? null,
  revision: job.model.revision,
  weights: (job.model.files || []).map((file) => ({ filename: file.filename, sha256: file.sha256, bytes: file.bytes ?? null })),
  arm: job.arm,
  hotwordsTier: job.arm === NO_CONTEXT_ARM ? null : job.arm,
  promptVersion: PROMPT_VERSION,
  ...extra,
});

export function notEvaluatedRows(jobs, reason) {
  return jobs.map((job) => baseRow(job, {
    text: null, language: null, emptyOutput: null, contextEcho: false, echoedHotwords: [],
    latencyMs: null, peakRss: null, promptTokens: null, audioTokens: null,
    runtime: null, status: 'not-evaluated', error: reason,
  }));
}

function systemTextFor(job) {
  return buildSystemText({ arm: job.arm, hotwords: job.hotwords });
}

export async function executeJobs({ jobs, transports, audio, log = () => {} }) {
  const rows = [];
  const network = { requests: 0 };
  for (const job of jobs) {
    const modelKey = job.model.id;
    const transport = transports.get(modelKey);
    if (!transport) throw new Error(`no transport for ${modelKey}`);
    const info = audio.get(job.sample.id);
    if (!info?.ok) {
      rows.push(baseRow(job, {
        text: null, language: null, emptyOutput: null, contextEcho: false, echoedHotwords: [],
        latencyMs: null, peakRss: null, promptTokens: null, audioTokens: null,
        runtime: transport.name, status: 'error', error: `audio ${info?.reason || 'unavailable'}`,
      }));
      continue;
    }
    const systemText = systemTextFor(job);
    const started = performance.now();
    try {
      const result = await transport.transcribe({ sampleId: job.sample.id, audioPath: info.path, systemText, arm: job.arm, hotwords: job.hotwords, network });
      const latencyMs = Math.round(performance.now() - started);
      const parsed = parseAsrOutput(result.text);
      const echo = detectContextEcho(parsed.text, { hotwords: job.hotwords, instruction: BASE_INSTRUCTION });
      const empty = isEmptyTranscript(parsed.text);
      rows.push(baseRow(job, {
        text: empty ? NO_SPEECH : parsed.text,
        language: parsed.language || result.language || null,
        emptyOutput: empty,
        contextEcho: echo.echo,
        echoedHotwords: echo.echoedHotwords,
        latencyMs,
        peakRss: result.peakRss ?? null,
        promptTokens: result.promptTokens ?? null,
        audioTokens: result.audioTokens ?? null,
        runtime: transport.name,
        status: empty ? 'no-speech' : 'ok',
        error: null,
      }));
    } catch (error) {
      if (error instanceof NotEvaluatedError) {
        log(`not-evaluated while transcribing ${job.model.id}/${job.arm}/${job.sample.id}: ${error.message}`);
        const remaining = jobs.slice(jobs.indexOf(job)).filter((rest) => rest.model.id === modelKey);
        rows.push(...notEvaluatedRows(remaining, `not-evaluated: ${error.message}`));
        break;
      }
      rows.push(baseRow(job, {
        text: null, language: null, emptyOutput: null, contextEcho: false, echoedHotwords: [],
        latencyMs: Math.round(performance.now() - started), peakRss: null, promptTokens: null, audioTokens: null,
        runtime: transport.name, status: 'error', error: `error: ${error.message}`,
      }));
    }
  }
  return { rows, network };
}

export function verifyCorpusAudio(samples, dataRoot, hash = true) {
  const audio = new Map();
  for (const sample of samples) {
    const path = resolve(dataRoot, sample.audio);
    if (!existsSync(path)) { audio.set(sample.id, { ok: false, reason: 'missing', path }); continue; }
    const bytes = statSync(path).size;
    if (typeof sample.bytes === 'number' && bytes !== sample.bytes) {
      audio.set(sample.id, { ok: false, reason: `bytes mismatch (expected ${sample.bytes} got ${bytes})`, path });
      continue;
    }
    if (hash && sha256File(path) !== sample.sha256) { audio.set(sample.id, { ok: false, reason: 'sha256 mismatch', path }); continue; }
    audio.set(sample.id, { ok: true, path });
  }
  return audio;
}

export function aggregate(rows, models, arms, expectedRows = rows.length) {
  const key = (modelId, arm) => `${modelId}\u0000${arm}`;
  const buckets = new Map();
  for (const model of models) for (const { arm } of arms) buckets.set(key(model.id, arm), { modelId: model.id, arm, total: 0, ok: 0, noSpeech: 0, notEvaluated: 0, error: 0, contextEcho: 0, emptyOutput: 0 });
  for (const row of rows) {
    const bucket = buckets.get(key(row.model, row.arm)); if (!bucket) continue;
    bucket.total += 1;
    if (row.contextEcho) bucket.contextEcho += 1;
    if (row.emptyOutput) bucket.emptyOutput += 1;
    if (row.status === 'ok') bucket.ok += 1;
    else if (row.status === 'no-speech') bucket.noSpeech += 1;
    else if (row.status === 'not-evaluated') bucket.notEvaluated += 1;
    else bucket.error += 1;
  }
  const armsReport = [...buckets.values()].map((bucket) => ({ ...bucket, completed: bucket.total > 0 && bucket.ok + bucket.noSpeech === bucket.total }));
  const totals = { expectedRows, rows: rows.length, ok: 0, noSpeech: 0, notEvaluated: 0, error: 0 };
  for (const bucket of armsReport) { totals.ok += bucket.ok; totals.noSpeech += bucket.noSpeech; totals.notEvaluated += bucket.notEvaluated; totals.error += bucket.error; }
  return { arms: armsReport, totals, completedArms: armsReport.filter((bucket) => bucket.completed).length };
}

export async function runValidation(opts, deps = {}) {
  const log = deps.log || (() => {});
  const readJson = deps.readJson || ((path) => JSON.parse(readFileSync(path, 'utf8')));
  const manifest = opts.manifestData ?? readJson(opts.manifestPath);
  const modelsManifest = opts.modelsManifestData ?? readJson(opts.modelsManifestPath || join(dirname(opts.manifestPath), 'models.json'));
  const models = selectQwenModels(modelsManifest);
  if (models.length === 0) throw new Error('models.json carries no Qwen3-ASR entries');
  const samples = (manifest.samples || []).slice(0, opts.limit > 0 ? opts.limit : undefined);
  if (samples.length === 0) throw new Error('manifest carries no samples');
  const contexts = loadContexts({ dataRoot: opts.dataRoot, contextsDir: opts.contextsDir, tier: opts.hotwordsTier });
  const arms = contexts.arms;
  const host = deps.hostInfo || hostInfo;

  const runtimeProbe = deps.probeRuntime
    ? await deps.probeRuntime(opts)
    : opts.runtime === 'vllm' || (opts.runtime === 'auto' && opts.endpoint)
      ? await probeVllmRuntime(opts)
      : probeTransformersRuntime({ python: opts.python });

  const audio = deps.verifyAudio ? deps.verifyAudio(samples, opts.dataRoot) : verifyCorpusAudio(samples, opts.dataRoot, opts.hashWeights);
  const transports = new Map();
  const modelRuns = [];
  for (const model of models) {
    const weights = deps.verifyWeights ? deps.verifyWeights(model) : verifyModelWeights(model, { modelsDir: opts.modelsDir, hash: opts.hashWeights });
    const blockers = [];
    if (!runtimeProbe.available) blockers.push(runtimeProbe.reason || 'GPU/runtime unavailable');
    for (const problem of weights.problems) blockers.push(`${problem} (weights are never downloaded by this harness)`);
    modelRuns.push({ model, weights, blockers });
    if (blockers.length > 0) continue;
    const transport = deps.makeTransport
      ? deps.makeTransport({ model, opts, runtimeProbe })
      : runtimeProbe.kind === 'vllm'
        ? createVllmTransport({ endpoint: opts.endpoint, modelName: model.hfRepo, maxTokens: opts.maxNewTokens, apiKey: process.env.QWEN3_ASR_API_KEY })
        : createTransformersTransport({ modelPath: dirname(weights.files.find((file) => file.present)?.path || join(opts.modelsDir, model.id, 'model')), python: opts.python, maxNewTokens: opts.maxNewTokens });
    transports.set(model.id, transport);
  }

  const jobs = planJobs(samples, models, arms);
  let rows = [];
  let network = { requests: 0 };
  for (const run of modelRuns) {
    const modelJobs = jobs.filter((job) => job.model.id === run.model.id);
    if (run.blockers.length > 0) {
      const reason = `not-evaluated: ${run.blockers.join('; ')}`;
      log(`${run.model.id}: ${reason}`);
      rows.push(...notEvaluatedRows(modelJobs, reason));
      continue;
    }
    const result = await executeJobs({ jobs: modelJobs, transports, audio, log });
    rows.push(...result.rows);
    network.requests += result.network.requests;
  }
  for (const transport of transports.values()) if (typeof transport.close === 'function') await transport.close();

  const aggregateResult = aggregate(rows, models, arms, samples.length * models.length * arms.length);
  const audioProblems = samples
    .map((sample) => ({ sampleId: sample.id, reason: audio.get(sample.id)?.ok ? null : audio.get(sample.id)?.reason || 'unavailable' }))
    .filter((entry) => entry.reason !== null);
  const scriptPath = process.argv[1] ? process.argv[1].replace(`${process.cwd()}/`, '') : 'experiments/voice-model-validation/qwen3-asr/run.mjs';
  const report = {
    schemaVersion: 1,
    task: 'gap-voice-validation-qwen3-asr',
    corpusId: manifest.corpusId ?? null,
    promptVersion: PROMPT_VERSION,
    instruction: BASE_INSTRUCTION,
    generatedAt: new Date().toISOString(),
    command: ['node', scriptPath, ...process.argv.slice(2)],
    host: host(),
    corpus: {
      manifest: opts.manifestPath,
      samples: samples.length,
      audioVerified: samples.length - audioProblems.length,
      audioProblems,
    },
    runtime: runtimeProbe.kind ? { kind: runtimeProbe.kind, available: runtimeProbe.available, reason: runtimeProbe.reason ?? null } : { kind: null, available: false },
    network: { requests: network.requests, external: false, note: 'no external requests; audio is only sent to a loopback vLLM endpoint when that runtime is selected' },
    weightsPolicy: 'local checkpoints only; sha256/bytes verified against models.json; missing or mismatching weights are not-evaluated, never downloaded',
    models: modelRuns.map((run) => ({ id: run.model.id, revision: run.model.revision, hfRepo: run.model.hfRepo, runtime: run.model.runtime, weights: run.weights.files, weightsOk: run.weights.ok, blockers: run.blockers })),
    arms: aggregateResult.arms,
    totals: aggregateResult.totals,
    completedArms: aggregateResult.completedArms,
    notEvaluatedReasons: [...new Set(rows.filter((row) => row.status === 'not-evaluated').map((row) => row.error))],
    note: 'not-evaluated arms are not evidence of model quality and do not count toward completion (PREREG §6); CPU latency is not production latency',
  };
  return { rows, report };
}

function outputBase(outPath) {
  return outPath.endsWith('.jsonl') ? outPath.slice(0, -'.jsonl'.length) : outPath;
}

function writeOutputs(opts, rows, report, logLines) {
  mkdirSync(dirname(opts.outPath), { recursive: true });
  writeFileSync(opts.outPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  const base = outputBase(opts.outPath);
  const reportPath = `${base}.report.json`;
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const logPath = `${base}.run.log`;
  writeFileSync(logPath, `${logLines.join('\n')}\n`);
  return { reportPath, logPath };
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`qwen3-asr: ${error.message}\n`);
    return 2;
  }
  const logLines = [];
  const log = (line) => { logLines.push(`${new Date().toISOString()} ${line}`); };
  try {
    const { rows, report } = await runValidation(opts, { log });
    const paths = writeOutputs(opts, rows, report, logLines);
    const { totals, completedArms } = report;
    process.stdout.write(`qwen3-asr: ${rows.length} rows -> ${opts.outPath} (ok=${totals.ok} no-speech=${totals.noSpeech} not-evaluated=${totals.notEvaluated} error=${totals.error})\n`);
    process.stdout.write(`qwen3-asr: completed arms ${completedArms}/${report.arms.length} — not-evaluated arms do not count (PREREG §6)\n`);
    for (const reason of report.notEvaluatedReasons) process.stdout.write(`qwen3-asr: ${reason}\n`);
    process.stdout.write(`qwen3-asr: report ${paths.reportPath}; log ${paths.logPath}\n`);
    if (opts.json) process.stdout.write(`${JSON.stringify(report)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`qwen3-asr: ${error.stack || error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}
