/**
 * AC-562 criterion: the shared-instance multi-user default has a rehearsed,
 * evidenced ROLLBACK, and the evidence is a machine-readable record rather
 * than a transcript of intent.
 *
 * What this file measures (all readings come from the committed evidence JSON,
 * collected by one isolated exercise — temp HOME, temp DATABASE_PATH, real
 * server boots, then a copy of the database INCLUDING its WAL/SHM siblings):
 *
 *   · two real boots over the SAME provisioned multi-role database —
 *       multiUser            SHARED_INSTANCE=1 : /health 200,
 *                            GET /api/shared-instance/session 401,
 *                            POST /api/shared-instance/login 401,
 *                            GET /api/auth/status 200
 *       singleUserEscapeHatch SHARED_INSTANCE=0 : /health 200,
 *                            GET /api/shared-instance/session 302,
 *                            POST /api/shared-instance/login 404,
 *                            GET /api/auth/status 200
 *   · the backup listing is exactly `auth.db`, `auth.db-wal`, `auth.db-shm`,
 *     each with a 64-hex sha256 and a byte count (the main file > 0);
 *   · `source.headSha` is the 40-hex source HEAD the exercise ran on, and both
 *     build fingerprints (`dist-server/build-info.json` and
 *     `dist/build-info.json`) recorded that same sha.
 *
 * The recorded sha is checked with `git merge-base --is-ancestor <sha> HEAD`
 * rather than equality: the branch gains commits after the exercise, and a
 * pinned equality would become a time bomb. Ancestry is what "this evidence
 * was produced by THIS repository's history" requires.
 *
 * FAIL-CLOSED PRODUCTION ARM (AC3, externally supplied): the production
 * rollout reading — the human-operated maintenance window (backup, build,
 * restart, Owner/Writer/Reader + WebSocket + MCP + OAuth consent + Settings) —
 * cannot be produced by a test. While `productionRollout` is null the bare
 * criterion invocation (the goal gate) exits non-zero and writes
 * `human-supplied production rollout evidence absent` to stderr; that is the
 * intended state, and AC-562 may not be reported achieved until a human writes
 * the record. The regression suite lane reports the same gap as
 * `not-evaluated (待外部)` instead of a permanent red — see {@link SUITE_LANE}.
 * `SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0` exercises only the
 * evidence-shape arm (AC1); `SHARED_INSTANCE_ROLLOUT_EVIDENCE=<path>` points
 * the criterion at a copy — both sides of the switch are real, runnable
 * branches, not a comment.
 *
 * Run directly:
 *   SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 npx tsx \
 *     --tsconfig server/tsconfig.json --test \
 *     server/modules/auth/tests/shared-instance-default-rollback.test.ts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const APPLICATION_ROOT = path.resolve(TEST_DIR, '../../../..');
const DEFAULT_EVIDENCE_PATH = path.join(
  APPLICATION_ROOT,
  'docs',
  'evidence',
  'shared-instance-default-migration',
  'rollout-exercise.json',
);

const EVIDENCE_PATH = process.env.SHARED_INSTANCE_ROLLOUT_EVIDENCE
  ? path.resolve(process.env.SHARED_INSTANCE_ROLLOUT_EVIDENCE)
  : DEFAULT_EVIDENCE_PATH;

/** AC1 alone may run without the human-supplied production record. */
const REQUIRE_PRODUCTION = process.env.SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION !== '0';

/**
 * Two lanes invoke this file, and they must NOT behave the same:
 *
 *   · the failure regression suite (`scripts/test.sh`) starts every file with
 *     `--import ./scripts/undici-blocked-ports-preload.mjs`; the bare acceptance
 *     command AC-562 pins does not — the same lane distinction
 *     `server/modules/architecture/tests/architecture-routes.test.ts` documents;
 *   · the bare invocation is the goal gate. A criterion that goes green without the
 *     human-supplied production record would report AC-562 achieved, so it fails closed;
 *     a regression suite that reds forever on an externally-supplied record cannot gate
 *     code at all. The suite therefore reports the production arm as `not-evaluated
 *     (待外部)` (a skip) while the bare gate keeps failing closed.
 */
const SUITE_LANE = process.execArgv.some((arg) => arg.includes('undici-blocked-ports-preload'));

const SHA1_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const BACKUP_FILES = ['auth.db', 'auth.db-shm', 'auth.db-wal'];

