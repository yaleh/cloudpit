#!/usr/bin/env node
// Proves the durable command-receipt CRASH/RESTART FAULT MATRIX (GOAL-071 / AC-550).
//
// The matrix is produced by the shipped command-receipt composition over a real
// temporary SQLite file (`durable-command-receipt-fault-matrix.test.ts`). This
// checker does not trust the committed report: it RE-RUNS that test through the
// project's own `tsx` and reads the freshly produced matrix, then
//
//   · proves each boundary's fact from the fresh run —
//       R0 insert-before      no accepted row and no provider effect;
//       R1 accepted-commit    accepted WITHOUT a proven dispatch;
//       R2 dispatch-marker    becomes `unknown` on the next boot;
//       R3 provider-call      becomes `unknown` on the next boot;
//       R4 terminal-commit    remains terminal;
//       R5 client-ACK         remains QUERYABLE through the shipped read surface;
//       no `unknown` is auto-replayed, and the receipt fact is independent of
//       transcript-source availability;
//   · confirms the committed `docs/evidence/durable-command-receipt-fault-matrix.json`
//     is byte-reproducible from that fresh run.
//
// USAGE
//   node scripts/verify-command-receipt-fault-evidence.mjs --check
// EXIT
//   0  every reading held and the committed evidence is reproducible
//   1  a reading failed (claim, boundary, or evidence drift)
//   2  usage error, or the harness could not be run at all

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_RELATIVE = 'server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts';
const EVIDENCE_RELATIVE = 'docs/evidence/durable-command-receipt-fault-matrix.json';
const TSX_BIN = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
const HARNESS_TIMEOUT_MS = 180_000;

/**
 * One variant of a boundary, as the harness reports it.
 *
 * @typedef {object} VariantReading
 * @property {boolean} transcriptAvailable
 * @property {string | null} stateBeforeAdjudication
 * @property {string | null} receiptState
 * @property {number} historyLength
 * @property {boolean} terminal
 * @property {number} providerDispatchCount
 * @property {number} providerDispatchCountAfterReplay
 * @property {{ unknown: string[], kept: string[] }} adjudication
 * @property {boolean} readableByCommandId
 * @property {boolean} durableReadByDeliveryId
 */

/**
 * One boundary, as the harness reports it.
 *
 * @typedef {object} BoundaryRow
 * @property {string} id
 * @property {string} boundary
 * @property {VariantReading[]} variants
 * @property {boolean} transcriptIndependent
 * @property {boolean} noAutoReplay
 */

/** @typedef {[id: string, boundary: string, label: string, predicate: (variants: VariantReading[]) => boolean]} BoundaryCheck */

/** The boundary ids and, per boundary, the predicate its reading must satisfy. @type {BoundaryCheck[]} */
const BOUNDARY_CHECKS = [
  ['R0', 'insert-before', 'R0 has no accepted receipt and no provider effect', (row) =>
    row.every((variant) => variant.receiptState === null
      && variant.providerDispatchCount === 0
      && variant.adjudication.unknown.length === 0
      && variant.adjudication.kept.length === 0)],
  ['R1', 'accepted-commit', 'R1 is accepted without a proven dispatch', (row) =>
    row.every((variant) => variant.receiptState === 'accepted'
      && variant.providerDispatchCount === 0
      && variant.durableReadByDeliveryId === false)],
  ['R2', 'dispatch-marker', 'R2 becomes unknown on the next boot', (row) =>
    row.every((variant) => variant.receiptState === 'unknown'
      && variant.stateBeforeAdjudication === 'dispatching'
      && variant.adjudication.unknown.length === 1)],
  ['R3', 'provider-call', 'R3 becomes unknown on the next boot after a provider call', (row) =>
    row.every((variant) => variant.receiptState === 'unknown'
      && variant.stateBeforeAdjudication === 'dispatching'
      && variant.providerDispatchCount === 1)],
  ['R4', 'terminal-commit', 'R4 remains terminal', (row) =>
    row.every((variant) => variant.receiptState === 'succeeded'
      && variant.terminal === true
      && variant.adjudication.unknown.length === 0)],
  ['R5', 'client-ack', 'R5 remains queryable', (row) =>
    row.every((variant) => variant.receiptState === 'succeeded'
      && variant.terminal === true
      && variant.durableReadByDeliveryId === true)],
];

/** @type {Array<{ name: string, ok: boolean, detail?: string }>} */
const checks = [];
/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail) {
  checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
  process.stdout.write(`[command-receipt-fault-evidence] ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}\n`);
}

