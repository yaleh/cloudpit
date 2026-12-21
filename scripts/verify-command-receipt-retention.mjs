#!/usr/bin/env node
// Proves the RETENTION wiring of the durable command receipts
// (gap-command-receipt-retention-observability).
//
// Every reading is taken against the SHIPPED modules — the settings reader, the production
// repository and the production scheduler — over a real temporary SQLite file created by the
// shipped initializer, never a fake. The child process emits one JSON snapshot; this script only
// asserts on the readings:
//
//   · the retention bound is read from the SERVER settings file (file > shipped default) through
//     `SERVER_SETTINGS_PATH` alone — a per-key environment variable is NOT consulted;
//   · the bound read from the file is the bound actually STORED on a newly accepted receipt;
//   · the diagnostics surface reports a real temporary SQLite state (count + oldest accept
//     instant + last sweep's deleted count), cross-checked against direct SQL;
//   · a receipt in `unknown` is never replayed and is not deleted before its bound — only a sweep
//     strictly past `retain_until` removes it.
//
// USAGE
//   node scripts/verify-command-receipt-retention.mjs --check
// EXIT
//   0  every reading held
//   1  a reading failed
//   2  usage error, or the shipped modules could not be loaded

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The child program: import the SHIPPED modules through tsx and emit one JSON snapshot of the
 * readings. Kept as a string so this script owns no second implementation of the behaviour.
 * String concatenation (not template literals) keeps the outer backtick wrapper unambiguous.
 */
