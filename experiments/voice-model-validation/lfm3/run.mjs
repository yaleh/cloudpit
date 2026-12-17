#!/usr/bin/env node
/**
 * LFM3-Omni-2B / LFM3-Audio-2B harness for the frozen voice-validation corpus (GOAL-066).
 *
 * WHAT THIS IS. A read-only experiment: it verifies the frozen manifest, the external model files
 * and the PREREG-pinned context packs, starts a LOCAL llama.cpp server, runs every sample under the
 * two declared arms (no-context / oracle-hotwords), and writes one JSONL row per sample x arm.
 *
 * WHAT THIS IS NOT. It never downloads weights, never calls `/tts`, never touches `server/`, `src/`,
 * `shared/` or `package.json`, and never sends a request outside localhost (`assertLocalUrl`).
 *
 * FAIL-CLOSED. Model files missing / bytes / sha256 mismatched => exit 2, no output. An audio file
 * that no longer matches the manifest, a request failure, or a runtime that rejects `input_audio`
 * is recorded as `not-evaluated` (PREREG §6), never as a successful empty transcript.
 *
 * Usage (the task's AC1 command):
 *   node experiments/voice-model-validation/lfm3/run.mjs \
 *     --manifest experiments/voice-model-validation/manifest/voice-corpus.json \
 *     --models /data/home/yale/models/voice-validation \
 *     --out /data/home/yale/voice-validation-data/out/lfm3.jsonl
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import net from 'node:net';
import os from 'node:os';
import { ARM_DEFS, DEFAULT_ARMS, PROMPT_VERSION, buildChatBody, loadContextPack, systemPromptFor } from './prompt.mjs';
import { normalizeOutput } from './normalize.mjs';
import { parsePrereg } from '../check-prereg.mjs';

export const DEFAULT_MODEL_ID = 'lfm3-omni-2b-gguf';
export const AUDIO_UNSUPPORTED_REASON = 'not-evaluated: llama.cpp chat audio field unsupported';
export const DEFAULT_MODELS_DIR = '/data/home/yale/models/voice-validation';
export const DEFAULT_DATA_ROOT = '/data/home/yale/voice-validation-data';
const KNOWN_SERVER = '/data/home/yale/tools/llama-b11960/llama-server';
const SERVER_BOOT_TIMEOUT_MS = 300000;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const VALUE_FLAGS = new Set([
  '--manifest', '--models', '--data-root', '--out', '--model', '--arms', '--base-url',
  '--server-bin', '--server-pid', '--port', '--threads', '--timeout-ms', '--limit',
]);
const BOOLEAN_FLAGS = new Set(['--no-context-hash-check', '--keep-server']);

export function parseArgs(argv) {
  const opts = {
    manifest: null,
    models: process.env.VOICE_VALIDATION_MODELS_DIR || DEFAULT_MODELS_DIR,
    dataRoot: process.env.VOICE_VALIDATION_DATA_DIR || DEFAULT_DATA_ROOT,
    out: null,
    model: DEFAULT_MODEL_ID,
    arms: [...DEFAULT_ARMS],
    baseUrl: null,
    serverBin: process.env.VOICE_VALIDATION_LLAMA_SERVER || null,
    serverPid: null,
    port: null,
    threads: 16,
    timeoutMs: 600000,
    limit: 0,
    noContextHashCheck: false,
    keepServer: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`unexpected argument ${token}`);
    const eq = token.indexOf('=');
    const flag = eq >= 0 ? token.slice(0, eq) : token;
    let value = eq >= 0 ? token.slice(eq + 1) : undefined;
    if (BOOLEAN_FLAGS.has(flag)) {
      if (value !== undefined) throw new Error(`${flag} takes no value`);
      opts[flag === '--keep-server' ? 'keepServer' : 'noContextHashCheck'] = true;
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
      case '--model': opts.model = value; break;
      case '--arms': opts.arms = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--base-url': opts.baseUrl = value; break;
      case '--server-bin': opts.serverBin = value; break;
      case '--server-pid': opts.serverPid = Number(value); break;
      case '--port': opts.port = Number(value); break;
      case '--threads': opts.threads = Number(value); break;
      case '--timeout-ms': opts.timeoutMs = Number(value); break;
      case '--limit': opts.limit = Number(value); break;
      default: throw new Error(`unhandled flag ${flag}`);
    }
  }
  if (!opts.manifest) throw new Error('--manifest is required');
  if (!opts.out) throw new Error('--out is required');
  if (opts.arms.length === 0) throw new Error('--arms must name at least one arm');
  for (const arm of opts.arms) if (!ARM_DEFS[arm]) throw new Error(`unknown arm ${arm}`);
  return opts;
}

export function assertLocalUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:') throw new Error(`refusing non-http base URL ${url}`);
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(`refusing non-local base URL ${url}: this harness makes no external requests`);
  }
  return parsed;
}

export function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

export function quantOf(model) {
  for (const file of model.files) {
    const match = file.filename.match(/-(Q\d(?:_[A-Z0-9]+)*)\.gguf$/i);
    if (match) return match[1];
  }
  return null;
}

export async function verifyModelFiles(model, modelsDir) {
  const errors = [];
  const files = [];
  for (const file of model.files) {
    const path = join(modelsDir, model.id, file.filename);
    if (!existsSync(path)) {
      errors.push(`missing ${path}`);
      continue;
    }
    const bytes = statSync(path).size;
    if (bytes !== file.bytes) errors.push(`${file.filename}: ${bytes} bytes, expected ${file.bytes}`);
    const sha256 = await sha256File(path);
    if (sha256 !== file.sha256) errors.push(`${file.filename}: sha256 ${sha256}, expected ${file.sha256}`);
    files.push({ filename: file.filename, path, sha256, bytes });
  }
  return { ok: errors.length === 0, errors, files };
}

export async function verifyAudioSample(sample, dataRoot) {
  const path = join(dataRoot, sample.audio);
  if (!existsSync(path)) return { ok: false, reason: `missing ${path}` };
  const bytes = statSync(path).size;
  if (bytes !== sample.bytes) return { ok: false, reason: `${bytes} bytes, expected ${sample.bytes}` };
  const sha256 = await sha256File(path);
  if (sha256 !== sample.sha256) return { ok: false, reason: `sha256 ${sha256}, expected ${sample.sha256}` };
  return { ok: true, path, sha256, bytes };
}

export async function verifyContexts(dataRoot, arms, preregPath) {
  const prereg = parsePrereg(readFileSync(preregPath, 'utf8'));
  const pinned = new Map(prereg.contexts.map((c) => [c.tier, c.sha256]));
  const packs = {};
  for (const arm of arms) {
    const pack = loadContextPack(dataRoot, arm);
    const sha256 = await sha256File(pack.path);
    const expected = pinned.get(pack.tier);
    if (!expected) throw new Error(`PREREG does not pin context tier ${pack.tier}`);
    if (sha256 !== expected) throw new Error(`context pack ${pack.path} sha256 ${sha256}, PREREG pins ${expected}`);
    packs[arm] = { ...pack, sha256 };
  }
  return packs;
}

export function buildRecord({ sample, arm, model, status, text = '', rawText = '', latencyMs = null, peakRss = null, error = null }) {
  return {
    sampleId: sample.id,
    arm,
    modelId: model.id,
    modelFamily: model.family,
    modelRevision: model.revision,
    quant: quantOf(model),
    promptVersion: PROMPT_VERSION,
    status,
    text,
    rawText,
    latencyMs,
    peakRss,
    error,
    durationSec: sample.durationSec,
  };
}

export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}: ${String(body).slice(0, 300)}`);
    this.status = status;
    this.body = String(body);
  }
}

export function audioUnsupported(error) {
  return error instanceof HttpError && error.status === 400 && /audio input is not supported/i.test(error.body);
}

export async function requestCompletion({ baseUrl, body, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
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
    const message = json?.choices?.[0]?.message;
    const content = typeof message?.content === 'string'
      ? message.content
      : Array.isArray(message?.content)
        ? message.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
        : '';
    return { content, latencyMs, json };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`request timed out after ${timeoutMs} ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function findServerBinary(opts) {
  if (opts.serverBin) {
    if (!existsSync(opts.serverBin)) throw new Error(`llama-server not found at ${opts.serverBin}`);
    return opts.serverBin;
  }
  if (existsSync(KNOWN_SERVER)) return KNOWN_SERVER;
  const which = spawnSync('which', ['llama-server'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  throw new Error('llama-server not found: set VOICE_VALIDATION_LLAMA_SERVER or --server-bin');
}

export function serverVersion(bin) {
  const result = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  return `${result.stdout || ''}${result.stderr || ''}`.split('\n').map((l) => l.trim()).find(Boolean) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function stopServer(child, log) {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const deadline = Date.now() + 15000;
    while (child.exitCode === null && Date.now() < deadline) await sleep(200);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  log?.end();
}

export async function startServer({ bin, modelPath, mmprojPath, port, threads, logPath }) {
  const args = [
    '-m', modelPath, '--mmproj', mmprojPath, '--no-mmproj-offload', '--reasoning', 'off',
    '--temp', '0', '--host', '127.0.0.1', '--port', String(port), '-c', '16384', '-t', String(threads),
  ];
  const log = createWriteStream(logPath, { flags: 'a' });
  log.write(`\n=== ${new Date().toISOString()} ${bin} ${args.join(' ')}\n`);
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + SERVER_BOOT_TIMEOUT_MS;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      log.end();
      throw new Error(`llama-server exited with code ${child.exitCode}; see ${logPath}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return { child, pid: child.pid, args, baseUrl, stop: () => stopServer(child, log) };
    } catch (error) {
      lastError = error;
    }
    await sleep(1000);
  }
  child.kill('SIGKILL');
  log.end();
  throw new Error(`llama-server was not healthy within ${SERVER_BOOT_TIMEOUT_MS} ms (${lastError?.message ?? 'no response'}); see ${logPath}`);
}

class RssSampler {
  constructor(pid) {
    this.pid = pid;
    this.maxKb = null;
    this.timer = null;
  }

  reset() {
    this.maxKb = null;
  }

  start() {
    if (!this.pid) return;
    const tick = () => {
      try {
        const status = readFileSync(`/proc/${this.pid}/status`, 'utf8');
        const match = status.match(/^VmRSS:\s+(\d+) kB/m);
        if (match) this.maxKb = Math.max(this.maxKb ?? 0, Number(match[1]));
      } catch {
        // process gone: keep the last reading
      }
    };
    tick();
    this.timer = setInterval(tick, 200);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return this.maxKb;
  }
}

export async function runExperiment(opts) {
  const manifest = JSON.parse(readFileSync(opts.manifest, 'utf8'));
  if (!Array.isArray(manifest.samples) || manifest.samples.length === 0) throw new Error('manifest has no samples');
  const modelsManifest = JSON.parse(readFileSync(join(dirname(opts.manifest), 'models.json'), 'utf8'));
  const model = (modelsManifest.models || []).find((entry) => entry.id === opts.model);
  if (!model) throw new Error(`model ${opts.model} is not declared in models.json`);
  const verification = await verifyModelFiles(model, opts.models);
  if (!verification.ok) throw new Error(`model verification failed (fail-closed): ${verification.errors.join('; ')}`);
  const mainFile = verification.files.find((file) => !/^mmproj-/i.test(file.filename));
  const mmprojFile = verification.files.find((file) => /^mmproj-/i.test(file.filename));
  if (!mainFile || !mmprojFile) throw new Error('model needs one main GGUF and one mmproj GGUF');

  const preregPath = join(dirname(opts.manifest), '..', 'PREREG.md');
  const packs = opts.noContextHashCheck
    ? Object.fromEntries(opts.arms.map((arm) => [arm, loadContextPack(opts.dataRoot, arm)]))
    : await verifyContexts(opts.dataRoot, opts.arms, preregPath);

  const samples = opts.limit > 0 ? manifest.samples.slice(0, opts.limit) : manifest.samples;
  mkdirSync(dirname(opts.out), { recursive: true });

  let server = null;
  let serverBin = null;
  let version = null;
  let baseUrl = opts.baseUrl;
  if (baseUrl) {
    assertLocalUrl(baseUrl);
    baseUrl = baseUrl.replace(/\/+$/, '');
  } else {
    serverBin = findServerBinary(opts);
    version = serverVersion(serverBin);
    const port = opts.port ?? await freePort();
    server = await startServer({
      bin: serverBin,
      modelPath: mainFile.path,
      mmprojPath: mmprojFile.path,
      port,
      threads: opts.threads,
      logPath: `${opts.out}.server.log`,
    });
    baseUrl = server.baseUrl;
  }

  let props = null;
  try {
    const response = await fetch(`${baseUrl}/props`);
    if (response.ok) {
      const json = await response.json();
      props = {
        build_info: json.build_info ?? null,
        model_path: json.model_path ?? null,
        modalities: json.modalities ?? null,
        chat_template_sha256: json.chat_template
          ? createHash('sha256').update(String(json.chat_template)).digest('hex')
          : null,
      };
    }
  } catch {
    // /props is diagnostic only
  }

  const sampler = new RssSampler(server?.pid ?? opts.serverPid ?? null);
  sampler.start();
  const startedAt = new Date().toISOString();
  const records = [];
  const counts = { ok: 0, noSpeech: 0, notEvaluated: 0 };
  let halt = null;

  for (const sample of samples) {
    const audio = halt ? { ok: false, reason: halt } : await verifyAudioSample(sample, opts.dataRoot);
    for (const arm of opts.arms) {
      if (halt) {
        records.push(buildRecord({ sample, arm, model, status: 'not-evaluated', error: halt }));
        counts.notEvaluated += 1;
        continue;
      }
      if (!audio.ok) {
        records.push(buildRecord({ sample, arm, model, status: 'not-evaluated', error: `audio ${audio.reason}` }));
        counts.notEvaluated += 1;
        continue;
      }
      const body = buildChatBody({
        systemText: systemPromptFor(packs[arm].hotwords),
        audioBase64: readFileSync(audio.path).toString('base64'),
      });
      sampler.reset();
      let result = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 2 && !result; attempt += 1) {
        try {
          result = await requestCompletion({ baseUrl, body, timeoutMs: opts.timeoutMs });
        } catch (error) {
          lastError = error;
          if (audioUnsupported(error)) {
            halt = AUDIO_UNSUPPORTED_REASON;
            break;
          }
          if (attempt < 2) await sleep(2000 * attempt);
        }
      }
      const peakRss = sampler.maxKb === null ? null : Math.round(sampler.maxKb / 1024);
      if (halt) {
        records.push(buildRecord({ sample, arm, model, status: 'not-evaluated', error: halt, peakRss }));
        counts.notEvaluated += 1;
        continue;
      }
      if (!result) {
        records.push(buildRecord({
          sample, arm, model, status: 'not-evaluated', peakRss,
          error: `request failed: ${lastError?.message ?? 'unknown'}`,
        }));
        counts.notEvaluated += 1;
        continue;
      }
      const normalized = normalizeOutput(result.content);
      if (normalized.empty) {
        records.push(buildRecord({
          sample, arm, model, status: 'no-speech', error: 'NO_SPEECH',
          latencyMs: result.latencyMs, peakRss,
        }));
        counts.noSpeech += 1;
      } else {
        records.push(buildRecord({
          sample, arm, model, status: 'ok', text: normalized.text, rawText: normalized.rawText,
          latencyMs: result.latencyMs, peakRss,
        }));
        counts.ok += 1;
      }
    }
  }

  sampler.stop();
  if (server && !opts.keepServer) await server.stop();

  writeFileSync(opts.out, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  const expected = samples.length * opts.arms.length;
  const metadata = {
    task: 'gap-voice-validation-lfm3',
    corpusId: manifest.corpusId ?? null,
    arms: opts.arms,
    promptVersion: PROMPT_VERSION,
    model: {
      id: model.id,
      family: model.family,
      revision: model.revision,
      quant: quantOf(model),
      files: verification.files.map(({ filename, sha256, bytes }) => ({ filename, sha256, bytes })),
    },
    runtime: {
      serverBin,
      version,
      baseUrl,
      args: server?.args ?? null,
      pid: server?.pid ?? opts.serverPid ?? null,
      props,
    },
    hardware: {
      cpus: os.cpus().length,
      totalmemBytes: os.totalmem(),
      platform: process.platform,
      arch: process.arch,
    },
    manifest: opts.manifest,
    modelsDir: opts.models,
    dataRoot: opts.dataRoot,
    samples: samples.length,
    records: records.length,
    expectedRecords: expected,
    counts,
    startedAt,
    finishedAt: new Date().toISOString(),
    reproCommand: `node ${process.argv[1]} --manifest ${opts.manifest} --models ${opts.models} --out ${opts.out}`,
  };
  writeFileSync(`${opts.out}.run.json`, `${JSON.stringify(metadata, null, 2)}\n`);

  return {
    ok: records.length === expected,
    out: opts.out,
    metadata: `${opts.out}.run.json`,
    records: records.length,
    expected,
    counts,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runExperiment(parseArgs(process.argv.slice(2)))
    .then((summary) => process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`))
    .catch((error) => {
      process.stderr.write(`lfm3 harness: ${error.message}\n`);
      process.exit(2);
    });
}
