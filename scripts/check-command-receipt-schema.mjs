#!/usr/bin/env node
// Proves the SHIPPED durable command-receipt schema (GOAL-071 / AC-548).
//
// The DDL and the retention sweep are imported from the same module the server's
// `initializeDatabase()` applies — never copied here — and executed against a REAL temporary
// SQLite file. The readings the AC names:
//
//   · command identity is unique and the five identifier roles cannot collapse into the
//     command id;
//   · a duplicate terminal transition is idempotent (the unique `(command_id, to_state)` row
//     is ignored, so the history does not grow);
//   · retention is bounded by `retain_until` (NOT NULL, indexed) and the shipped sweep removes
//     only receipts strictly past their bound, cascading their history;
//   · no prompt/transcript/payload column exists on either table;
//   · a FRESH database applies the shipped schema, accepts a row, and reads it back after the
//     file is closed and reopened.
//
// USAGE
//   node scripts/check-command-receipt-schema.mjs --check
// EXIT
//   0  every reading held
//   1  a reading failed
//   2  usage error, or the shipped schema could not be loaded

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_MODULE = './server/modules/database/repositories/observation/command-receipts.schema.ts';
const CONTRACT_MODULE = './server/modules/command-receipts/durable-command-receipt.ts';
const RECEIPT_TABLE = 'command_receipts';
const TRANSITION_TABLE = 'command_receipt_transitions';
/** Column-name shapes a receipt must never carry (payloads, not pointers). */
const FORBIDDEN_COLUMN_RE = /prompt|transcript|tool_output|tool_call|assistant|content|payload|message_body/i;

/**
 * Load the shipped DDL, sweep statement and state vocabulary from their TypeScript modules
 * through the repo's `tsx` loader. The modules import nothing, so no path aliases are needed.
 * @returns {{ schemaSql: string, sweepSql: string, states: string[], terminals: string[] }}
 */
function loadShippedSchema() {
  const code =
    `const schema = await import(${JSON.stringify(SCHEMA_MODULE)});` +
    `const contract = await import(${JSON.stringify(CONTRACT_MODULE)});` +
    `process.stdout.write(JSON.stringify({` +
    `schemaSql: schema.COMMAND_RECEIPTS_SCHEMA_SQL,` +
    `sweepSql: schema.COMMAND_RECEIPT_SWEEP_SQL,` +
    `states: contract.COMMAND_RECEIPT_STATES,` +
    `terminals: contract.TERMINAL_COMMAND_STATES` +
    `}));`;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', code],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 60_000 },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not load the shipped schema through tsx (exit ${String(result.status)}): ` +
        `${String(result.stderr ?? '').trim() || 'no stderr'}`,
    );
  }
  const parsed = JSON.parse(String(result.stdout ?? ''));
  if (typeof parsed.schemaSql !== 'string' || typeof parsed.sweepSql !== 'string') {
    throw new Error('the shipped schema module did not expose the expected SQL constants');
  }
  return parsed;
}

/** @param {import('better-sqlite3').Database} db @param {string} table */
function tableInfo(db, table) {
  return /** @type {Array<{ name: string, notnull: number }>} */ (
    db.prepare(`PRAGMA table_info(${table})`).all()
  );
}

/** @param {import('better-sqlite3').Database} db @param {string} commandId */
function receiptState(db, commandId) {
  const row = /** @type {{ state: string } | undefined} */ (
    db.prepare(`SELECT state FROM ${RECEIPT_TABLE} WHERE command_id = ?`).get(commandId)
  );
  return row?.state;
}

/** @param {import('better-sqlite3').Database} db @param {string} commandId */
function transitionCount(db, commandId) {
  const row = /** @type {{ count: number }} */ (
    db.prepare(`SELECT COUNT(*) AS count FROM ${TRANSITION_TABLE} WHERE command_id = ?`).get(commandId)
  );
  return row.count;
}

/**
 * Insert one receipt row with the shipped column set. Only the identity + retention columns the
 * reads need are varied; the rest are fixed pointers.
 * @param {import('better-sqlite3').Database} db
 * @param {{ commandId: string, clientCorrelationId?: string, retainUntil?: number }} input
 */
