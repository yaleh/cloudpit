#!/usr/bin/env node
/**
 * MOSS-Transcribe-Diarize 0.9B harness for the frozen voice-validation corpus (GOAL-066).
 *
 * WHAT THIS IS. A read-only experiment. It verifies the frozen manifest, the external model files,
 * the PREREG-pinned context packs and the external audio hashes; then it runs every sample under
 * the two declared arms (no-hotwords / hotwords) against a LOCAL, already-running OpenAI-compatible
 * transcription server and writes one JSONL row per sample x arm.
 *
 * WHAT THIS IS NOT. It never downloads weights, never calls any non-localhost URL
 * (`assertLocalUrl`), never touches `server/`, `src/`, `shared/` or `package.json`, and never
 * rewrites the PREREG. Weights live outside the repo under `--models`.
 *
 * RUNTIME. MOSS is served through `POST /v1/audio/transcriptions` (not chat-audio). Start a local
 * transformers / vLLM / SGLang-Omni OpenAI-compatible server yourself and pass `--base-url
 * http://127.0.0.1:<port>`; the harness will not spawn or download a runtime. When no server is
 * reachable, or the weights are absent (this harness never downloads them), the affected arms are
 * recorded as `not-evaluated: GPU/runtime unavailable (...)` — PREREG §6 — with prompt/rawText/
 * normalizedText fields still present so the hotword prompt construction is auditable.
 *
 * FAIL-CLOSED. A present-but-corrupt model file (bytes/sha256 mismatch), a context pack that no
 * longer matches the PREREG pin, or an unreadable manifest stops the run with exit 2 and no rows.
 * Missing weights are not corruption: they are recorded per arm as not-evaluated with exit 0, as
 * the task's AC1 and PREREG §6 require.
 *
 * Usage (the task's AC1 command):
 *   node experiments/voice-model-validation/moss/run.mjs \
 *     --manifest experiments/voice-model-validation/manifest/voice-corpus.json \
 *     --models /data/home/yale/models/voice-validation \
 *     --out /data/home/yale/voice-validation-data/out/moss.jsonl
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import {
  DEFAULT_ARMS, PROMPT_VERSION, assertHotwordsInPrompt, buildPrompt, loadContextPack, resolveArmTier,
} from './prompt.mjs';
import { hasDiarizationArtifacts, normalizeOutput } from './normalize.mjs';
import { parsePrereg } from '../check-prereg.mjs';

export const DEFAULT_MODEL_ID = 'moss-transcribe-diarize-0.9b';
export const DEFAULT_MODELS_DIR = '/data/home/yale/models/voice-validation';
export const DEFAULT_DATA_ROOT = '/data/home/yale/voice-validation-data';
export const DEFAULT_HOTWORDS_TIER = 'oracle-hotwords';
/** AC5 pins this exact phrase; keep it the prefix of every runtime-unavailable reason. */
export const RUNTIME_UNAVAILABLE_PREFIX = 'not-evaluated: GPU/runtime unavailable';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const VALUE_FLAGS = new Set([
  '--manifest', '--models', '--data-root', '--out', '--arms', '--hotwords-tier',
  '--base-url', '--server-pid', '--timeout-ms', '--limit',
]);
const BOOLEAN_FLAGS = new Set(['--no-context-hash-check']);

export function parseArgs(argv) {
  const opts = {
    manifest: null,
    models: process.env.VOICE_VALIDATION_MODELS_DIR || DEFAULT_MODELS_DIR,
    dataRoot: process.env.VOICE_VALIDATION_DATA_DIR || DEFAULT_DATA_ROOT,
    out: null,
    arms: [...DEFAULT_ARMS],
    hotwordsTier: DEFAULT_HOTWORDS_TIER,
    baseUrl: null,
    serverPid: null,
    timeoutMs: 600000,
    limit: 0,
    noContextHashCheck: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`unexpected argument ${token}`);
    const eq = token.indexOf('=');
    const flag = eq >= 0 ? token.slice(0, eq) : token;
    let value = eq >= 0 ? token.slice(eq + 1) : undefined;
    if (BOOLEAN_FLAGS.has(flag)) {
      if (value !== undefined) throw new Error(`${flag} takes no value`);
      opts.noContextHashCheck = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new Error(`unknown flag ${flag}`);
    if (value === undefined) {
      value = argv[i + 1];
      i += 1;
      if (value === undefined) throw new Error(`${flag} needs a value`);
    }
    switch (flag) {
      case '--manifest': opts.manifest = value; break;
      case '--models': opts.models = value; break;
      case '--data-root': opts.dataRoot = value; break;
      case '--out': opts.out = value; break;
      case '--arms': opts.arms = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--hotwords-tier': opts.hotwordsTier = value; break;
      case '--base-url': opts.baseUrl = value; break;
      case '--server-pid': opts.serverPid = Number(value); break;
      case '--timeout-ms': opts.timeoutMs = Number(value); break;
      case '--limit': opts.limit = Number(value); break;
      default: throw new Error(`unhandled flag ${flag}`);
    }
  }
  if (!opts.manifest) throw new Error('--manifest is required');
  if (!opts.out) throw new Error('--out is required');
  if (opts.arms.length === 0) throw new Error('--arms must name at least one arm');
  for (const arm of opts.arms) resolveArmTier(arm, opts.hotwordsTier);
  return opts;
}