const CHILD_CODE = `
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const directory = await mkdtemp(path.join(tmpdir(), 'command-receipt-retention-verify-'));
const settingsPath = path.join(directory, 'server.settings.json');
const FILE_MS = 60000;
await writeFile(settingsPath, JSON.stringify({ commandReceipts: { retentionMs: FILE_MS } }), 'utf8');
process.env.DATABASE_PATH = path.join(directory, 'auth.db');

const database = await import('./server/modules/database/index.ts');
const settings = await import('./server/modules/settings/command-receipts.settings.ts');
const retention = await import('./server/modules/command-receipts/durable-command-receipt-retention.ts');
const repositoryModule = await import('./server/modules/command-receipts/durable-command-receipt-repository.ts');
const contract = await import('./server/modules/command-receipts/durable-command-receipt.ts');

await database.initializeDatabase();
try {
  const T_NOW = Date.parse('2026-12-21T00:00:00.000Z');
  const T_OLD = Date.parse('2026-12-20T00:00:00.000Z');
  const T_BN = T_NOW - FILE_MS;
  const iso = (ms) => new Date(ms).toISOString();
  const absent = path.join(directory, 'absent.json');

  const defaults = settings.defaultCommandReceiptsSettings();
  const defaultReading = settings.resolveCommandReceiptRetentionMs({ defaultPath: absent, homeDir: directory, env: {} });
  const fileReading = settings.resolveCommandReceiptRetentionMs({ settingsPath, homeDir: directory, env: {} });
  const envOnly = settings.resolveCommandReceiptRetentionMs({ defaultPath: absent, homeDir: directory, env: { COMMAND_RECEIPT_RETENTION_MS: String(FILE_MS) } });
  const envNamedFile = settings.resolveCommandReceiptRetentionMs({ homeDir: directory, env: { SERVER_SETTINGS_PATH: settingsPath } });

  const repository = repositoryModule.createDurableCommandReceiptRepository({ bootId: 'verify-boot', retentionMs: fileReading.retentionMs });
  repository.accept({ commandId: 'cmd-old', at: iso(T_OLD) });
  repository.accept({ commandId: 'cmd-boundary', at: iso(T_BN) });
  repository.accept({ commandId: 'cmd-live', at: iso(T_NOW) });
  repository.accept({ commandId: 'cmd-unknown', at: iso(T_NOW) });
  repository.transition('cmd-unknown', { to: 'running', at: iso(T_NOW), evidenceKind: 'provider-observed', evidenceRef: 'provider:started' });
  repository.adjudicatePriorBoot({ priorBootId: 'verify-boot', at: iso(T_NOW) });

  const db = database.getConnection();
  const liveRetainUntil = db.prepare('SELECT retain_until FROM command_receipts WHERE command_id = ?').get('cmd-live').retain_until;

  const intervals = [];
  const handle = retention.startProductionCommandReceiptRetention({
    source: repository,
    retentionMs: fileReading.retentionMs,
    now: () => T_NOW,
    startupDelayMs: 0,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return { unref() {} }; },
    log: () => {},
  });
  const diagnostics = retention.readCommandReceiptRetentionDiagnostics();
  const cmdOldGoneAtBoot = repository.read('cmd-old') === null;
  const cmdBoundaryPresentAtBoot = repository.read('cmd-boundary') !== null;
  const cmdLivePresentAtBoot = repository.read('cmd-live') !== null;

  const sqliteCount = db.prepare('SELECT COUNT(*) AS c FROM command_receipts').get().c;
  const sqliteOldest = db.prepare('SELECT MIN(created_at) AS o FROM command_receipts').get().o;

  const unknownBefore = repository.read('cmd-unknown');
  const unknownRetainUntil = db.prepare('SELECT retain_until FROM command_receipts WHERE command_id = ?').get('cmd-unknown').retain_until;
  const unknownAfterSweep = repository.read('cmd-unknown');

  const pastBoundDeletes = repository.sweepExpired(T_NOW + 2 * FILE_MS);
  const unknownGoneAfterBound = repository.read('cmd-unknown') === null;

  process.stdout.write('__READINGS__' + JSON.stringify({
    fileMs: FILE_MS,
    defaultRetentionMs: defaults.retentionMs,
    defaultReading,
    fileReading,
    envOnly,
    envNamedFile,
    liveRetainUntil,
    bootLastSweep: diagnostics === null ? null : diagnostics.lastSweep,
    diagnostics,
    sqliteCount,
    sqliteOldestIso: sqliteOldest === null ? null : iso(sqliteOldest),
    cmdOldGone: cmdOldGoneAtBoot,
    cmdBoundaryPresent: cmdBoundaryPresentAtBoot,
    cmdLivePresent: cmdLivePresentAtBoot,
    unknownBeforeBound: unknownRetainUntil > T_NOW,
    unknownBeforeState: unknownBefore === null ? null : unknownBefore.state,
    unknownHistoryBefore: unknownBefore === null ? null : unknownBefore.history.length,
    unknownAfterState: unknownAfterSweep === null ? null : unknownAfterSweep.state,
    unknownHistoryAfter: unknownAfterSweep === null ? null : unknownAfterSweep.history.length,
    autoReplayForbidden: contract.canAutoReplay('unknown') === false && contract.replayPolicy('unknown') === 'forbidden',
    pastBoundDeletes,
    unknownGoneAfterBound,
    intervalMs: intervals.length === 1 ? intervals[0].ms : null,
    intervalCount: intervals.length,
  }) + '\\n');
  handle.stop();
} finally {
  database.closeConnection();
  await rm(directory, { recursive: true, force: true });
}
`;

