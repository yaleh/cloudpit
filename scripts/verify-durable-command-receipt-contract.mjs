#!/usr/bin/env node
// Verifies the durable command-receipt CONTRACT with positive transitions AND the three
// negative controls the AC names. Every reading is taken from the REAL production contract
// module (`server/modules/command-receipts/durable-command-receipt.ts`); this tool re-executes
// itself under `tsx` so the TS module graph is the same one the product ships.
//
// WHY NEGATIVE CONTROLS. A contract that only proves the happy path cannot show that the three
// dangerous collapses FAIL CLOSED:
//
//   1. collapsing the client correlation into the execution (command) id;
//   2. inventing provider queue evidence from a local write;
//   3. replaying a command whose outcome is unknown.
//
// Each control drives the production transition function (or the auto-replay entry point) and
// asserts the exact typed refusal code. A control that does not refuse — or refuses for the
// wrong reason — reds the tool.
//
// Exit codes:
//   0  pass  — the positive path held and all three negative controls failed closed as named
//   1  fail  — a control did not refuse with the expected code, or a positive reading differed
//   2  usage — an unknown argument
//
// USAGE
//   node scripts/verify-durable-command-receipt-contract.mjs --negative-controls
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');
const MODULE = path.join(REPO_ROOT, 'server', 'modules', 'command-receipts', 'index.ts');
const TSX_MARKER = 'VERIFY_DURABLE_COMMAND_RECEIPT_UNDER_TSX';
const USAGE = 'usage: node scripts/verify-durable-command-receipt-contract.mjs --negative-controls';

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ negativeControls: boolean }} */
  const options = { negativeControls: false };
  for (const arg of argv) {
    if (arg === '--negative-controls') options.negativeControls = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}\n${USAGE}`);
    }
  }
  return options;
}

/**
 * Re-runs this file under tsx and returns the child's status. Same tree, same options, one
 * command's output. A tsx that cannot be resolved is a FAILED run, never a silent skip.
 * @returns {number}
 */
function reexecUnderTsx() {
  /** @type {string} */
  let cli;
  try {
    cli = createRequire(import.meta.url).resolve('tsx/cli');
  } catch (error) {
    console.error(
      `verify-durable-command-receipt-contract: tsx could not be resolved (${error instanceof Error ? error.message : String(error)})`,
    );
    return 1;
  }
  const child = spawnSync(process.execPath, [cli, SELF, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, [TSX_MARKER]: '1' },
  });
  if (child.error !== undefined) {
    console.error(`verify-durable-command-receipt-contract: could not run under tsx (${child.error.message})`);
    return 1;
  }
  return child.status ?? 1;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function errorCodeOf(value) {
  if (value === null || typeof value !== 'object') return null;
  const code = /** @type {{ code?: unknown }} */ (value).code;
  return typeof code === 'string' ? code : null;
}

const NOW = '2026-12-21T00:00:00.000Z';
const LATER = '2026-12-21T00:00:01.000Z';

/**
 * @param {Record<string, any>} contract
 * @returns {{ name: string, ok: boolean, detail: string }[]}
 */
function runReadings(contract) {
  const { acceptCommand, applyCommandTransition, requestAutoReplay, canAutoReplay, replayPolicy } = contract;
  /** @type {{ name: string, ok: boolean, detail: string }[]} */
  const readings = [];

  /** @param {string} name @param {boolean} ok @param {string} detail */
  const record = (name, ok, detail) => readings.push({ name, ok, detail });

  // ---- POSITIVE CONTROL: the honest path from accept to a provider-stated success. ----
  try {
    const accepted = acceptCommand({
      commandId: 'cmd-positive',
      clientCorrelationId: 'client-corr-positive',
      at: NOW,
      evidenceRef: 'receipt-row:cmd-positive',
    });
    const dispatched = applyCommandTransition(accepted, {
      to: 'dispatching',
      at: LATER,
      evidenceKind: 'cloudpit-local',
      evidenceRef: 'dispatch-marker',
      delivery: { deliveryId: 'command-uuid-positive', targetSessionId: 'session-b' },
    });
    const queued = applyCommandTransition(dispatched, {
      to: 'queued',
      at: LATER,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:queue-ack',
    });
    const running = applyCommandTransition(queued, {
      to: 'running',
      at: LATER,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:started',
    });
    const succeeded = applyCommandTransition(running, {
      to: 'succeeded',
      at: LATER,
      evidenceKind: 'provider-observed',
      evidenceRef: 'provider:result-ok',
      providerMessageId: 'provider-msg-positive',
      runId: 'run-positive',
    });
    record(
      'positive: accept -> dispatch -> queued -> running -> succeeded',
      succeeded.state === 'succeeded' && succeeded.history.length === 5,
      `state=${succeeded.state} history=${succeeded.history.length} deliveryId=${succeeded.identifiers.deliveryId} providerMessageId=${succeeded.identifiers.providerMessageId}`,
    );
  } catch (error) {
    record('positive: accept -> ... -> succeeded', false, `unexpected throw: ${error instanceof Error ? error.message : String(error)}`);
  }

  // ---- NEGATIVE CONTROL 1: collapsing the client correlation into the execution id. ----
  try {
    acceptCommand({
      commandId: 'collapsed-id',
      clientCorrelationId: 'collapsed-id',
      at: NOW,
      evidenceRef: 'receipt-row:collapsed',
    });
    record('negative 1: client correlation collapsed into command id', false, 'accepted a collapsed identity (expected refusal)');
  } catch (error) {
    const code = errorCodeOf(error);
    record(
      'negative 1: client correlation collapsed into command id',
      code === 'identifier-collapsed',
      `refused with code=${String(code)}`,
    );
  }

  // ---- NEGATIVE CONTROL 2: inventing provider queue evidence from a local write. ----
  try {
    const accepted = acceptCommand({
      commandId: 'cmd-invent-queue',
      at: NOW,
      evidenceRef: 'receipt-row:cmd-invent-queue',
    });
    applyCommandTransition(accepted, {
      to: 'queued',
      at: LATER,
      evidenceKind: 'cloudpit-local',
      evidenceRef: 'local-write-only',
    });
    record('negative 2: invented provider queue evidence', false, 'accepted a local write as a provider queue fact (expected refusal)');
  } catch (error) {
    const code = errorCodeOf(error);
    record(
      'negative 2: invented provider queue evidence',
      code === 'missing-provider-evidence',
      `refused with code=${String(code)}`,
    );
  }

  // ---- NEGATIVE CONTROL 3: replaying an unknown command. ----
  try {
    const unknown = applyCommandTransition(
      acceptCommand({ commandId: 'cmd-unknown', at: NOW, evidenceRef: 'receipt-row:cmd-unknown' }),
      {
        to: 'unknown',
        at: LATER,
        evidenceKind: 'restart-adjudication',
        evidenceRef: 'boot-2:sweep-row-7',
      },
    );
    let transitionCode = null;
    let replayCode = null;
    try {
      applyCommandTransition(unknown, {
        to: 'dispatching',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'retry',
      });
    } catch (error) {
      transitionCode = errorCodeOf(error);
    }
    try {
      requestAutoReplay(unknown);
    } catch (error) {
      replayCode = errorCodeOf(error);
    }
    const policy = replayPolicy('unknown');
    const auto = canAutoReplay('unknown');
    record(
      'negative 3: replaying unknown',
      transitionCode === 'illegal-transition' && replayCode === 'unknown-not-replayable' && policy === 'forbidden' && auto === false,
      `transition=${String(transitionCode)} autoReplay=${String(replayCode)} policy=${String(policy)} canAutoReplay=${String(auto)}`,
    );
  } catch (error) {
    record('negative 3: replaying unknown', false, `unexpected throw: ${error instanceof Error ? error.message : String(error)}`);
  }

  return readings;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.negativeControls) {
    console.error(`verify-durable-command-receipt-contract: --negative-controls is required\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  /** @type {Record<string, any>} */
  let contract;
  try {
    contract = await import(pathToFileURL(MODULE).href);
  } catch (error) {
    console.error(`verify-durable-command-receipt-contract: could not import ${MODULE}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const readings = runReadings(contract);
  let ok = true;
  for (const reading of readings) {
    console.log(`${reading.ok ? 'PASS' : 'FAIL'} ${reading.name} (${reading.detail})`);
    if (!reading.ok) ok = false;
  }
  console.log(`verdict=${ok ? 'PASS' : 'FAIL'} readings=${readings.length}`);
  process.exitCode = ok ? 0 : 1;
}

if (process.env[TSX_MARKER] !== '1') {
  process.exitCode = reexecUnderTsx();
} else {
  main().catch((error) => {
    console.error(`verify-durable-command-receipt-contract: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