/** Refuse any URL that is not loopback: this harness makes no external requests. */
export function assertLocalUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:') throw new Error(`refusing non-http base URL ${url}`);
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`refusing non-local base URL ${url}: this harness makes no external requests`);
  }
  return parsed;
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function sha256File(path) {
  return sha256Hex(readFileSync(path));
}

export function quantOf(model) {
  for (const file of model.files ?? []) {
    const match = file.filename.match(/-(Q\d(?:_[A-Z0-9]+)*)\.gguf$/i);
    if (match) return match[1];
  }
  return null;
}

/**
 * Verify model files against manifest/models.json.
 *  - `missing`  -> weights not fetched (harness never downloads) => not-evaluated arms;
 *  - `mismatch` -> present but wrong bytes/sha => fail-closed (exit 2), never transcribed;
 *  - `ok`.
 */
export function verifyModelFiles(model, modelsDir) {
  const errors = [];
  const files = [];
  let anyMissing = false;
  let anyMismatch = false;
  for (const file of model.files ?? []) {
    const path = join(modelsDir, model.id, file.filename);
    if (!existsSync(path)) {
      anyMissing = true;
      errors.push(`missing ${path}`);
      files.push({ filename: file.filename, path, sha256: file.sha256, bytes: file.bytes, present: false });
      continue;
    }
    const bytes = statSync(path).size;
    const sha256 = sha256File(path);
    if (bytes !== file.bytes) {
      anyMismatch = true;
      errors.push(`${file.filename}: ${bytes} bytes, expected ${file.bytes}`);
    }
    if (sha256 !== file.sha256) {
      anyMismatch = true;
      errors.push(`${file.filename}: sha256 ${sha256}, expected ${file.sha256}`);
    }
    files.push({ filename: file.filename, path, sha256, bytes, present: true });
  }
  const status = anyMismatch ? 'mismatch' : anyMissing ? 'missing' : 'ok';
  return { status, ok: status === 'ok', errors, files };
}

/** Verify every audio file this run will feed the model against the frozen manifest. */
export function verifyAudioSample(sample, dataRoot) {
  const path = join(dataRoot, sample.audio);
  if (!existsSync(path)) return { ok: false, reason: `missing ${path}` };
  const bytes = statSync(path).size;
  if (bytes !== sample.bytes) return { ok: false, reason: `${bytes} bytes, expected ${sample.bytes}` };
  const sha256 = sha256File(path);
  if (sha256 !== sample.sha256) return { ok: false, reason: `sha256 ${sha256}, expected ${sample.sha256}` };
  return { ok: true, path, sha256, bytes };
}

/** Load the arms' context packs and re-verify them against the PREREG freeze table. */
export function verifyContexts(dataRoot, tiers, preregPath) {
  const prereg = parsePrereg(readFileSync(preregPath, 'utf8'));
  const pinned = new Map(prereg.contexts.map((entry) => [entry.tier, entry.sha256]));
  const packs = {};
  for (const tier of tiers) {
    const pack = loadContextPack(dataRoot, tier);
    const sha256 = sha256File(pack.path);
    const expected = pinned.get(tier);
    if (!expected) throw new Error(`PREREG does not pin context tier ${tier}`);
    if (sha256 !== expected) throw new Error(`context pack ${pack.path} sha256 ${sha256}, PREREG pins ${expected}`);
    packs[tier] = { ...pack, sha256 };
  }
  return packs;
}

/** GPU presence; a reading only, never a gate (CPU is allowed, it just cannot run MOSS here). */
export function detectGpu() {
  const deviceNodes = ['/dev/nvidia0', '/dev/kfd'].filter((path) => existsSync(path));
  const smi = spawnSync('nvidia-smi', ['-L'], { encoding: 'utf8', timeout: 10000 });
  const devices = smi.status === 0 ? smi.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
  return { available: deviceNodes.length > 0 || devices.length > 0, deviceNodes, devices };
}

