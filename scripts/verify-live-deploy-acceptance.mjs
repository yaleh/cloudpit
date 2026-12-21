#!/usr/bin/env node
// Live-deployment acceptance for GOAL-071 / gap-live-deploy-acceptance.
//
// "Merged" is not "deployed". A restart applies whatever is on disk, and a running process keeps
// whatever it booted with. This script turns the question "is the durable-receipt / transcript-source
// / engineering-case composition actually LIVE?" into five machine readings, so the deploy can be
// proven instead of assumed.
//
// THE FIVE READINGS (`--check`), in the order the AC names them:
//   1. the running server's `/health` `buildSha` EQUALS the deployed checkout's `HEAD` — the process
//      is serving the commit we think it is, not an older build;
//   2. `dist/build-info.json` and `dist-server/build-info.json` name the SAME commit — the browser
//      bundle and the server bundle were built together (build-skew is what the 2026-10-27 incident
//      was, and the restart preflight refuses on it);
//   3. the built server composition the process executes (`dist-server/server/cockpit-liaison-wiring.js`)
//      calls `createDurableCommandReceiptControl` — the ONE decorated control service is wired, so every
//      accepted send writes its durable receipt first;
//   4. a scratch session completes `session_send -> run_get` and reads back `details.durableReceipt`
//      after the live run registry forgets the run (the restart/expiry miss) — the receipt is durable,
//      not just in-memory;
//   5. a real history read carries `sourceAvailability` — the transcript read says WHICH source it read
//      and whether it was available, instead of collapsing every failure to `messages: []`.
//
// WHY SPLIT. (1)-(3) are readings of the DEPLOYED artifacts + a live `/health`; (4)-(5) are proven
// against the SHIPPED modules over a real temporary SQLite with a fake provider runtime (the same
// harness the AC-549 wiring criterion uses) — exactly the seam level the sibling dependency criteria
// (`scripts/verify-command-receipt-retention.mjs`, `scripts/verify-engineering-case-composition.mjs`)
// established. Nothing here fakes a reading: a `run` that does not complete, a missing receipt, or a
// `sourceAvailability` that is absent all make the check FAIL rather than pass silently.
//
// USAGE
//   node scripts/verify-live-deploy-acceptance.mjs --check
//        [--url <base>]        the running server base URL (default http://127.0.0.1:3001)
//        [--root <dir>]        the deployed checkout whose dist/ + dist-server/ + HEAD are read
//                              (default: this script's checkout)
//        [--json]              one JSON document on stdout (the evidence shape)
//        [--no-evidence]       do not write docs/evidence/live-deploy-acceptance/latest.json
//
// EXIT
//   0  every reading held (PASS)
//   1  a reading failed
//   2  usage error, or the shipped modules could not be loaded
//   3  not evaluated (no live /health reachable — deliberately NOT reported as 0)

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const USAGE =
  'usage: node scripts/verify-live-deploy-acceptance.mjs --check [--url <base>] [--root <dir>] [--json] [--no-evidence]';

const DEFAULT_URL = 'http://127.0.0.1:3001';
const EVIDENCE_RELATIVE = path.join('docs', 'evidence', 'live-deploy-acceptance', 'latest.json');
const COMPOSITION_ARTIFACT = path.join('dist-server', 'server', 'cockpit-liaison-wiring.js');
const COMPOSITION_SYMBOL = 'createDurableCommandReceiptControl';

/**
 * The capability probe: import the SHIPPED modules through tsx over a real temporary SQLite and emit
 * one JSON snapshot. String concatenation (not template literals) keeps the outer wrapper unambiguous,
 * and the child owns no second implementation of any behaviour — it drives the shipped services.
 *
 *   (4) build the production control service exactly as the composition does
 *       (`createDurableCommandReceiptControl(createChatControlService({runtime}))`), `session_send`
 *       into a real scratch session row, then forget the run from the live registry and read
 *       `run_get` back — the durable receipt must ride the RUN_NOT_FOUND miss.
 *   (5) read the scratch session's history through the SHIPPED sessions facade; the reading must
 *       carry a well-formed `sourceAvailability` from the closed vocabulary.
 */
