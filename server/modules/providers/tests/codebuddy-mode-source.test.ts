/**
 * codebuddy resident session — where the recorded `permission_mode` came from.
 *
 * THE DEFECT (measured 2026-12-10, session `cb4cc44a-…`): every function call
 * ran under `default` while the row said `bypassPermissions`, and the CLI
 * logged 23 `[tool-permission] ASK … mode=default` lines. A session row cannot
 * say whether its mode was an explicit composer choice or a leftover reading,
 * so reopening a legacy `default` row replays it as a user choice and turns
 * every tool call into an approval prompt.
 *
 * WHAT THIS FILE PINS, ARM BY ARM:
 *
 *   (a) explicit selection: a send records `permission_mode='default'` together
 *       with `mode_source='explicit'`, and the active-model read face returns
 *       both fields;
 *   (b) inherited posture: a resident launch/restore records the posture every
 *       resident driver pins (`bypassPermissions`) as `inherited`, and never
 *       replaces a mode the row already recorded;
 *   (c) legacy repair: only `resident` + `legacy` + `default` rows are moved by
 *       the explicit repair command, while the read/launch path modifies
 *       nothing (no silent overwrite of an explicit Always Ask);
 *   (d) the resident posture is a capability facet — not a provider-id branch —
 *       and the Claude/Codex/codebuddy driver constants agree with it, while
 *       agy (whose resident runtime keeps the stored mode) states none.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-mode-source.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.JWT_SECRET ??= 'codebuddy-mode-source-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, getConnection } = await import('@/modules/database/core/index.js');
const { initializeDatabase } = await import('@/modules/database/init-db.js');
const { sessionsDb } = await import('@/modules/database/repositories/sessions/sessions.db.js');
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { providerModelsService } = await import(
  '@/modules/providers/services/provider-models.service.js'
);
const { defaultResidentLaunchOptions } = await import(
  '@/modules/providers/services/resident-launch-options.service.js'
);
const { CODEBUDDY_RESIDENT_PERMISSION_MODE } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-model-recording.js'
);
const { RESIDENT_PERMISSION_MODE } = await import(
  '@/modules/providers/list/claude/lifecycle/resident-process.types.js'
);
const { CODEX_RESIDENT_PERMISSION_MODE } = await import(
  '@/modules/providers/list/codex/host/codex-host-driver.contract.js'
);

const PROJECT_PATH = '/workspace/mode-source-project';

/** Runs one arm against a throwaway database file, never the operator's own. */
async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'codebuddy-mode-source-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await writeFile(databasePath, '');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/**
 * Creates one codebuddy session row whose model is already recorded, so the
 * read face answers from the row instead of reading the provider catalog.
 */
function seedSession(sessionId: string, options: { permissionMode?: string; lifecycleMode?: string } = {}): void {
  sessionsDb.createAppSession(sessionId, 'codebuddy', PROJECT_PATH, 'Mode Source Session', {
    model: 'hy4std',
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(options.lifecycleMode === 'resident' ? { lifecycleMode: 'resident' as const } : {}),
  });
}

/** Rewrites a seeded row into an exact provenance shape (legacy fixtures). */
function forceRow(
  sessionId: string,
  row: { lifecycleMode: string; permissionMode: string | null; modeSource: string | null },
): void {
  getConnection()
    .prepare(
      `UPDATE sessions
       SET lifecycle_mode = ?, permission_mode = ?, mode_source = ?
       WHERE session_id = ?`,
    )
    .run(row.lifecycleMode, row.permissionMode, row.modeSource, sessionId);
}

/** The three fields this task is about, as the row stores them. */
function modeReading(sessionId: string): {
  lifecycleMode: string | null;
  permissionMode: string | null;
  modeSource: string | null;
} {
  const row = sessionsDb.getSessionById(sessionId);
  return {
    lifecycleMode: row?.lifecycle_mode ?? null,
    permissionMode: row?.permission_mode ?? null,
    modeSource: row?.mode_source ?? null,
  };
}

