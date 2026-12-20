/**
 * Transcript source access — no-mirror operator check (GOAL-072 / AC-553).
 *
 * This does not re-implement the regression. It runs the SAME harness the AC
 * names (`server/modules/observation/tests/transcript-source-access-regression.test.ts`)
 * and then checks the invariants that one page cannot state on its own, plus the
 * static shape the "no transcript mirror" contract requires:
 *
 *   1. the browser/server path stores NO complete provider-transcript copy — the
 *      availability contract carries only identity + read errors, the composed
 *      history read spreads the page rather than duplicating its rows, and the
 *      client reading keeps no `messages` field;
 *   2. a missing / unreadable / loading source is NEVER rendered as a successful
 *      empty transcript;
 *   3. a restored source recovers only through an explicit retry and never
 *      duplicates a message id (restore + reload + duplicate-row legs).
 *
 * Exits non-zero when the harness fails or any invariant is violated.
 *
 * RUNNABLE AS `node scripts/verify-transcript-no-mirror.mjs --check`.
 * The harness is TypeScript, so this file runs it under tsx rather than
 * documenting a loader the caller has to remember.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_PATH = join(
  REPO_ROOT,
  'server/modules/observation/tests/transcript-source-access-regression.test.ts',
);
const TSCONFIG_PATH = join(REPO_ROOT, 'server/tsconfig.json');
const AVAILABILITY_CONTRACT = join(
  REPO_ROOT,
  'server/modules/providers/services/sessions/transcript-source-availability.ts',
);
const SESSIONS_COMPOSITION = join(REPO_ROOT, 'server/modules/providers/services/sessions/index.ts');
const CLIENT_LEDGER = join(REPO_ROOT, 'src/modules/chat-session/store/core/sessionSourceAccess.ts');
const WORKSPACE_STORE = join(REPO_ROOT, 'src/modules/chat-session/store/workspace/sessionWorkspaceStore.ts');
const HISTORY_PAGE = join(REPO_ROOT, 'src/modules/chat-session/store/core/sessionHistoryPage.ts');

const EXPECTED_LEGS = [
  'available',
  'deleted',
  'loading',
  'partial',
  'stale-chain',
  'restored',
  'reload',
  'duplicate-row',
];

/** @type {Array<{ label: string, ok: boolean, detail?: string }>} */
const results = [];

/**
 * @param {string} label
 * @param {boolean} ok
 * @param {string} [detail]
 */