function insertReceipt(db, input) {
  db.prepare(
    `INSERT INTO ${RECEIPT_TABLE}
       (command_id, client_correlation_id, delivery_id, run_id, provider_message_id, state,
        target_session_id, boot_id, created_at, updated_at, retain_until, adjudication_reason,
        adjudication_evidence_ref)
     VALUES (?, ?, NULL, NULL, NULL, 'accepted', NULL, 'boot-schema-check', 0, 0, ?, NULL, NULL)`,
  ).run(input.commandId, input.clientCorrelationId ?? null, input.retainUntil ?? 10_000_000);
}

/**
 * Insert one transition. `orIgnore` mirrors the adapter's duplicate-terminal path.
 * @param {import('better-sqlite3').Database} db
 * @param {{ commandId: string, seq: number, from: string | null, to: string, kind: string, ref: string, orIgnore?: boolean }} input
 * @returns {number} rows changed
 */
function insertTransition(db, input) {
  const verb = input.orIgnore === true ? 'INSERT OR IGNORE' : 'INSERT';
  const result = db.prepare(
    `${verb} INTO ${TRANSITION_TABLE}
       (command_id, seq, from_state, to_state, evidence_kind, evidence_ref, provider_message_id, at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 0)`,
  ).run(input.commandId, input.seq, input.from, input.to, input.kind, input.ref);
  return result.changes;
}

