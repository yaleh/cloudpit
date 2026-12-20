/**
 * Transcript source failure-matrix — operator check.
 *
 * This does not re-implement the matrix. It runs the SAME harness the AC names
 * (`server/modules/observation/tests/transcript-source-failure-matrix.test.ts`)
 * with a report path, then checks the cross-leg invariants that a single read
 * cannot state on its own:
 *
 *   · no failure leg returns a successful empty transcript (an empty page is
 *     only a success when the source was actually read and is genuinely empty);
 *   · no stale response mutates the active page;
 *   · source reappearance is recovered only through an explicit retry, and the
 *     recovered rows carry no duplicate message ids.
 *
 * Exits non-zero when the harness fails or any invariant is violated.
 *
 * RUNNABLE AS `node scripts/verify-transcript-source-failure-evidence.mjs --check`.
 * The harness is TypeScript, so this file runs it under tsx rather than
 * documenting a loader the caller has to remember — a criterion that names a
 * command must satisfy that command.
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
  'server/modules/observation/tests/transcript-source-failure-matrix.test.ts',
);
const TSCONFIG_PATH = join(REPO_ROOT, 'server/tsconfig.json');
const EXPECTED_LEGS = [
  'deleted',
  'temporarily-unreadable',
  'modified-during-page',
  'malformed-line',
  'provider-session-remap',
  'server-restart',
  'source-reappeared',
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
    throw new Error('usage: node scripts/verify-transcript-source-failure-evidence.mjs --check');
  }
}

/**
 * Runs the real harness under tsx and returns its exit status.
 *
 * @param {string} reportPath
 */
function runMatrix(reportPath) {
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
      env: { ...process.env, TRANSCRIPT_FAILURE_MATRIX_REPORT: reportPath },
    },
  );
  if (child.error) {
    throw new Error(`the failure matrix could not be run (${child.error.message})`);
  }
  if (child.status !== 0) {
    console.error(child.stdout ?? '');
    console.error(child.stderr ?? '');
  }
  return child.status ?? 1;
}

/**
 * The "an empty page is a success only when it is authoritative" reading.
 *
 * @param {{ state: string, emptyIsAuthoritative: boolean, messageCount: number }} reading
 */
function isSuccessfulEmpty(reading) {
  return reading.state === 'available'
    && reading.emptyIsAuthoritative === true
    && reading.messageCount === 0;
}