function check(label, ok, detail = '') {
  results.push({ label, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  let checkMode = false;
  for (const arg of argv) {
    if (arg === '--check') checkMode = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!checkMode) {
    throw new Error('usage: node scripts/verify-transcript-no-mirror.mjs --check');
  }
}

/**
 * Removes block and line comments so a prose mention of `messages:` does not
 * masquerade as a stored field.
 * @param {string} source
 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * Runs the real harness under tsx and returns its exit status.
 * @param {string} reportPath
 */
function runHarness(reportPath) {
  let cli;
  try {
    cli = createRequire(import.meta.url).resolve('tsx/cli');
  } catch (error) {
    throw new Error(`tsx could not be resolved (${error instanceof Error ? error.message : String(error)})`);
  }

  const child = spawnSync(
    process.execPath,
    [cli, '--tsconfig', TSCONFIG_PATH, '--test', TEST_PATH],
    {
      cwd: REPO_ROOT,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { ...process.env, TRANSCRIPT_SOURCE_ACCESS_REPORT: reportPath },
    },
  );
  if (child.error) throw new Error(`the regression harness could not be run (${child.error.message})`);
  if (child.status !== 0) {
    console.error(child.stdout ?? '');
    console.error(child.stderr ?? '');
  }
  return child.status ?? 1;
}

/** The static "no transcript mirror" shape of the browser/server path. */
async function verifyNoMirrorShape() {
  const availabilitySource = stripComments(await readFile(AVAILABILITY_CONTRACT, 'utf8'));
  check(
    'availability contract stores no message rows (no `messages` field)',
    !/\bmessages\s*:/.test(availabilitySource),
  );

  const compositionSource = await readFile(SESSIONS_COMPOSITION, 'utf8');
  check(
    'history composition spreads the page and adds only sourceAvailability (no second copy)',
    /return\s*\{\s*\.\.\.page,\s*sourceAvailability\s*\}/.test(compositionSource),
  );

  const ledgerSource = stripComments(await readFile(CLIENT_LEDGER, 'utf8'));
  check(
    'browser source ledger has no runtime imports (the harness evaluates the same module)',
    !/^\s*import\s+(?!type\b)/m.test(ledgerSource),
  );
  const readingTypeBody = /export type TranscriptSourceAccessReading = \{([\s\S]*?)\n\};/.exec(ledgerSource);
  check(
    'browser source ledger reading carries no `messages`/`rows` field',
    readingTypeBody !== null && !/\b(rows|messages)\s*:/.test(readingTypeBody[1]),
  );

  const workspaceSource = await readFile(WORKSPACE_STORE, 'utf8');
  check(
    'workspace store wires the source ledger (begin/accept/read)',
    /createTranscriptSourceAccessLedger/.test(workspaceSource)
      && /acceptSourcePage/.test(workspaceSource)
      && /getSourceAccess/.test(workspaceSource),
  );

  const pageSource = await readFile(HISTORY_PAGE, 'utf8');
  check(
    'history page carries sourceAvailability to the browser',
    /sourceAvailability/.test(pageSource),
  );
}

/** @param {any} report */
function verifyReport(report) {
  const legs = Array.isArray(report.legs) ? report.legs : [];
  const byName = new Map(legs.map((/** @type {any} */ leg) => [leg.leg, leg]));

  for (const leg of EXPECTED_LEGS) check(`harness records the ${leg} leg`, byName.has(leg));

  // 1. Runtime no-mirror: the availability carries no transcript, the reading
  //    carries no rows, and the empty-success rule is non-vacuous.
  const mirror = report.mirror ?? {};
  check(
    'the page availability carries identity + errors, never the transcript',
    mirror.availabilityHasMessages === false
      && Array.isArray(mirror.availabilityKeys)
      && mirror.availabilityKeys.every((/** @type {string} */ key) => ['state', 'identity', 'readErrors', 'emptyIsAuthoritative'].includes(key)),
    JSON.stringify(mirror.availabilityKeys ?? null),
  );
  check(
    'the browser reading carries no rows/messages of its own',
    mirror.readingHasRows === false,
    JSON.stringify(mirror.readingKeys ?? null),
  );

  // 2. A missing/loading source is never a successful empty transcript, and the
  //    control proves the discriminator is not vacuous.
  const control = report.legitimateEmpty;
  check(
    'control: a genuinely empty source IS an empty success (discriminator is not vacuous)',
    control?.reading?.phase === 'available' && control?.reading?.isSuccessfulEmpty === true,
  );
  for (const leg of ['deleted', 'loading']) {
    const record = byName.get(leg);
    check(
      `${leg}: never rendered as a successful empty transcript`,
      record?.applied === false && record?.isSuccessfulEmpty === false && record?.unique === true,
      record ? `applied=${record.applied} empty=${record.isSuccessfulEmpty}` : 'missing',
    );
  }
  const deleted = byName.get('deleted');
  check(
    'deleted: the missing reading keeps the anchored rows on screen',
    deleted?.rowsPreserved === true && deleted?.anchorPreserved === true && deleted?.messageCount === 3,
  );
  check(
    'deleted: the missing source exposes its read error category',
    (deleted?.errorCategories ?? []).includes('transcript-missing'),
  );

  const partial = byName.get('partial');
  check(
    'partial: an in-flight source with rows is applied but is not a successful empty',
    partial?.applied === true && partial?.phase === 'partial' && partial?.isSuccessfulEmpty === false,
  );

  // 3. Stale response never mutates; restore needs an explicit retry and never
  //    duplicates a message id.
  const stale = byName.get('stale-chain');
  check(
    'stale response: a superseded chain never mutates the active page',
    stale?.applied === false && stale?.reason === 'stale-chain' && stale?.rowsPreserved === true,
  );

  const restored = byName.get('restored');
  check(
    'restored source: applied only after the explicit retry, with unique ids',
    restored?.applied === true && restored?.phase === 'available' && restored?.unique === true && restored?.messageCount === 3,
  );

  for (const leg of ['reload', 'duplicate-row']) {
    const record = byName.get(leg);
    check(
      `${leg}: no duplicate message ids and the anchored row is kept`,
      record?.applied === true && record?.unique === true && record?.anchorPreserved === true && record?.messageCount === 3,
      record ? `rows=${record.messageCount} unique=${record.unique}` : 'missing',
    );
  }
}

async function main() {
  parseArgs(process.argv.slice(2));

  await verifyNoMirrorShape();

  const directory = await mkdtemp(join(os.tmpdir(), 'transcript-no-mirror-'));
  const reportPath = join(directory, 'report.json');
  try {
    const status = runHarness(reportPath);
    check('the source-access regression harness exits 0', status === 0, `exit=${status}`);
    if (status !== 0) return finish();

    let report;
    try {
      report = JSON.parse(await readFile(reportPath, 'utf8'));
    } catch (error) {
      check('the harness left a readable report', false, error instanceof Error ? error.message : String(error));
      return finish();
    }
    check('the harness left a readable report', true);
    verifyReport(report);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  return finish();
}

function finish() {
  const failed = results.filter((result) => !result.ok);
  console.log(`transcript-no-mirror: ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`verify-transcript-no-mirror: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