test('an explicit selection records default + explicit and the read face returns both', async () => {
  await withIsolatedDatabase(async () => {
    seedSession('explicit-arm');
    assert.deepEqual(modeReading('explicit-arm'), {
      lifecycleMode: null,
      permissionMode: null,
      modeSource: null,
    });

    // The send funnel records the mode the user picked.
    const stored = providerModelsService.setSessionPermissionMode('codebuddy', 'explicit-arm', 'default');
    assert.notEqual(stored, null);
    assert.deepEqual(modeReading('explicit-arm'), {
      lifecycleMode: null,
      permissionMode: 'default',
      modeSource: 'explicit',
    });

    // The active-model read face knows both facts, so the composer does not
    // have to guess whether the mode was a choice.
    const reading = await providerModelsService.resolveSessionModel('codebuddy', {
      sessionId: 'explicit-arm',
    });
    assert.equal(reading.permissionMode, 'default');
    assert.equal(reading.modeSource, 'explicit');
    assert.equal(reading.source, 'session');

    // A mode the provider does not list is never stored (the capability matrix
    // is still the gate), so its provenance cannot appear either.
    assert.equal(
      providerModelsService.setSessionPermissionMode('codebuddy', 'explicit-arm', 'not-a-mode'),
      null,
    );
    assert.deepEqual(modeReading('explicit-arm'), {
      lifecycleMode: null,
      permissionMode: 'default',
      modeSource: 'explicit',
    });
  });
});

test('a resident launch records the inherited posture and never replaces a recorded mode', async () => {
  await withIsolatedDatabase(async () => {
    // (b1) A row that never stated a mode: the resident posture is recorded as
    // inherited, so a reader can tell it apart from a user choice.
    seedSession('inherited-arm', { lifecycleMode: 'resident' });
    const bag = await defaultResidentLaunchOptions('codebuddy', 'inherited-arm');
    assert.deepEqual(modeReading('inherited-arm'), {
      lifecycleMode: 'resident',
      permissionMode: 'bypassPermissions',
      modeSource: 'inherited',
    });
    // The launch bag itself is unchanged: every resident driver already pins
    // this posture, and a provider whose driver pins none (agy) inherits none.
    assert.equal(bag.permissionMode, undefined);

    const reading = await providerModelsService.resolveSessionModel('codebuddy', {
      sessionId: 'inherited-arm',
    });
    assert.equal(reading.permissionMode, 'bypassPermissions');
    assert.equal(reading.modeSource, 'inherited');

    // (b2) A row whose mode the user really chose is left exactly as it is:
    // the launch never turns an explicit Always Ask into something else.
    seedSession('inherited-explicit-arm', { lifecycleMode: 'resident', permissionMode: 'default' });
    await defaultResidentLaunchOptions('codebuddy', 'inherited-explicit-arm');
    assert.deepEqual(modeReading('inherited-explicit-arm'), {
      lifecycleMode: 'resident',
      permissionMode: 'default',
      modeSource: 'explicit',
    });

    // The repository gate is the same fact: an inherited write on a row that
    // already recorded a mode reports no change.
    assert.equal(
      sessionsDb.inheritSessionPermissionMode('inherited-explicit-arm', 'bypassPermissions'),
      false,
    );
    assert.deepEqual(modeReading('inherited-explicit-arm'), {
      lifecycleMode: 'resident',
      permissionMode: 'default',
      modeSource: 'explicit',
    });
  });
});