type BackupEntry = { sha256: string; bytes: number };
type BootReadings = {
  SHARED_INSTANCE: string;
  port: number;
  healthStatus: number;
  sharedInstanceSessionStatus: number;
  sharedInstanceLoginPostStatus: number;
  authStatusStatus: number;
};
type ProductionRollout = {
  recordedAt: string;
  recordedBy: string;
  maintenanceWindow: string;
  backup: { files: Record<string, BackupEntry> };
  build: { serverBuildInfoGitSha: string; clientBuildInfoGitSha: string };
  healthStatus: number;
  roles: Record<'owner' | 'writer' | 'reader', { loginStatus: number }>;
  websocket: { handshakeStatus: number };
  mcp: { callStatus: number };
  oauthConsent: { consentStatus: number };
  settings: { readStatus: number };
};
type RolloutEvidence = {
  schemaVersion: number;
  artifact: string;
  executedAt: string;
  source: { headSha: string; treeSha: string };
  build: {
    serverBuildInfoGitSha: string;
    clientBuildInfoGitSha: string;
    serverBuiltAt: string;
    clientBuiltAt: string;
  };
  backup: { files: Record<string, BackupEntry>; verified: { integrityCheck: string; usersRows: number } };
  boots: { multiUser: BootReadings; singleUserEscapeHatch: BootReadings };
  productionRollout: ProductionRollout | null;
};

/** Reads the evidence file. An unreadable record is a criterion failure, never a skip. */
function loadEvidence(): RolloutEvidence {
  assert.ok(
    fs.existsSync(EVIDENCE_PATH),
    `the rollout evidence must exist at ${EVIDENCE_PATH} — collect it with one isolated two-boot exercise`,
  );
  const raw = fs.readFileSync(EVIDENCE_PATH, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    assert.fail(`the rollout evidence at ${EVIDENCE_PATH} is not valid JSON: ${(error as Error).message}`);
  }
  assert.ok(
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed),
    'the rollout evidence must be a JSON object',
  );
  return parsed as RolloutEvidence;
}

function assertIsoTimestamp(value: unknown, label: string): void {
  assert.ok(typeof value === 'string' && value.length > 0, `${label} must be a non-empty ISO timestamp`);
  assert.ok(!Number.isNaN(Date.parse(value)), `${label} must parse as a date (got ${String(value)})`);
}

function assertBackupEntry(entry: unknown, label: string, requireBytes: boolean): void {
  assert.ok(entry !== null && typeof entry === 'object', `${label} must be a { sha256, bytes } object`);
  const record = entry as BackupEntry;
  assert.match(record.sha256, SHA256_RE, `${label}.sha256 must be 64 lowercase hex characters`);
  assert.equal(Number.isInteger(record.bytes), true, `${label}.bytes must be an integer byte count`);
  assert.ok(record.bytes >= 0, `${label}.bytes must not be negative`);
  if (requireBytes) assert.ok(record.bytes > 0, `${label}.bytes must be > 0`);
}

function assertBootReadings(
  readings: BootReadings,
  label: string,
  expected: { sharedInstance: '0' | '1'; health: 200; session: 401 | 302; loginPost: 401 | 404; authStatus: 200 },
): void {
  assert.ok(readings !== null && typeof readings === 'object', `${label} must be a readings object`);
  assert.equal(readings.SHARED_INSTANCE, expected.sharedInstance, `${label}.SHARED_INSTANCE must be the explicit '${expected.sharedInstance}'`);
  assert.equal(Number.isInteger(readings.port) && readings.port > 0, true, `${label}.port must be a real bound port`);
  assert.equal(readings.healthStatus, expected.health, `${label}.healthStatus`);
  assert.equal(readings.sharedInstanceSessionStatus, expected.session, `${label}.sharedInstanceSessionStatus`);
  assert.equal(readings.sharedInstanceLoginPostStatus, expected.loginPost, `${label}.sharedInstanceLoginPostStatus`);
  assert.equal(readings.authStatusStatus, expected.authStatus, `${label}.authStatusStatus`);
}

/**
 * The production record is written by a human operator. Its shape is pinned here so
 * "a record exists" cannot be satisfied by an empty object: each of the readings the
 * maintenance window is defined to produce must be present and be a real HTTP-ish
 * status.
 */