const CHILD_CODE = `
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

process.env.JWT_SECRET = 'verify-live-deploy-acceptance-secret';
process.env.RESIDENT_RUN_IS_TURN = '1';
delete process.env.VITE_IS_PLATFORM;

const directory = await mkdtemp(path.join(os.tmpdir(), 'live-deploy-acceptance-'));
process.env.DATABASE_PATH = path.join(directory, 'auth.db');

const readings = { capabilities: {} };
let db = null;
try {
  // Evaluating the registry installs the provider port the sessions facade resolves through.
  await import('@/modules/providers/provider.registry.js');
  db = await import('@/modules/database/index.js');
  await db.initializeDatabase();

  const now = new Date().toISOString();
  const SESSION = 'verify-live-deploy-scratch';
  db.sessionsDb.createSession(SESSION, 'claude', directory, SESSION, now, now, null);

  const { createChatControlService, chatRunRegistry } = await import('@/modules/websocket/index.js');
  const {
    createDurableCommandReceiptControl,
    createDurableCommandReceiptRepository,
    createCommandReceiptReadPort,
  } = await import('@/modules/command-receipts/index.js');
  const { createSessionControlLedger } = await import('@/modules/context-events/index.js');
  const { buildRunGet, buildSessionSend } = await import('@/modules/mcp-gateway/index.js');

  const BOOT = 'verify-live-deploy-boot';
  const runtime = {
    hasRuntime: () => true,
    run: async () => undefined,
    abort: async () => false,
    resolveToolApproval: () => undefined,
    getPendingApprovalsForSession: () => [],
  };
  const control = createDurableCommandReceiptControl(createChatControlService({ runtime }), { bootId: BOOT });
  const reads = createCommandReceiptReadPort(createDurableCommandReceiptRepository({ bootId: BOOT }));
  const ledger = createSessionControlLedger({ bootId: BOOT });
  const runGetDeps = {
    runs: chatRunRegistry,
    activity: { snapshot: () => null },
    sessions: { fetchHistory: async () => ({ messages: [] }) },
    receipts: reads,
    now: () => Date.now(),
    sleep: async () => undefined,
    bootId: () => BOOT,
  };
  const sendDeps = {
    control,
    runs: chatRunRegistry,
    runGet: { deps: runGetDeps, build: buildRunGet },
    deliveries: ledger,
  };

  const payload = await buildSessionSend(
    { session: SESSION, message: 'verify durable receipt' },
    { principal: { userId: 1, tokenId: 1, clientId: 'verify-live-deploy', scopes: ['send'] } },
    sendDeps,
  );
  readings.capabilities.sendRunId = typeof payload.runId === 'string' ? payload.runId : null;
  readings.capabilities.sendDeliveryId = typeof payload.deliveryId === 'string' ? payload.deliveryId : null;

  const deadline = Date.now() + 8000;
  while (reads.findByRunId(payload.runId) === null && Date.now() < deadline) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const receipt = reads.findByRunId(payload.runId);
  readings.capabilities.receiptWritten = receipt !== null;
  readings.capabilities.receiptState = receipt === null ? null : receipt.state;

  // The live registry is the only thing that forgets the run (a restart/expiry stand-in).
  chatRunRegistry.clearAll();
  try {
    await buildRunGet({ runId: payload.runId }, runGetDeps);
    readings.capabilities.runGetMiss = false;
    readings.capabilities.durableReceipt = null;
  } catch (error) {
    const details = error && typeof error === 'object' ? error.details : null;
    readings.capabilities.runGetMiss = true;
    readings.capabilities.runGetCode = error && typeof error === 'object' ? error.code ?? null : null;
    readings.capabilities.durableReceipt = details && typeof details === 'object' ? details.durableReceipt ?? null : null;
  }

  // A REAL history read through the shipped sessions facade must carry sourceAvailability.
  const { sessionsService } = await import('@/modules/providers/index.js');
  const history = await sessionsService.fetchHistory(SESSION, { limit: 10 });
  readings.capabilities.sourceAvailability = history && typeof history === 'object' ? history.sourceAvailability ?? null : null;
} catch (error) {
  readings.capabilities.error = error && error.message ? error.message : String(error);
} finally {
  try { if (db !== null) db.closeConnection(); } catch {}
  await rm(directory, { recursive: true, force: true });
}
process.stdout.write('__READINGS__' + JSON.stringify(readings) + '\\n');
`;

/** @typedef {{ name: string, ok: boolean, detail?: string }} Check */

/**
 * Parses the CLI surface. Only `--check` is a mode; everything else is a value flag.
 * @param {string[]} argv
 * @returns {{ check: boolean, url: string, root: string, json: boolean, evidence: boolean }}
 */