/** @param {any} report */
function verifyReport(report) {
  const legs = Array.isArray(report.legs) ? report.legs : [];
  const byName = new Map(legs.map((/** @type {any} */ leg) => [leg.leg, leg]));

  for (const leg of EXPECTED_LEGS) {
    check(`matrix records the ${leg} leg`, byName.has(leg));
  }

  // 1. No failure leg is a successful empty transcript.
  for (const leg of EXPECTED_LEGS) {
    const record = byName.get(leg);
    if (!record) continue;
    check(
      `${leg}: the failure reading is not a successful empty transcript`,
      !isSuccessfulEmpty(record.failure),
      `state=${record.failure.state} rows=${record.failure.messageCount} authoritativeEmpty=${record.failure.emptyIsAuthoritative}`,
    );
  }

  // 2. The discriminator is not vacuous: a genuinely empty source IS an empty success.
  const control = report.legitimateEmpty;
  check(
    'control: a genuinely empty transcript is available AND authoritative',
    control
      && control.state === 'available'
      && control.emptyIsAuthoritative === true
      && control.messageCount === 0
      && (control.readErrors ?? []).length === 0,
    control ? `state=${control.state} authoritativeEmpty=${control.emptyIsAuthoritative}` : 'missing',
  );

  // 3. Every retry actually recovered, and no recovered page repeats an id.
  for (const leg of EXPECTED_LEGS) {
    const record = byName.get(leg);
    if (!record?.retry) continue;
    check(
      `${leg}: explicit retry recovers without duplicate message ids`,
      record.retry.performed === true
        && record.retry.state === 'available'
        && record.retry.messageCount > 0
        && record.retry.unique === true,
      `state=${record.retry.state} rows=${record.retry.messageCount} unique=${record.retry.unique}`,
    );
  }

  // 4. Deleted: the readable evidence on screen survives the missing reading.
  const deleted = byName.get('deleted');
  check(
    'deleted: a missing reading does not erase evidence already on screen',
    deleted?.failureDiscarded === true && deleted?.previousEvidencePreserved === true,
  );

  // 5. ModifiedDuringPage: the stale response is refused, and the retry reads
  //    the source as it is NOW (the late row is present).
  const modified = byName.get('modified-during-page');
  check(
    'modified-during-page: no stale response mutates the active page',
    modified?.failure.state === 'stale'
      && (modified?.failure.readErrors ?? []).includes('transcript-stale')
      && modified?.failureDiscarded === true,
    modified ? `state=${modified.failure.state}` : 'missing',
  );
  check(
    'modified-during-page: the explicit retry reads the current source',
    modified?.retry?.messageCount === 4,
    modified?.retry ? `rows=${modified.retry.messageCount}` : 'missing',
  );

  // 6. Malformed line: an unparseable empty page is an explicit failure, and
  //    readable rows beside a bad line survive.
  const malformed = byName.get('malformed-line');
  const mixed = report.malformedMixed;
  check(
    'malformed-line: an unparseable empty page is an explicit parse failure',
    malformed?.failure.state === 'unavailable'
      && (malformed?.failure.readErrors ?? []).includes('transcript-parse-failed')
      && malformed?.failure.emptyIsAuthoritative === false,
    malformed ? `state=${malformed.failure.state}` : 'missing',
  );
  check(
    'malformed-line: readable rows beside a bad line are preserved',
    malformed?.readableEvidencePreserved === true
      && mixed?.availability?.messageCount === 3
      && mixed?.integrity?.malformedLines === 1,
    mixed ? `rows=${mixed.availability?.messageCount} malformed=${mixed.integrity?.malformedLines}` : 'missing',
  );

  // 7. Provider remap: the old response is stale by identity; the retry reads
  //    the new source and carries its identity.
  const remap = byName.get('provider-session-remap');
  check(
    'provider-session-remap: the old-source response is stale by identity',
    remap?.failureDiscarded === true,
  );
  check(
    'provider-session-remap: the retry names the remapped source',
    typeof remap?.retry?.identity?.providerSessionId === 'string'
      && remap.retry.identity.providerSessionId.length > 0
      && remap.retry.identity.providerSessionId !== remap.failure.identity?.providerSessionId,
    remap?.retry ? `${remap.failure.identity?.providerSessionId} -> ${remap.retry.identity.providerSessionId}` : 'missing',
  );

  // 8. Restart: a cold cache reproduces the warm reading exactly.
  const restart = byName.get('server-restart');
  check(
    'server-restart: a cold parse cache loses and duplicates no rows',
    restart?.restartEquivalent === true && restart?.failure.unique === true,
  );

  // 9. Reappearance: missing until an explicit retry, then recovered.
  const reappear = byName.get('source-reappeared');
  check(
    'source-reappeared: missing until an explicit retry',
    reappear?.failure.state === 'missing'
      && reappear?.failureDiscarded === true
      && reappear?.retry?.performed === true,
    reappear ? `first=${reappear.failure.state} retryRows=${reappear.retry?.messageCount}` : 'missing',
  );
  check(
    'source-reappeared: recovery does not duplicate message ids',
    reappear?.retry?.unique === true
      && reappear?.retry?.messageCount === 3
      && (reappear?.failure.ids ?? []).length === 0,
  );
}

async function main() {
  parseArgs(process.argv.slice(2));

  const directory = await mkdtemp(join(os.tmpdir(), 'transcript-failure-evidence-'));
  const reportPath = join(directory, 'report.json');
  try {
    const status = runMatrix(reportPath);
    check('the failure matrix harness exits 0', status === 0, `exit=${status}`);
    if (status !== 0) {
      return finish();
    }

    let report;
    try {
      report = JSON.parse(await readFile(reportPath, 'utf8'));
    } catch (error) {
      check('the failure matrix left a readable report', false, error instanceof Error ? error.message : String(error));
      return finish();
    }
    check('the failure matrix left a readable report', true);

    verifyReport(report);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  return finish();
}

function finish() {
  const failed = results.filter((result) => !result.ok);
  console.log(
    `transcript-source-failure-evidence: ${results.length - failed.length}/${results.length} checks passed`,
  );
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`verify-transcript-source-failure-evidence: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