/** Probe the python ASR stack so the report can name why the runtime is unavailable. */
export function probePythonRuntime() {
  const python = spawnSync('python3', [
    '-c',
    'import sys; print(sys.version.split()[0]); import torch; print("torch", torch.__version__); import transformers; print("transformers", transformers.__version__)',
  ], { encoding: 'utf8', timeout: 30000 });
  const output = `${python.stdout || ''}${python.stderr || ''}`.trim();
  return {
    ok: python.status === 0,
    status: python.status,
    versions: python.status === 0 ? output.split('\n').map((line) => line.trim()) : null,
    error: python.status === 0 ? null : (output.split('\n').filter(Boolean).slice(-1)[0] ?? `python3 exited ${python.status}`),
  };
}

/** Build the runtime reading. A local server URL is the only runnable shape this harness accepts. */
export function probeRuntime({ baseUrl, serverPid }) {
  const gpu = detectGpu();
  const python = probePythonRuntime();
  const localUrl = baseUrl ? assertLocalUrl(baseUrl) : null;
  return {
    mode: localUrl ? 'local-openai-transcription' : 'unavailable',
    available: Boolean(localUrl),
    baseUrl: localUrl ? baseUrl.replace(/\/+$/, '') : null,
    serverPid: serverPid ?? null,
    gpu,
    python,
  };
}

/** The exact AC5 reason string, with the concrete blockers listed. */
export function runtimeUnavailableReason({ modelStatus, modelPaths, runtime }) {
  const details = [];
  if (modelStatus === 'missing') details.push(`model weights missing at ${modelPaths.join(', ')}`);
  if (!runtime.available) {
    if (!runtime.gpu.available) details.push('no GPU detected');
    if (!runtime.python.ok) details.push(`transformers/torch unavailable (${runtime.python.error})`);
    else details.push('transformers present but no local server (pass --base-url)');
  }
  return `${RUNTIME_UNAVAILABLE_PREFIX} (${details.join('; ')})`;
}

export function buildRecord({
  sample, arm, model, mainFile, promptText, status,
  rawText = '', normalizedText = '', latencyMs = null, peakRss = null, error = null,
}) {
  return {
    sampleId: sample.id,
    arm,
    modelId: model.id,
    modelFamily: model.family,
    modelRevision: model.revision,
    modelSha256: mainFile?.sha256 ?? null,
    quant: quantOf(model),
    promptVersion: PROMPT_VERSION,
    promptText,
    promptSha256: sha256Hex(promptText),
    status,
    rawText,
    normalizedText,
    latencyMs,
    peakRss,
    error,
    durationSec: sample.durationSec ?? null,
  };
}

/** Every row keeps both readings and the prompt text; normalizedText never carries artifacts. */
export function assertRecordShape(record) {
  if (typeof record.rawText !== 'string' || typeof record.normalizedText !== 'string') {
    throw new Error(`record ${record.sampleId}/${record.arm} must keep rawText and normalizedText`);
  }
  if (typeof record.promptText !== 'string' || record.promptText.length === 0) {
    throw new Error(`record ${record.sampleId}/${record.arm} must keep its prompt text`);
  }
  if (hasDiarizationArtifacts(record.normalizedText)) {
    throw new Error(`record ${record.sampleId}/${record.arm} normalizedText still has timestamps/speaker labels`);
  }
}

export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
    this.body = String(body);
  }
}