function parseArgs(argv) {
  const options = { check: false, url: DEFAULT_URL, root: SCRIPT_ROOT, json: false, evidence: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (arg === '--check') {
      options.check = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--no-evidence') {
      options.evidence = false;
      continue;
    }
    if (arg === '--url' || arg === '--root') {
      const next = argv[i + 1];
      if (next === undefined) throw new Error(`missing value for ${arg}`);
      if (arg === '--url') options.url = next;
      else options.root = path.resolve(next);
      i += 1;
      continue;
    }
    if (arg.startsWith('--url=')) {
      options.url = arg.slice('--url='.length);
      continue;
    }
    if (arg.startsWith('--root=')) {
      options.root = path.resolve(arg.slice('--root='.length));
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.check) throw new Error('nothing to do: pass --check');
  return options;
}

/**
 * Reads and JSON-parses a build fingerprint. Returns `null` on any failure (missing/unreadable/malformed)
 * — an absent record is a reading, never a crash.
 * @param {string} file
 * @returns {{ gitSha: string | null, builtAt: string | null } | null}
 */
function readBuildFingerprint(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      gitSha: typeof parsed.gitSha === 'string' ? parsed.gitSha : null,
      builtAt: typeof parsed.builtAt === 'string' ? parsed.builtAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * @param {string[]} args
 * @returns {string | null}
 */
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const out = String(result.stdout ?? '').trim();
  return out === '' ? null : out;
}

/**
 * Reads `/health` from the live server. Returns `{ reachable, buildSha, builtAt, version, body }`.
 * @param {string} baseUrl
 * @returns {Promise<{ reachable: boolean, buildSha: string | null, builtAt: string | null, version: string | null, status: number | null }>}
 */
async function readHealth(baseUrl) {
  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return {
      reachable: response.ok && body !== null,
      status: response.status,
      buildSha: body && typeof body.buildSha === 'string' ? body.buildSha : null,
      builtAt: body && typeof body.builtAt === 'string' ? body.builtAt : null,
      version: body && typeof body.version === 'string' ? body.version : null,
    };
  } catch {
    return { reachable: false, status: null, buildSha: null, builtAt: null, version: null };
  }
}

/**
 * Runs the capability probe (readings 4 + 5) through tsx over a temp DB.
 * @returns {Record<string, unknown>}
 */
