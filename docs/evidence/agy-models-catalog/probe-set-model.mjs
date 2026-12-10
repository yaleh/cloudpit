#!/usr/bin/env node
/**
 * ACP probe — does the live `agy acp` session accept the ids the static
 * fallback table hands out?
 *
 * `AGY_PREDEFINED_MODELS` is the table the picker and the resident built-in
 * resolver answer from when `agy models` fails. It is only useful if the live
 * ACP session's `session/set_model` accepts its ids; a table of ids the CLI
 * answers `-32602 Unknown model ID` for is a picker that cannot run a turn.
 *
 * This probe opens a real `agy acp` child, reads the catalog the session
 * advertises, then sends one `session/set_model` per candidate id and records
 * the raw JSON-RPC reply. It sends no `session/prompt`, so it consumes no
 * model quota.
 *
 * The catalog is account-tier AND route dependent; the ids below must be
 * re-measured (`agy models` + this probe) before the table is edited. The
 * gateway route is selected by the AGY_LLM_GATEWAY_* / AGY_ACP_ENABLE_GATEWAY_AUTH
 * environment the caller exports; this script never prints the secret.
 *
 * Usage:
 *   node probe-set-model.mjs <out.jsonl> [id ...]
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';

const OUT = process.argv[2] ?? 'set-model-probe.jsonl';
const CANDIDATES = process.argv.slice(3).filter(Boolean);
const AGY = process.env.AGY_BIN ?? `${os.homedir()}/.local/bin/agy`;
const CWD = process.env.PROBE_CWD ?? os.tmpdir();

if (CANDIDATES.length === 0) {
  console.error('usage: node probe-set-model.mjs <out.jsonl> <modelId> [modelId ...]');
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
log({
  kind: 'spawn',
  pid: child.pid,
  agy: AGY,
  cwd: CWD,
  route: {
    gatewayEnabled: process.env.AGY_ACP_ENABLE_GATEWAY_AUTH === '1',
    gatewayUrl: process.env.AGY_LLM_GATEWAY_URL ?? null,
    wireProtocol: process.env.AGY_LLM_GATEWAY_WIRE_PROTOCOL ?? null,
    hasGatewayKey: Boolean(process.env.AGY_LLM_GATEWAY_API_KEY),
  },
});
child.stderr.on('data', (buf) => log({ kind: 'stderr', text: buf.toString().slice(0, 4000) }));
child.on('exit', (code, signal) => log({ kind: 'child-exit', code, signal }));

let nextId = 1;
const pending = new Map();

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
});

function write(frame) {
  child.stdin.write(`${JSON.stringify(frame)}\n`);
}

function request(method, params, { timeoutMs = 60_000, label } = {}) {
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
      if (frame.error) reject(frame.error);
      else resolve(frame.result);
    });
  });
}

async function main() {
  await request('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
  }, { label: 'init' });

  // The gateway route is the profile's own ACP route; authenticate it when the
  // caller exported the gateway switch, exactly as the catalog discovery does.
  if (process.env.AGY_ACP_ENABLE_GATEWAY_AUTH === '1') {
    try {
      const authenticated = await request('authenticate', { methodId: 'gateway' }, { label: 'gateway-auth' });
      log({ kind: 'gateway-auth-ok', authenticated });
    } catch (error) {
      log({ kind: 'gateway-auth-error', error });
      return;
    }
  }

  const session = await request('session/new', { cwd: CWD, mcpServers: [] }, { label: 'new' });
  const advertised = (session?.models?.availableModels ?? []).map((model) => model?.modelId);
  log({
    kind: 'session',
    sessionId: session?.sessionId ?? null,
    currentModelId: session?.models?.currentModelId ?? null,
    advertised,
  });

  for (const modelId of CANDIDATES) {
    try {
      const result = await request('session/set_model', { sessionId: session.sessionId, modelId }, {
        label: `set_model:${modelId}`,
      });
      log({ kind: 'set-model-ok', modelId, result });
    } catch (error) {
      log({ kind: 'set-model-error', modelId, error });
    }
  }

  log({ kind: 'summary', currentModelId: session?.models?.currentModelId ?? null, advertised });
}

main()
  .catch((error) => log({ kind: 'fatal', error: String(error?.message ?? error) }))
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