async function requestTranscript({ baseUrl, sample, audioPath, model, promptText, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(audioPath)], { type: 'audio/wav' }), `${sample.id}.wav`);
    form.append('model', model.id);
    form.append('prompt', promptText);
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('language', 'zh');
    const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    const raw = await response.text();
    const latencyMs = Math.round(performance.now() - started);
    if (!response.ok) throw new HttpError(response.status, raw);
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error(`non-JSON response: ${raw.slice(0, 200)}`);
    }
    const text = typeof json?.text === 'string'
      ? json.text
      : typeof json?.transcription === 'string'
        ? json.transcription
        : '';
    return { text, latencyMs };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`request timed out after ${timeoutMs} ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function peakRssMb(pid) {
  if (!pid) return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/^VmRSS:\s+(\d+) kB/m);
    return match ? Math.round(Number(match[1]) / 1024) : null;
  } catch {
    return null;
  }
}

function overallStatus(counts, expected) {
  const evaluated = counts.ok + counts.noSpeech;
  if (evaluated === expected) return 'evaluated';
  if (evaluated === 0) return 'not-evaluated';
  return 'partial';
}

function writeReport({ out, metadata, counts, expectedRecords, runtimeReason }) {
  const lines = [
    '# MOSS-Transcribe-Diarize 0.9B — voice-validation run report',
    '',
    `- task: gap-voice-validation-moss`,
    `- status: ${metadata.status}`,
    `- arms: ${metadata.arms.join(', ')} (hotwords tier: ${metadata.hotwordsTier})`,
    `- samples: ${metadata.samples}; expected records: ${expectedRecords}; written: ${metadata.records}`,
    `- evaluated (ok + no-speech): ${counts.ok + counts.noSpeech}; not-evaluated: ${counts.notEvaluated}`,
    `- promptVersion: ${metadata.promptVersion}`,
    `- model: ${metadata.model.id} revision ${metadata.model.revision} (${metadata.model.status})`,
  ];
  if (runtimeReason) lines.push(`- reason: ${runtimeReason}`);
  if (!metadata.runtime.available) lines.push('- runtime availability: unavailable (no transcription request was made)');
  lines.push(
    '',
    'Not-evaluated arms are NOT counted as completed and do not enter any go/no-go set (PREREG §6).',
    'CPU latency is not production latency; no local latency reading was produced when not-evaluated.',
    '',
    '## Reproduce',
    '',
    '```bash',
    metadata.reproCommand,
    '```',
    '',
  );
  writeFileSync(`${out}.report.md`, `${lines.join('\n')}\n`);
}