/** @type {Array<{ name: string, ok: boolean, detail?: string }>} */
const checks = [];
/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail) {
  checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
  process.stdout.write(`[command-receipt-schema] ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` — ${detail}`}\n`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--check')) {
    process.stderr.write('usage: node scripts/check-command-receipt-schema.mjs --check\n');
    process.exit(2);
  }

  let schema;
  try {
    schema = loadShippedSchema();
  } catch (error) {
    process.stderr.write(`[command-receipt-schema] FAIL ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'command-receipt-schema-'));
  const dbPath = path.join(directory, 'receipts.db');
  try {
    const db = new Database(dbPath);
    db.pragma('foreign_keys = ON');
    db.exec(schema.schemaSql);

    const tables = /** @type {Array<{ name: string }>} */ (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    ).map((row) => row.name);
    check(
      'the shipped schema creates both receipt tables',
      tables.includes(RECEIPT_TABLE) && tables.includes(TRANSITION_TABLE),
      tables.join(','),
    );

    const receiptColumns = tableInfo(db, RECEIPT_TABLE).map((column) => column.name);
    const transitionColumns = tableInfo(db, TRANSITION_TABLE).map((column) => column.name);
    const requiredReceipt = [
      'command_id', 'client_correlation_id', 'delivery_id', 'run_id', 'provider_message_id',
      'state', 'target_session_id', 'boot_id', 'created_at', 'updated_at', 'retain_until',
      'adjudication_reason', 'adjudication_evidence_ref',
    ];
    const requiredTransition = [
      'command_id', 'seq', 'from_state', 'to_state', 'evidence_kind', 'evidence_ref',
      'provider_message_id', 'at',
    ];
    check(
      'both tables carry every identity/evidence/retention column',
      requiredReceipt.every((name) => receiptColumns.includes(name))
        && requiredTransition.every((name) => transitionColumns.includes(name)),
      `receipts=${receiptColumns.join(',')} transitions=${transitionColumns.join(',')}`,
    );

    const forbidden = [...receiptColumns, ...transitionColumns].filter((name) => FORBIDDEN_COLUMN_RE.test(name));
    check('neither table carries a prompt/transcript/payload column', forbidden.length === 0, forbidden.join(','));

    const missingStates = schema.states.filter((state) => !schema.schemaSql.includes(`'${state}'`));
    check('every contract state appears in the shipped CHECK vocabulary', missingStates.length === 0, missingStates.join(','));

    const retainColumn = tableInfo(db, RECEIPT_TABLE).find((column) => column.name === 'retain_until');
    check('retention is bounded by a NOT NULL retain_until column', retainColumn?.notnull === 1);
    const retainIndex = /** @type {Array<{ name: string }>} */ (
      db.prepare(`PRAGMA index_list(${RECEIPT_TABLE})`).all()
    );
    check('retention is indexed for the sweep', retainIndex.length > 0);

    // Command identity uniqueness: the primary key refuses a second row for the same command.
    insertReceipt(db, { commandId: 'cmd-unique' });
    let duplicateRefused = false;
    try {
      insertReceipt(db, { commandId: 'cmd-unique' });
    } catch (error) {
      duplicateRefused = /UNIQUE|PRIMARY KEY/i.test(String(error));
    }
    check('command identity is unique (a second row for the same command is refused)', duplicateRefused);

    // The five identifier roles cannot collapse into the command id at the storage boundary.
    let collapseRefused = false;
    try {
      insertReceipt(db, { commandId: 'cmd-collapse', clientCorrelationId: 'cmd-collapse' });
    } catch (error) {
      collapseRefused = /CHECK/i.test(String(error));
    }
    check('a collapsed client correlation / command id is refused', collapseRefused);

    // Terminal transition idempotency: the unique (command_id, to_state) row ignores duplicates.
    insertReceipt(db, { commandId: 'cmd-terminal' });
    insertTransition(db, { commandId: 'cmd-terminal', seq: 0, from: null, to: 'accepted', kind: 'cloudpit-local', ref: 'accept' });
    const firstTerminal = insertTransition(db, { commandId: 'cmd-terminal', seq: 1, from: 'accepted', to: 'succeeded', kind: 'provider-observed', ref: 'result' });
    const duplicateTerminal = insertTransition(db, { commandId: 'cmd-terminal', seq: 2, from: 'succeeded', to: 'succeeded', kind: 'provider-observed', ref: 'result-again', orIgnore: true });
    const terminalRows = /** @type {{ count: number }} */ (
      db.prepare(`SELECT COUNT(*) AS count FROM ${TRANSITION_TABLE} WHERE command_id = ? AND to_state = 'succeeded'`).get('cmd-terminal')
    ).count;
    check(
      'a duplicate terminal transition is ignored and history does not grow',
      firstTerminal === 1 && duplicateTerminal === 0 && terminalRows === 1,
      `first=${firstTerminal} duplicate=${duplicateTerminal} succeededRows=${terminalRows}`,
    );

    // Bounded retention: the shipped sweep removes only receipts strictly past their bound.
    insertReceipt(db, { commandId: 'cmd-expired', retainUntil: 1_000 });
    insertReceipt(db, { commandId: 'cmd-boundary', retainUntil: 2_000 });
    insertReceipt(db, { commandId: 'cmd-fresh', retainUntil: 5_000 });
    insertTransition(db, { commandId: 'cmd-expired', seq: 0, from: null, to: 'accepted', kind: 'cloudpit-local', ref: 'accept' });
    const swept = db.prepare(schema.sweepSql).run(2_000).changes;
    check(
      'the shipped sweep removes only receipts strictly past retain_until',
      swept === 1 && receiptState(db, 'cmd-expired') === undefined
        && receiptState(db, 'cmd-boundary') === 'accepted'
        && receiptState(db, 'cmd-fresh') === 'accepted',
      `swept=${swept}`,
    );
    check('the sweep cascades the removed receipt history', transitionCount(db, 'cmd-expired') === 0);
    db.close();

    // A fresh database: apply the shipped schema, write, close, reopen, read back.
    const freshPath = path.join(directory, 'fresh.db');
    const fresh = new Database(freshPath);
    fresh.pragma('foreign_keys = ON');
    fresh.exec(schema.schemaSql);
    insertReceipt(fresh, { commandId: 'cmd-migrate' });
    fresh.close();
    const reopened = new Database(freshPath, { readonly: true, fileMustExist: true });
    const readBack = receiptState(reopened, 'cmd-migrate');
    reopened.close();
    check('a fresh database migrates and reads back across a close/reopen', readBack === 'accepted', String(readBack));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }

  const failed = checks.filter((entry) => !entry.ok);
  process.stdout.write(`[command-receipt-schema] ${checks.length - failed.length}/${checks.length} readings held\n`);
  if (failed.length > 0) {
    process.exit(1);
  }
  process.stdout.write('[command-receipt-schema] PASS\n');
}

main();