function loadCapabilityReadings() {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', CHILD_CODE],
    {
      cwd: SCRIPT_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: path.join(SCRIPT_ROOT, 'server/tsconfig.json') },
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not load the shipped modules through tsx (exit ${String(result.status)}): ` +
        `${String(result.stderr ?? '').trim() || 'no stderr'}`,
    );
  }
  const line = String(result.stdout ?? '')
    .split('\n')
    .find((entry) => entry.startsWith('__READINGS__'));
  if (line === undefined) {
    throw new Error(
      `the child emitted no readings line: ${String(result.stderr ?? '').trim() || String(result.stdout ?? '').slice(0, 400)}`,
    );
  }
  return JSON.parse(line.slice('__READINGS__'.length));
}

/**
 * The readings are a dynamic JSON snapshot emitted by the child probe; the checks narrow each field
 * with a runtime `typeof` before trusting it, so the parameter type is deliberately open.
 * @param {Record<string, any>} capabilities
 * @param {Check[]} checks
 */
function checkCapabilities(capabilities, checks) {
  const sendRunId = capabilities.sendRunId;
  checks.push({
    name: '(4a) session_send opens a run and names it',
    ok: typeof sendRunId === 'string' && sendRunId.length > 0,
    detail: `runId=${String(sendRunId)}`,
  });
  checks.push({
    name: '(4b) the accepted send wrote a durable receipt',
    ok: capabilities.receiptWritten === true && typeof capabilities.receiptState === 'string',
    detail: `state=${String(capabilities.receiptState)}`,
  });
  const receipt = capabilities.durableReceipt;
  const receiptOk =
    capabilities.runGetMiss === true &&
    receipt !== null &&
    typeof receipt === 'object' &&
    typeof receipt.commandId === 'string' &&
    typeof receipt.state === 'string' &&
    typeof receipt.outcome === 'string' &&
    typeof receipt.replayPolicy === 'string';
  checks.push({
    name: '(4c) run_get reads details.durableReceipt back on a live-registry miss',
    ok: receiptOk,
    detail: receiptOk
      ? `commandId=${receipt.commandId} state=${receipt.state} outcome=${receipt.outcome} replayPolicy=${receipt.replayPolicy}`
      : `miss=${String(capabilities.runGetMiss)} receipt=${JSON.stringify(receipt)} code=${String(capabilities.runGetCode)}`,
  });
  const availability = capabilities.sourceAvailability;
  const SOURCE_STATES = ['available', 'loading', 'partial', 'stale', 'missing', 'unavailable', 'unknown'];
  const sourceOk =
    availability !== null &&
    typeof availability === 'object' &&
    SOURCE_STATES.includes(availability.state) &&
    typeof availability.emptyIsAuthoritative === 'boolean' &&
    availability.identity !== null &&
    typeof availability.identity === 'object' &&
    typeof availability.identity.provider === 'string';
  checks.push({
    name: '(5) a real history read carries sourceAvailability',
    ok: sourceOk,
    detail: sourceOk
      ? `state=${availability.state} provider=${availability.identity.provider} emptyIsAuthoritative=${String(availability.emptyIsAuthoritative)}`
      : JSON.stringify(availability),
  });
}

/**
 * @param {Check[]} checks
 * @param {string} message
 */
function fail(checks, message) {
  checks.push({ name: 'capability probe', ok: false, detail: message });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  /** @type {Check[]} */
  const checks = [];

  const headSha = git(['-C', options.root, 'rev-parse', 'HEAD']);
  const health = await readHealth(options.url);

  // (1) /health buildSha == HEAD. A server that is not reachable is NOT EVALUATED, never a pass.
  checks.push({
    name: '(1) /health buildSha equals the deployed HEAD',
    ok: headSha !== null && health.buildSha !== null && health.buildSha === headSha,
    detail: `buildSha=${String(health.buildSha)} head=${String(headSha)} url=${options.url}`,
  });

  // (2) dist/build-info.json == dist-server/build-info.json (and both name HEAD).
  const clientInfo = readBuildFingerprint(path.join(options.root, 'dist', 'build-info.json'));
  const serverInfo = readBuildFingerprint(path.join(options.root, 'dist-server', 'build-info.json'));
  checks.push({
    name: '(2) client and server build-info name the same commit',
    ok:
      clientInfo !== null &&
      serverInfo !== null &&
      clientInfo.gitSha !== null &&
      clientInfo.gitSha === serverInfo.gitSha &&
      clientInfo.gitSha === headSha,
    detail: `client=${String(clientInfo && clientInfo.gitSha)} server=${String(serverInfo && serverInfo.gitSha)} head=${String(headSha)}`,
  });

  // (3) the built composition the process executes wires the durable receipt control.
  let compositionText = null;
  try {
    compositionText = fs.readFileSync(path.join(options.root, COMPOSITION_ARTIFACT), 'utf8');
  } catch {
    compositionText = null;
  }
  checks.push({
    name: '(3) the running composition calls createDurableCommandReceiptControl',
    ok: compositionText !== null && compositionText.includes(COMPOSITION_SYMBOL),
    detail:
      compositionText === null
        ? `${COMPOSITION_ARTIFACT} missing — the server was not built`
        : `${COMPOSITION_ARTIFACT} ${compositionText.includes(COMPOSITION_SYMBOL) ? 'wires' : 'does NOT wire'} ${COMPOSITION_SYMBOL}`,
  });

  // (4)+(5) the capability probe over the shipped modules.
  /** @type {Record<string, any>} */
  let capabilities = {};
  try {
    const readings = loadCapabilityReadings();
    capabilities = readings.capabilities ?? {};
    if (typeof capabilities.error === 'string') {
      fail(checks, capabilities.error);
    } else {
      checkCapabilities(capabilities, checks);
    }
  } catch (error) {
    fail(checks, error instanceof Error ? error.message : String(error));
  }

  const failed = checks.filter((entry) => !entry.ok);
  const verdict = failed.length === 0 && health.reachable ? 'pass' : health.reachable ? 'fail' : 'not-evaluated';

  const evidence = {
    task: 'gap-live-deploy-acceptance',
    generatedAt: new Date().toISOString(),
    url: options.url,
    root: options.root,
    headSha,
    health,
    clientBuildInfo: clientInfo,
    serverBuildInfo: serverInfo,
    compositionArtifact: COMPOSITION_ARTIFACT,
    compositionSymbol: COMPOSITION_SYMBOL,
    capabilities,
    checks,
    verdict,
  };

  if (options.evidence && verdict === 'pass') {
    try {
      const evidencePath = path.join(options.root, EVIDENCE_RELATIVE);
      fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
      fs.writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      process.stdout.write(`[live-deploy-acceptance] evidence written: ${path.relative(options.root, evidencePath)}\n`);
    } catch (error) {
      process.stdout.write(
        `[live-deploy-acceptance] WARNING could not write evidence: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }

  if (options.json) {
    process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    for (const entry of checks) {
      process.stdout.write(
        `[live-deploy-acceptance] ${entry.ok ? 'ok  ' : 'FAIL'} ${entry.name}${entry.detail === undefined ? '' : ' — ' + entry.detail}\n`,
      );
    }
    process.stdout.write(
      `[live-deploy-acceptance] ${checks.length - failed.length}/${checks.length} readings held — verdict=${verdict}\n`,
    );
  }

  if (verdict === 'not-evaluated') {
    process.stderr.write(`[live-deploy-acceptance] NOT EVALUATED: no reachable /health at ${options.url}\n`);
    process.exit(3);
  }
  if (failed.length > 0) process.exit(1);
  process.stdout.write('[live-deploy-acceptance] PASS\n');
}

main().catch((error) => {
  process.stderr.write(`[live-deploy-acceptance] FAIL ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
});
