// scripts/test-env-hygiene.test.mjs — the guard for the server suite's environment contract.
//
// WHAT IT PROTECTS. `npm run test:server` and `scripts/test.sh` (the fan-in harness) run the same
// files and must measure the same environment. `scripts/test.sh` scrubs the host shell's
// live-server switches and provisions a migrated, run-private DB; before this guard the npm
// entrypoint did neither, so on this host it ran against the operator's LIVE database and live
// resident/voice flags. Measured 2026-12-17 (develop c64a34512): 5104 tests / 14 fail through the
// leaked entrypoint vs 0 fail through the scrubbed one, and three files at the same concurrency
// read 16 pass / 6 fail leaked against 22 / 0 scrubbed. The live DB is also what makes a run sit
// long enough to be killed — node then reports the in-flight tests as `cancelled` ("Promise
// resolution is still pending…"), the recorded `fail 0 / cancelled 593` shape.
//
// WHY IT SPAWNS THE REAL ENTRYPOINT. The contract is about the environment the RUNNER receives,
// not the text of a script. `QUAY_SERVER_SUITE_PRINT_ENV=1` makes scripts/server-suite.sh run its
// scrub + migration and then print what the runner would see; the test poisons its own environment
// with one member of each family and asserts none survives, that DATABASE_PATH was replaced by a
// suite-owned file, and that the file is MIGRATED (the `sessions` table exists — an empty stub is
// exactly the clean-host failure mode: SQLITE_ERROR in claude-resident-dispatch-hook,
// provider-token-usage, session-creation-selection and chat-edit-preparation).
//
// FALSE FORM (must be red). Point this spawn at the pre-change entrypoint — the bare
// `with-memory-cap.sh tsx …` command package.json used to spell inline — and every poisoned name
// survives and no suite database exists: the assertions below fail by name.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const ENTRYPOINT = process.env.QUAY_SERVER_SUITE_ENTRYPOINT ?? path.join(ROOT, 'scripts', 'server-suite.sh');

/** One representative per family scripts/test.sh scrubs, plus the two named outright. */
const POISON = {
  RESIDENT_RUN_IS_TURN: '1',
  VOICE_CAPTURE: 'audio',
  DATABASE_PATH: '/home/example/.cloudpit/auth.db',
  VOICE_REALTIME_SETTINGS_PATH: '/home/example/.config/cloudpit/voice-realtime.settings.json',
  SENSEVOICE_MODEL_DIR: '/home/example/models/sensevoice',
};

test('npm run test:server scrubs the live-server host env and provisions a migrated suite DB', () => {
  const result = spawnSync('bash', [ENTRYPOINT, ...process.argv.slice(2)], {
    encoding: 'utf8',
    env: { ...process.env, ...POISON, QUAY_SERVER_SUITE_PRINT_ENV: '1' },
  });
  assert.equal(
    result.status,
    0,
    `the entrypoint must report its environment (status=${result.status}, stderr=${result.stderr})`,
  );

  const lastLine = result.stdout.trim().split('\n').at(-1) ?? '';
  const reading = JSON.parse(lastLine);
  // DATABASE_PATH is the one family member that must be REPLACED rather than dropped (the suite
  // needs a database); it is asserted below against the suite-owned path.
  for (const name of Object.keys(POISON).filter((key) => key !== 'DATABASE_PATH')) {
    assert.equal(
      reading.env.includes(name),
      false,
      `${name} leaked from the host shell into the server suite — scripts/server-suite.sh must scrub ` +
        `it (and scripts/test.sh must keep scrubbing it); see this file's header`,
    );
  }

  assert.notEqual(reading.databasePath, null, 'the suite must run against its own DATABASE_PATH, not the legacy stub path');
  assert.notEqual(
    reading.databasePath,
    POISON.DATABASE_PATH,
    'the suite must never run against the host shell\'s live database',
  );
  assert.equal(
    reading.sessionsTable,
    1,
    'the provisioned suite database must be MIGRATED (a `sessions` table) — an empty stub reds the four ' +
      'files named in this file\'s header with SQLITE_ERROR',
  );

  // It must not strip the environment wholesale: unrelated inherited variables survive.
  assert.equal(reading.env.includes('PATH'), true, 'the entrypoint must keep the environment apart from the scrubbed families');
});
