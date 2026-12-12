#!/usr/bin/env node
/**
 * ACP probe v3 — does `session/load` (resume an existing conversation) emit a
 * `usage_update` with the REAL occupancy, or the pre-turn `used:0`?
 *
 * This decides §8 item 2's rule: if a resumed session also starts at `used:0`,
 * dropping `used===0` unconditionally is safe (there is never a live value it
 * should have replaced). If it re-emits the real number, dropping is still safe
 * but the chip would show the historical value, which is also correct.
 *
 * Usage: node probe3.mjs <out.jsonl> <sessionId>
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';

const OUT = process.argv[2] ?? 'probe3-log.jsonl';
const SESSION_ID = process.argv[3];
const AGY = process.env.AGY_BIN ?? `${os.homedir()}/.local/bin/agy`;
const CWD = process.env.PROBE_CWD ?? '/tmp';

if (!SESSION_ID) {
  console.error('usage: node probe3.mjs <out.jsonl> <sessionId>');
  process.exit(2);
}

fs.writeFileSync(OUT, '');
const t0 = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - t0) / 1e6;
const log = (event) => fs.appendFileSync(OUT, `${JSON.stringify({ t: Math.round(now()), ...event })}\n`);

const child = spawn(AGY, ['acp', '--dangerously-skip-permissions'], {
  cwd: CWD,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
});
log({ kind: 'spawn', pid: child.pid, sessionId: SESSION_ID });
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
      reject(new Error(`timeout: ${method} after ${timeoutMs}ms`));
    }, timeoutMs);
    pending.set(id, (frame) => {
      clearTimeout(timer);
      if (frame.error) reject(new Error(`${method} failed: ${JSON.stringify(frame.error)}`));
      else resolve(frame.result);
    });
  });
}

async function main() {
  await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false } }, { label: 'init' });

  const mark = notifications.length;
  let loaded;
  try {
    loaded = await request('session/load', { sessionId: SESSION_ID, cwd: CWD, mcpServers: [] }, { label: 'load', timeoutMs: 180_000 });
    log({ kind: 'load-ok', keys: Object.keys(loaded ?? {}), models: loaded?.models ?? null, modes: loaded?.modes ?? null });
  } catch (error) {
    log({ kind: 'load-error', message: String(error?.message ?? error) });
  }

  // Give the agent a moment to flush any restore-time notifications.
  await new Promise((r) => setTimeout(r, 2000));

  log({
    kind: 'summary',
    sessionId: SESSION_ID,
    loadFrames: notifications.slice(mark).map((f) => f.params?.update?.sessionUpdate ?? f.method),
    usageUpdates: notifications
      .slice(mark)
      .map((f) => f.params?.update)
      .filter((u) => u?.sessionUpdate === 'usage_update')
      .map((u) => ({ used: u.used, size: u.size })),
    allUsageUpdates: notifications
      .map((f) => f.params?.update)
      .filter((u) => u?.sessionUpdate === 'usage_update')
      .map((u) => ({ used: u.used, size: u.size })),
  });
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