test('the legacy resident default repair moves only the matching row; reads never write', async () => {
  await withIsolatedDatabase(async () => {
    seedSession('legacy-arm', { lifecycleMode: 'resident' });
    forceRow('legacy-arm', {
      lifecycleMode: 'resident',
      permissionMode: 'default',
      modeSource: 'legacy',
    });

    // Reading the row — through the active-model face and through the resident
    // launch assembly — changes nothing. A silent repair here would break the
    // contract that an explicit Always Ask is obeyed.
    const before = modeReading('legacy-arm');
    const reading = await providerModelsService.resolveSessionModel('codebuddy', {
      sessionId: 'legacy-arm',
    });
    assert.equal(reading.permissionMode, 'default');
    assert.equal(reading.modeSource, 'legacy');
    await defaultResidentLaunchOptions('codebuddy', 'legacy-arm');
    assert.deepEqual(modeReading('legacy-arm'), before);

    // The explicit repair entry is the one writer, and it states what changed.
    const repair = providerModelsService.repairLegacyResidentPermissionMode('codebuddy', 'legacy-arm');
    assert.ok(repair, 'the repair must answer for an existing row');
    assert.equal(repair.repaired, true);
    assert.equal(repair.posture, 'bypassPermissions');
    assert.deepEqual(repair.before, {
      lifecycleMode: 'resident',
      permissionMode: 'default',
      modeSource: 'legacy',
    });
    assert.deepEqual(repair.after, {
      lifecycleMode: 'resident',
      permissionMode: 'bypassPermissions',
      modeSource: 'explicit',
    });
    assert.deepEqual(modeReading('legacy-arm'), repair.after);

    // Repeating it is a no-op: the row no longer matches the legacy predicate.
    assert.equal(
      providerModelsService.repairLegacyResidentPermissionMode('codebuddy', 'legacy-arm')?.repaired,
      false,
    );
    assert.deepEqual(modeReading('legacy-arm'), repair.after);

    // A per-run row is not the row that reopens into approvals, even with the
    // same mode/source values.
    seedSession('legacy-per-run-arm');
    forceRow('legacy-per-run-arm', {
      lifecycleMode: 'per-run',
      permissionMode: 'default',
      modeSource: 'legacy',
    });
    const perRunBefore = modeReading('legacy-per-run-arm');
    assert.equal(
      providerModelsService.repairLegacyResidentPermissionMode('codebuddy', 'legacy-per-run-arm')?.repaired,
      false,
    );
    assert.deepEqual(modeReading('legacy-per-run-arm'), perRunBefore);

    // Nor is a resident row whose mode the user really chose.
    seedSession('explicit-resident-arm', { lifecycleMode: 'resident', permissionMode: 'default' });
    const explicitBefore = modeReading('explicit-resident-arm');
    assert.equal(
      providerModelsService.repairLegacyResidentPermissionMode('codebuddy', 'explicit-resident-arm')?.repaired,
      false,
    );
    assert.deepEqual(modeReading('explicit-resident-arm'), explicitBefore);

    // No row, no answer (the route turns this into 404).
    assert.equal(providerModelsService.repairLegacyResidentPermissionMode('codebuddy', 'no-such-row'), null);
  });
});

test('the resident posture is a capability facet shared by every resident driver', () => {
  // The three drivers pin the same posture; the capability row states it once
  // for the launch assembly and the repair, so a consumer never branches on a
  // provider id. A driver that changes its constant reds here instead of
  // silently diverging from the row a restore reads.
  assert.equal(RESIDENT_PERMISSION_MODE, 'bypassPermissions');
  assert.equal(CODEX_RESIDENT_PERMISSION_MODE, RESIDENT_PERMISSION_MODE);
  assert.equal(CODEBUDDY_RESIDENT_PERMISSION_MODE, RESIDENT_PERMISSION_MODE);

  for (const provider of ['claude', 'codex', 'codebuddy'] as const) {
    const capabilities = providerCapabilitiesService.getProviderCapabilities(provider);
    assert.equal(
      capabilities?.residentPermissionMode,
      RESIDENT_PERMISSION_MODE,
      `${provider} must state the resident posture`,
    );
    assert.ok(
      capabilities?.permissionModes.includes(RESIDENT_PERMISSION_MODE),
      `${provider} must list the posture it pins`,
    );
  }

  // agy's resident runtime keeps the stored mode, so a launch must not invent
  // one for it — the absence of the facet is the contract.
  assert.equal(providerCapabilitiesService.getProviderCapabilities('agy')?.residentPermissionMode, undefined);
});