export async function runExperiment(opts) {
  const manifest = JSON.parse(readFileSync(opts.manifest, 'utf8'));
  if (!Array.isArray(manifest.samples) || manifest.samples.length === 0) throw new Error('manifest has no samples');
  const modelsManifest = JSON.parse(readFileSync(join(dirname(opts.manifest), 'models.json'), 'utf8'));
  const model = (modelsManifest.models || []).find((entry) => entry.id === (opts.model ?? DEFAULT_MODEL_ID));
  if (!model) throw new Error(`model ${opts.model ?? DEFAULT_MODEL_ID} is not declared in models.json`);

  // Frozen context packs: verified against the PREREG table before anything else runs.
  const tiers = [...new Set(opts.arms.map((arm) => resolveArmTier(arm, opts.hotwordsTier)))];
  const preregPath = opts.preregPath ?? join(dirname(opts.manifest), '..', 'PREREG.md');
  const packs = opts.noContextHashCheck
    ? Object.fromEntries(tiers.map((tier) => [tier, loadContextPack(opts.dataRoot, tier)]))
    : verifyContexts(opts.dataRoot, tiers, preregPath);

  const modelVerification = verifyModelFiles(model, opts.models);
  if (modelVerification.status === 'mismatch') {
    throw new Error(`model verification failed (fail-closed): ${modelVerification.errors.join('; ')}`);
  }
  const mainFile = modelVerification.files.find((file) => /\.safetensors$/i.test(file.filename))
    ?? modelVerification.files[0]
    ?? { sha256: model.files?.[0]?.sha256 ?? null };
  const modelPaths = modelVerification.files.map((file) => file.path);

  const runtime = probeRuntime({ baseUrl: opts.baseUrl, serverPid: opts.serverPid });
  const samples = opts.limit > 0 ? manifest.samples.slice(0, opts.limit) : manifest.samples;
  const expectedRecords = samples.length * opts.arms.length;
  const startedAt = new Date().toISOString();

  const prompts = {};
  for (const arm of opts.arms) {
    const tier = resolveArmTier(arm, opts.hotwordsTier);
    const hotwords = packs[tier].hotwords;
    const promptText = buildPrompt(hotwords);
    assertHotwordsInPrompt(promptText, hotwords);
    prompts[arm] = { tier, hotwords, promptText };
  }

  const records = [];
  const counts = { ok: 0, noSpeech: 0, notEvaluated: 0 };
  const blockReason = modelVerification.status === 'missing' || !runtime.available
    ? runtimeUnavailableReason({ modelStatus: modelVerification.status, modelPaths, runtime })
    : null;

  for (const sample of samples) {
    const audio = blockReason ? { ok: false, reason: blockReason } : verifyAudioSample(sample, opts.dataRoot);
    for (const arm of opts.arms) {
      const { promptText } = prompts[arm];
      if (blockReason || !audio.ok) {
        const reason = blockReason ?? `not-evaluated: audio ${audio.reason}`;
        const record = buildRecord({ sample, arm, model, mainFile, promptText, status: 'not-evaluated', error: reason });
        assertRecordShape(record);
        records.push(record);
        counts.notEvaluated += 1;
        continue;
      }
      let result = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 2 && !result; attempt += 1) {
        try {
          result = await requestTranscript({
            baseUrl: runtime.baseUrl, sample, audioPath: audio.path, model, promptText,
            timeoutMs: opts.timeoutMs,
          });
        } catch (error) {
          lastError = error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        }
      }
      const peakRss = peakRssMb(runtime.serverPid);
      if (!result) {
        const record = buildRecord({
          sample, arm, model, mainFile, promptText, status: 'not-evaluated', peakRss,
          error: `not-evaluated: request failed: ${lastError?.message ?? 'unknown'}`,
        });
        assertRecordShape(record);
        records.push(record);
        counts.notEvaluated += 1;
        continue;
      }
      const normalized = normalizeOutput(result.text);
      const record = buildRecord({
        sample, arm, model, mainFile, promptText,
        status: normalized.empty ? 'no-speech' : 'ok',
        rawText: normalized.rawText,
        normalizedText: normalized.normalizedText,
        latencyMs: result.latencyMs,
        peakRss,
        error: normalized.empty ? 'NO_SPEECH' : null,
      });
      assertRecordShape(record);
      records.push(record);
      if (normalized.empty) counts.noSpeech += 1;
      else counts.ok += 1;
    }
  }

  if (records.length !== expectedRecords) {
    throw new Error(`wrote ${records.length} rows, expected ${expectedRecords}`);
  }

  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);

  const status = overallStatus(counts, expectedRecords);
  const metadata = {
    task: 'gap-voice-validation-moss',
    corpusId: manifest.corpusId ?? null,
    status,
    arms: opts.arms,
    hotwordsTier: opts.hotwordsTier,
    promptVersion: PROMPT_VERSION,
    promptTiers: Object.fromEntries(opts.arms.map((arm) => [arm, {
      tier: prompts[arm].tier,
      hotwords: prompts[arm].hotwords.length,
      promptSha256: sha256Hex(prompts[arm].promptText),
    }])),
    model: {
      id: model.id,
      family: model.family,
      revision: model.revision,
      quant: quantOf(model),
      status: modelVerification.status,
      errors: modelVerification.errors,
      files: modelVerification.files.map(({ filename, sha256, bytes, present }) => ({ filename, sha256, bytes, present })),
    },
    runtime,
    hardware: {
      cpus: os.cpus().length,
      totalmemBytes: os.totalmem(),
      platform: process.platform,
      arch: process.arch,
      gpu: runtime.gpu,
    },
    manifest: opts.manifest,
    modelsDir: opts.models,
    dataRoot: opts.dataRoot,
    samples: samples.length,
    records: records.length,
    expectedRecords,
    counts,
    evaluatedArms: opts.arms.filter((arm) => records.some((row) => row.arm === arm && (row.status === 'ok' || row.status === 'no-speech'))),
    notEvaluatedArms: opts.arms.filter((arm) => !records.some((row) => row.arm === arm && (row.status === 'ok' || row.status === 'no-speech'))),
    blockReason,
    startedAt,
    finishedAt: new Date().toISOString(),
    // Repo-relative on purpose: evidence outlives the worker worktree, and a pinned worktree path
    // would be unreproducible after fan-in cleanup.
    reproCommand: `node experiments/voice-model-validation/moss/run.mjs --manifest ${opts.manifest} --models ${opts.models} --out ${opts.out}`,
    reproNote: 'run from the repository root',
  };
  writeFileSync(`${opts.out}.run.json`, `${JSON.stringify(metadata, null, 2)}\n`);
  writeReport({ out: opts.out, metadata, counts, expectedRecords, runtimeReason: blockReason });

  return {
    ok: records.length === expectedRecords,
    out: opts.out,
    metadata: `${opts.out}.run.json`,
    report: `${opts.out}.report.md`,
    status,
    records: records.length,
    expected: expectedRecords,
    counts,
    evaluatedArms: metadata.evaluatedArms,
    notEvaluatedArms: metadata.notEvaluatedArms,
    reason: blockReason,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve()
    .then(() => runExperiment(parseArgs(process.argv.slice(2))))
    .then((summary) => process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`))
    .catch((error) => {
      process.stderr.write(`moss harness: ${error.message}\n`);
      process.exit(2);
    });
}