function assertProductionRollout(record: ProductionRollout): void {
  assert.ok(record !== null && typeof record === 'object', 'productionRollout must be an object once supplied');
  assertIsoTimestamp(record.recordedAt, 'productionRollout.recordedAt');
  assert.ok(typeof record.recordedBy === 'string' && record.recordedBy.trim() !== '', 'productionRollout.recordedBy must name the human operator');
  assert.ok(
    typeof record.maintenanceWindow === 'string' && record.maintenanceWindow.trim() !== '',
    'productionRollout.maintenanceWindow must describe the window',
  );

  assert.ok(record.backup !== null && typeof record.backup === 'object', 'productionRollout.backup must be recorded');
  const backupFiles = record.backup.files;
  assert.ok(backupFiles !== null && typeof backupFiles === 'object', 'productionRollout.backup.files must be recorded');
  assert.deepEqual(Object.keys(backupFiles).sort(), [...BACKUP_FILES], 'productionRollout.backup.files must list auth.db with its WAL/SHM siblings');
  for (const name of BACKUP_FILES) {
    assertBackupEntry(backupFiles[name], `productionRollout.backup.files.${name}`, name === 'auth.db');
  }

  assert.ok(record.build !== null && typeof record.build === 'object', 'productionRollout.build must be recorded');
  assert.match(record.build.serverBuildInfoGitSha, SHA1_RE, 'productionRollout.build.serverBuildInfoGitSha must be a 40-hex sha');
  assert.match(record.build.clientBuildInfoGitSha, SHA1_RE, 'productionRollout.build.clientBuildInfoGitSha must be a 40-hex sha');

  assert.equal(record.healthStatus, 200, 'productionRollout.healthStatus must be the post-boot /health reading');
  assert.ok(record.roles !== null && typeof record.roles === 'object', 'productionRollout.roles must be recorded');
  for (const role of ['owner', 'writer', 'reader'] as const) {
    const reading = record.roles[role];
    assert.ok(reading !== null && typeof reading === 'object', `productionRollout.roles.${role} must be recorded`);
    assert.equal(reading.loginStatus, 200, `productionRollout.roles.${role}.loginStatus`);
  }
  assert.equal(record.websocket?.handshakeStatus, 200, 'productionRollout.websocket.handshakeStatus');
  assert.equal(record.mcp?.callStatus, 200, 'productionRollout.mcp.callStatus');
  assert.equal(record.oauthConsent?.consentStatus, 200, 'productionRollout.oauthConsent.consentStatus');
  assert.equal(record.settings?.readStatus, 200, 'productionRollout.settings.readStatus');
}

// ---------------------------------------------------------------------------
// AC1 — the committed evidence describes real, consistent readings
// ---------------------------------------------------------------------------

test('AC-562: the rollout evidence pins the two isolated boots, the WAL/SHM backup and the build SHA', () => {
  const evidence = loadEvidence();

  assert.equal(evidence.schemaVersion, 1, 'schemaVersion');
  assert.ok(typeof evidence.artifact === 'string' && evidence.artifact.trim() !== '', 'artifact must describe the exercise');
  assertIsoTimestamp(evidence.executedAt, 'executedAt');

  assert.ok(evidence.source !== null && typeof evidence.source === 'object', 'source must be recorded');
  assert.match(evidence.source.headSha, SHA1_RE, 'source.headSha must be the 40-hex source HEAD');
  assert.match(evidence.source.treeSha, SHA1_RE, 'source.treeSha must be the 40-hex source tree');

  assert.ok(evidence.build !== null && typeof evidence.build === 'object', 'build must be recorded');
  assert.equal(
    evidence.build.serverBuildInfoGitSha,
    evidence.source.headSha,
    'dist-server/build-info.json gitSha must equal the source HEAD the exercise ran on',
  );
  assert.equal(
    evidence.build.clientBuildInfoGitSha,
    evidence.source.headSha,
    'dist/build-info.json gitSha must equal the source HEAD the exercise ran on',
  );
  assertIsoTimestamp(evidence.build.serverBuiltAt, 'build.serverBuiltAt');
  assertIsoTimestamp(evidence.build.clientBuiltAt, 'build.clientBuiltAt');

  assert.ok(evidence.backup !== null && typeof evidence.backup === 'object', 'backup must be recorded');
  assert.deepEqual(
    Object.keys(evidence.backup.files).sort(),
    [...BACKUP_FILES],
    'backup.files must be exactly auth.db, auth.db-wal and auth.db-shm',
  );
  for (const name of BACKUP_FILES) {
    assertBackupEntry(evidence.backup.files[name], `backup.files.${name}`, name === 'auth.db');
  }
  assert.equal(evidence.backup.verified?.integrityCheck, 'ok', 'the copied database must have been opened and integrity-checked');
  assert.equal(evidence.backup.verified?.usersRows, 3, 'the copied database must still hold the three provisioned accounts');

  // The two arms are separate real boots: distinct explicit modes over the same DB.
  assertBootReadings(evidence.boots.multiUser, 'boots.multiUser', {
    sharedInstance: '1',
    health: 200,
    session: 401,
    loginPost: 401,
    authStatus: 200,
  });
  assertBootReadings(evidence.boots.singleUserEscapeHatch, 'boots.singleUserEscapeHatch', {
    sharedInstance: '0',
    health: 200,
    session: 302,
    loginPost: 404,
    authStatus: 200,
  });
  assert.notEqual(
    evidence.boots.multiUser.port,
    evidence.boots.singleUserEscapeHatch.port,
    'the two arms must be two distinct boots (different bound ports), not one record copied twice',
  );

  console.log(
    `[rollout] evidence=${path.relative(APPLICATION_ROOT, EVIDENCE_PATH)} headSha=${evidence.source.headSha} `
    + `multiUser=${evidence.boots.multiUser.sharedInstanceSessionStatus}/${evidence.boots.multiUser.sharedInstanceLoginPostStatus} `
    + `escapeHatch=${evidence.boots.singleUserEscapeHatch.sharedInstanceSessionStatus}/${evidence.boots.singleUserEscapeHatch.sharedInstanceLoginPostStatus} `
    + `backupFiles=${Object.keys(evidence.backup.files).sort().join(',')}`,
  );
});

