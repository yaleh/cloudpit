#!/usr/bin/env node
/**
 * ACP probe v2 — per-model `usage_update` measurement.
 *
 * Answers §8:
 *   1. `usage_update.used` semantics — reconcile against the same session's
 *      transcript tail (input, input+cache, input+cache+output).
 *   2. Pre-turn `used:0` timing — the event order shows whether the zero frame
 *      precedes or follows `session/prompt`.
 *   3. Whether `usage_update.size` varies per model — one turn per model in the
 *      `PROBE_MODELS` list (comma separated), `session/set_model` in between.
 *
 * Appends every event to disk immediately, so a wedged run still leaves a log.
 *
 * Usage: PROBE_MODELS="v4.1flash,gemini-4-hydrogen" node probe2.mjs out.jsonl
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const OUT = process.argv[2] ?? 'probe2-log.jsonl';
const MODELS = (process.env.PROBE_MODELS ?? '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const AGY = process.env.AGY_BIN ?? `${os.homedir()}/.local/bin/agy`;
const CWD = process.env.PROBE_CWD ?? '/tmp';
const TURN_TIMEOUT_MS = Number(process.env.PROBE_TURN_TIMEOUT_MS ?? 180_000);
const PROMPT_TEXT = process.env.PROBE_PROMPT ?? 'Reply with exactly ACP_OK';

fs.writeFileSync(OUT, '');
const t0 = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - t0) / 1e6;

function log(event) {
  fs.appendFileSync(OUT, `${JSON.stringify({ t: Math.round(now()), ...event })}\n`);
}

const child = spawn(AGY, ['acp', '--dangerously-skip-permissions'], {
  cwd: CWD,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});
log({ kind: 'spawn', pid: child.pid, agy: AGY, cwd: CWD });
child.stderr.on('data', (buf) => log({ kind: 'stderr', text: buf.toString().slice(0, 4000) }));
child.on('exit', (code, signal) => log({ kind: 'child-exit', code, signal }));

let nextId = 1;
const pending = new Map();
const notifications = [];

const rl = readline.createInterface({ input: child.stdout });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    log({ kind: 'unparsed', line: line.slice(0, 2000) });
    return;
  }
  if (frame.id !== undefined && !frame.method && pending.has(frame.id)) {
    log({ kind: 'response', id: frame.id, frame });
    pending.get(frame.id)(frame);
    pending.delete(frame.id);
    return;
  }
  if (frame.id !== undefined && frame.method) {
    log({ kind: 'agent-request', method: frame.method, id: frame.id, frame });
    write({ jsonrpc: '2.0', id: frame.id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } });
    log({ kind: 'client', method: 'agent-request-reply', id: frame.id });
    return;
  }
  log({ kind: 'notification', method: frame.method, update: frame.params?.update ?? null });
  notifications.push(frame);
});

function write(frame) {
  child.stdin.write(`${JSON.stringify(frame)}\n`);
}

function request(method, params, { timeoutMs = 120_000, label } = {}) {
  const id = nextId++;
  log({ kind: 'client', method, id, label, params });
  write({ jsonrpc: '2.0', id, method, params });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      log({ kind: 'timeout', method, id, label, timeoutMs });
      reject(new Error(`timeout: ${method} (${label ?? ''}) after ${timeoutMs}ms`));
    }, timeoutMs);
    pending.set(id, (frame) => {
      clearTimeout(timer);
      if (frame.error) reject(new Error(`${method} failed: ${JSON.stringify(frame.error)}`));
      else resolve(frame.result);
    });
  });
}

function usageSince(mark) {
  return notifications
    .slice(mark)
    .map((f) => f.params?.update)
    .filter((u) => u?.sessionUpdate === 'usage_update')
    .map((u) => ({ used: u.used, size: u.size }));
}

function textSince(mark) {
  return notifications
    .slice(mark)
    .map((f) => f.params?.update)
    .filter((u) => u?.sessionUpdate === 'agent_message_chunk')
    .map((u) => u?.content?.text ?? '')
    .join('');
}

function transcriptTail(sessionId) {
  const file = path.join(
    os.homedir(),
    '.gemini/antigravity-cli/brain',
    sessionId,
    '.system_generated/logs/transcript_full.jsonl',
  );
  if (!fs.existsSync(file)) return { file, exists: false };
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  let plannerRows = 0;
  let last = null;
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type !== 'PLANNER_RESPONSE') continue;
    plannerRows += 1;
    last = row;
  }
  const n = (v) => Number(v ?? 0);
  return {
    file,
    exists: true,
    lineCount: lines.length,
    plannerRows,
    last: last && {
      created_at: last.created_at,
      model: last.model ?? last.model_name ?? null,
      input_tokens: last.input_tokens,
      cache_read_tokens: last.cache_read_tokens,
      output_tokens: last.output_tokens,
      inputPlusCache: n(last.input_tokens) + n(last.cache_read_tokens),
      inputPlusCachePlusOutput: n(last.input_tokens) + n(last.cache_read_tokens) + n(last.output_tokens),
    },
  };
}

async function runTurn(sessionId, label) {
  const mark = notifications.length;
  const seenBefore = usageSince(0).length;
  log({ kind: 'meta', note: 'sending session/prompt', label, usageFramesBeforePrompt: seenBefore });
  const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: PROMPT_TEXT }] }, {
    timeoutMs: TURN_TIMEOUT_MS,
    label,
  });
  const reply = textSince(mark);
  const tail = transcriptTail(sessionId);
  const out = { label, resultUsage: result?.usage ?? null, stopReason: result?.stopReason ?? null, usageUpdates: usageSince(mark), reply: reply.slice(0, 400), transcript: tail };
  log({ kind: 'turn-result', ...out });
  return out;
}

async function main() {
  const version = await new Promise((resolve) => {
    const p = spawn(AGY, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', () => resolve(out.trim()));
  });
  log({ kind: 'meta', agyVersion: version, nodeVersion: process.version, models: MODELS });

  await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }, { label: 'init' });
  const session = await request('session/new', { cwd: CWD, mcpServers: [] }, { label: 'new' });
  const sessionId = session?.sessionId;
  const advertised = (session?.models?.availableModels ?? []).map((m) => (typeof m?.modelId === 'string' ? m.modelId : null)).filter(Boolean);
  log({ kind: 'meta', sessionId, currentModelId: session?.models?.currentModelId ?? null, advertised });

  const turns = [];
  for (const modelId of MODELS) {
    try {
      await request('session/set_model', { sessionId, modelId }, { label: `set_model:${modelId}` });
    } catch (error) {
      log({ kind: 'set-model-error', modelId, message: String(error?.message ?? error) });
      turns.push({ modelId, setModelError: String(error?.message ?? error) });
      continue;
    }
    const turn = await runTurn(sessionId, `turn:${modelId}`);
    turns.push({ modelId, ...turn });
  }

  log({ kind: 'summary', sessionId, agyVersion: version, currentModelId: session?.models?.currentModelId ?? null, advertised, turns });
}

main()
  .catch((error) => log({ kind: 'fatal', message: String(error?.message ?? error), stack: String(error?.stack ?? '') }))
  .finally(() => {
    log({ kind: 'done' });
    try {
      child.stdin.end();
    } catch {}
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      process.exit(0);
    }, 300);
  });