function loadReadings() {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', CHILD_CODE],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, TSX_TSCONFIG_PATH: path.join(REPO_ROOT, 'server/tsconfig.json') },
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not load the shipped modules through tsx (exit ${String(result.status)}): ` +
        `${String(result.stderr ?? '').trim() || 'no stderr'}`,
    );
  }
  // The shipped initializer logs to stdout, so the snapshot carries a unique marker line.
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

/** @type {Array<{ name: string, ok: boolean, detail?: string }>} */
const checks = [];
/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(name, ok, detail) {
  checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
  process.stdout.write(`[command-receipt-retention] ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ' — ' + detail}\n`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--check')) {
    process.stderr.write('usage: node scripts/verify-command-receipt-retention.mjs --check\n');
    process.exit(2);
  }

  let readings;
  try {
    readings = loadReadings();
  } catch (error) {
    process.stderr.write(`[command-receipt-retention] FAIL ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  check(
    'the shipped default retention is the 14-day horizon',
    readings.defaultRetentionMs === 14 * 24 * 60 * 60 * 1000 &&
      readings.defaultReading.retentionMs === readings.defaultRetentionMs &&
      readings.defaultReading.source === 'default',
    `default=${String(readings.defaultReading.retentionMs)} source=${String(readings.defaultReading.source)}`,
  );
  check(
    'the settings FILE overrides the shipped default',
    readings.fileReading.retentionMs === readings.fileMs &&
      readings.fileReading.source === 'file' &&
      readings.fileMs !== readings.defaultRetentionMs,
    `file=${String(readings.fileReading.retentionMs)} default=${String(readings.defaultRetentionMs)} source=${String(readings.fileReading.source)}`,
  );
  check(
    'a per-key environment variable is NOT consulted (no new ambient env)',
    readings.envOnly.retentionMs === readings.defaultRetentionMs,
    `bogusEnvResult=${String(readings.envOnly.retentionMs)} default=${String(readings.defaultRetentionMs)}`,
  );
  check(
    'SERVER_SETTINGS_PATH alone names the file the bound is read from',
    readings.envNamedFile.retentionMs === readings.fileMs,
    `envNamedFile=${String(readings.envNamedFile.retentionMs)} file=${String(readings.fileMs)}`,
  );
  check(
    'the bound stored on a newly accepted receipt is the FILE value',
    readings.liveRetainUntil === Date.parse('2026-12-21T00:00:00.000Z') + readings.fileMs,
    `retain_until=${String(readings.liveRetainUntil)}`,
  );
  check(
    'the boot sweep removed only the strictly-expired receipt',
    readings.bootLastSweep?.ok === true &&
      readings.bootLastSweep?.swept === 1 &&
      readings.cmdOldGone === true &&
      readings.cmdBoundaryPresent === true &&
      readings.cmdLivePresent === true,
    `swept=${String(readings.bootLastSweep?.swept)} oldGone=${String(readings.cmdOldGone)} boundary=${String(readings.cmdBoundaryPresent)} live=${String(readings.cmdLivePresent)}`,
  );
  check(
    'the diagnostics count matches the real temporary SQLite state',
    readings.diagnostics?.total === readings.sqliteCount && readings.diagnostics?.error === null,
    `diagnostics=${String(readings.diagnostics?.total)} sqlite=${String(readings.sqliteCount)}`,
  );
  check(
    'the diagnostics oldest accept instant matches the real temporary SQLite state',
    readings.diagnostics?.oldestAcceptedAt === readings.sqliteOldestIso,
    `diagnostics=${String(readings.diagnostics?.oldestAcceptedAt)} sqlite=${String(readings.sqliteOldestIso)}`,
  );
  check(
    'the diagnostics reports the last sweep outcome and the applied retention bound',
    readings.diagnostics?.lastSweep?.ok === true &&
      readings.diagnostics?.retentionMs === readings.fileMs &&
      readings.intervalCount === 1,
    `lastSweep=${String(readings.diagnostics?.lastSweep?.swept)} retention=${String(readings.diagnostics?.retentionMs)} interval=${String(readings.intervalMs)}`,
  );
  check(
    'an unknown receipt survives a sweep before its bound, unreplayed',
    readings.unknownBeforeBound === true &&
      readings.unknownBeforeState === 'unknown' &&
      readings.unknownAfterState === 'unknown' &&
      readings.unknownHistoryBefore === readings.unknownHistoryAfter &&
      readings.autoReplayForbidden === true,
    `state=${String(readings.unknownAfterState)} history=${String(readings.unknownHistoryBefore)}→${String(readings.unknownHistoryAfter)}`,
  );
  check(
    'an unknown receipt is deleted only by a sweep strictly past its bound',
    readings.pastBoundDeletes >= 1 && readings.unknownGoneAfterBound === true,
    `deleted=${String(readings.pastBoundDeletes)} gone=${String(readings.unknownGoneAfterBound)}`,
  );

  const failed = checks.filter((entry) => !entry.ok);
  process.stdout.write(
    `[command-receipt-retention] ${checks.length - failed.length}/${checks.length} readings held\n`,
  );
  if (failed.length > 0) process.exit(1);
  process.stdout.write('[command-receipt-retention] PASS\n');
}

main();