/**
 * JSON with object keys sorted, so two reports compare independent of key order.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(/** @type {Record<string, unknown>} */ (value)[key])]));
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function canonical(value) {
  return JSON.stringify(stable(value));
}

/** Runs the fault-matrix test through the project's tsx and returns its matrix. */
function runHarness() {
  if (typeof process.env.COMMAND_RECEIPT_FAULT_EVIDENCE_PATH === 'string') {
    // Never let the checker itself rewrite the committed report.
    delete process.env.COMMAND_RECEIPT_FAULT_EVIDENCE_PATH;
  }
  const result = spawnSync(TSX_BIN, ['--tsconfig', 'server/tsconfig.json', '--test', TEST_RELATIVE], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: HARNESS_TIMEOUT_MS,
    env: { ...process.env },
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`could not run the fault-matrix harness: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const tail = String(result.stderr ?? '').trim().split('\n').slice(-12).join('\n');
    throw new Error(`the fault-matrix harness exited ${String(result.status)}:\n${tail || '<no stderr>'}`);
  }
  const output = `${String(result.stdout ?? '')}\n${String(result.stderr ?? '')}`;
  const match = output.match(/^FAULT_MATRIX:(\{.*\})$/m);
  if (match === null) {
    throw new Error('the fault-matrix harness produced no FAULT_MATRIX reading');
  }
  return JSON.parse(match[1]);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== '--check') {
    process.stderr.write('usage: node scripts/verify-command-receipt-fault-evidence.mjs --check\n');
    process.exit(2);
  }

  let committed;
  try {
    committed = JSON.parse(readFileSync(path.join(REPO_ROOT, EVIDENCE_RELATIVE), 'utf8'));
  } catch (error) {
    check('the committed fault-matrix evidence is readable', false, error instanceof Error ? error.message : String(error));
    process.stdout.write(`[command-receipt-fault-evidence] ${checks.length - 1}/${checks.length} readings held\n`);
    process.exit(1);
  }

  let fresh;
  try {
    fresh = runHarness();
  } catch (error) {
    process.stderr.write(`[command-receipt-fault-evidence] FAIL ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  /** @type {BoundaryRow[]} */
  const freshRows = Array.isArray(fresh.boundaries) ? fresh.boundaries : [];
  /** @type {BoundaryRow[]} */
  const committedRows = Array.isArray(committed.boundaries) ? committed.boundaries : [];

  check('the report covers all six boundaries R0–R5', committedRows.length === 6
    && JSON.stringify(committedRows.map((row) => row.id)) === JSON.stringify(['R0', 'R1', 'R2', 'R3', 'R4', 'R5']),
  `boundaries=${String(committedRows.length)}`);

  for (const [id, boundary, label, predicate] of BOUNDARY_CHECKS) {
    const freshRow = freshRows.find((row) => row.id === id);
    const committedRow = committedRows.find((row) => row.id === id);
    const holds = freshRow !== undefined && freshRow.boundary === boundary
      && Array.isArray(freshRow.variants) && freshRow.variants.length === 2
      && predicate(freshRow.variants)
      && committedRow !== undefined && predicate(committedRow.variants);
    check(label, holds, freshRow === undefined ? 'missing boundary' : `state=${String(freshRow.variants?.[0]?.receiptState)} dispatch=${String(freshRow.variants?.[0]?.providerDispatchCount)}`);
  }

  const replayed = freshRows.flatMap((row) => row.variants ?? [])
    .filter((variant) => variant.providerDispatchCountAfterReplay !== variant.providerDispatchCount);
  check('no unknown command is auto-replayed', replayed.length === 0, `dispatch-moved=${replayed.length}`);

  const notIndependent = freshRows.filter((row) => row.transcriptIndependent !== true);
  check('the receipt fact is independent of transcript-source availability', notIndependent.length === 0,
    `dependent=${notIndependent.map((row) => row.id).join(',') || 'none'}`);

  // The committed evidence must be the reproducible output of the real path.
  const committedCore = { boundaries: committed.boundaries, claims: committed.claims };
  const freshCore = { boundaries: fresh.boundaries, claims: fresh.claims };
  check('the committed evidence is reproducible from a fresh harness run', canonical(committedCore) === canonical(freshCore),
    canonical(committedCore) === canonical(freshCore) ? 'identical' : 'committed report drifted from the real command path');

  const failed = checks.filter((entry) => !entry.ok);
  process.stdout.write(`[command-receipt-fault-evidence] ${checks.length - failed.length}/${checks.length} readings held\n`);
  if (failed.length > 0) process.exit(1);
  process.stdout.write('[command-receipt-fault-evidence] PASS\n');
}

main();