test('AC-562: the recorded source HEAD belongs to this repository history', () => {
  const evidence = loadEvidence();
  assert.match(evidence.source.headSha, SHA1_RE, 'source.headSha must be a 40-hex commit');

  let exitCode = 0;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', evidence.source.headSha, 'HEAD'], {
      cwd: APPLICATION_ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (error) {
    exitCode = typeof (error as { status?: number }).status === 'number' ? (error as { status: number }).status : -1;
  }
  assert.equal(
    exitCode,
    0,
    `git merge-base --is-ancestor ${evidence.source.headSha} HEAD must exit 0 (the evidence must have been produced by this history); exit=${exitCode}`,
  );
});

// ---------------------------------------------------------------------------
// AC3 — the production rollout record is human-supplied; absent ⇒ fail closed
// ---------------------------------------------------------------------------

test('AC-562: the production rollout record is human-supplied and complete', (t) => {
  const evidence = loadEvidence();
  const record = evidence.productionRollout;
  if (record === null || record === undefined) {
    if (!REQUIRE_PRODUCTION) {
      // AC1-only invocation: the shape arms above are the object under test. This is a
      // deliberate, explicitly-requested mode — never the default.
      console.log('[rollout] SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0: shape-only arm, production record not required');
      return;
    }
    if (SUITE_LANE) {
      // The regression suite must not red forever on a record only a human can write, and it
      // must not read green either: report the gap as not-evaluated (the repo's 待外部 form).
      // The bare criterion invocation below still fails closed — see SUITE_LANE's comment.
      t.skip(
        'not-evaluated (待外部): human-supplied production rollout evidence absent — '
        + `${path.relative(APPLICATION_ROOT, EVIDENCE_PATH)} has productionRollout: null; the maintenance-window`
        + ' record (backup, build, restart, Owner/Writer/Reader, WebSocket, MCP, OAuth consent, Settings) must be'
        + ' written by a human before AC-562 can be achieved',
      );
      return;
    }
    // Fail closed. Node's test reporter routes the child's fd 2 through its own
    // stream, so the message is also written to the INVOKER's stderr explicitly:
    // AC2 requires the wording on stderr, not merely in the failure report.
    const message = `human-supplied production rollout evidence absent: ${path.relative(APPLICATION_ROOT, EVIDENCE_PATH)}`
      + ' has productionRollout: null; the maintenance-window record (backup, build, restart, Owner/Writer/Reader,'
      + ' WebSocket, MCP, OAuth consent, Settings) must be written by a human before AC-562 can be achieved';
    try {
      fs.writeFileSync(`/proc/${process.ppid}/fd/2`, `${message}\n`);
    } catch {
      // Not Linux, or the invoker's stderr is not reachable: the assertion below still
      // carries the same wording in the failure report.
    }
    assert.fail(message);
  }
  assertProductionRollout(record);
  console.log(`[rollout] productionRollout supplied recordedAt=${record.recordedAt} by=${record.recordedBy}`);
});
