/**
 * agy provider — the A decision (2026-12-08): agy is RESIDENT-ONLY.
 *
 * The decision rests on two measured facts:
 *
 *   · a PLAIN agy 1.5.25 resident ACP server — one that never calls
 *     `authenticate({methodId: "gateway"})` — advertises built-in models only
 *     and answers `-32602 Unknown model ID` to `session/set_model` for every
 *     custom id (`gap-agy-resident-custom-model-experiment`, five-arm matrix);
 *     this is a ROUTE-scoped reading, not a claim that ACP can never select a
 *     gateway model: agy 1.5.26's native gateway authentication exposes a
 *     service-specific catalog and accepts `set_model` (measured; see
 *     docs/proposals/agy-provider-integration.md §9). The shipping app does not
 *     implement that route, so the resident-only lifecycle declaration below is
 *     unchanged — native gateway model selection and the resident lifecycle are
 *     two separate facts;
 *   · the ONLY path that selected a custom model was the per-run headless
 *     runtime (`agy --print --model v41`), and per-run is removed here because
 *     two agy processes must not hold the same conversation.
 *
 * This criterion pins the four consequences, each read off the shipping code:
 *
 *   1. the capability row declares `resident` only and remains the default, and
 *      the model library may not persist custom rows for it;
 *   2. a stored `per-run` agy row is migrated to `resident` by the real database
 *      migration, while another provider's per-run row is untouched;
 *   3. a per-run dispatch is refused with a readable resident-only error rather
 *      than spawning a second process;
 *   4. a legacy custom model is filtered out of the catalog (and its active
 *      value falls back to a built-in), so it cannot be selected.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-resident-only.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.JWT_SECRET ??= 'agy-resident-only-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { AgyProviderModels } = await import('@/modules/providers/list/agy/agy-models.provider.js');
const { AgyProvider } = await import('@/modules/providers/list/agy/agy.provider.js');
const { closeConnection, getConnection, initializeDatabase } = await import(
  '@/modules/database/index.js'
);
const { AppError } = await import('@/shared/utils.js');

const BUILTIN_IDS = [
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
];

test('the capability row declares resident only and refuses custom rows', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.deepEqual([...row.lifecycleModes], ['resident'], 'per-run was removed with its runtime');
  assert.equal(row.defaultLifecycleMode, 'resident', 'resident is the only and the default mode');
  assert.deepEqual(
    providerCapabilitiesService.resolveLifecycleModes('agy'),
    ['resident'],
    'creation validation reads the same single mode',
  );
  assert.equal(
    row.supportsCustomModels,
    false,
    'the library must not persist a model the resident runtime cannot select',
  );
});

test('native gateway model selection does not widen the resident-only declaration', () => {
  // agy 1.5.26 can select gateway models after an explicit
  // `authenticate({methodId: "gateway"})` (docs/proposals/agy-provider-integration.md
  // §9). That is a native CLI capability on a different route, not an app
  // lifecycle mode: the shipping app still spawns plain `agy acp`, owns one
  // resident process, and its capability row stays resident-only with custom
  // rows disabled.
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.deepEqual([...row.lifecycleModes], ['resident'], 'gateway auth is not a lifecycle mode');
  assert.equal(row.defaultLifecycleMode, 'resident', 'the resident default is unaffected');
  assert.equal(
    row.supportsCustomModels,
    false,
    'a gateway catalog is not a licence for the app to persist custom model rows',
  );
  assert.deepEqual(
    providerCapabilitiesService.resolveLifecycleModes('agy'),
    ['resident'],
    'creation validation still offers no second mode',
  );
});

test('the real migration moves stored per-run agy sessions to resident and leaves others alone', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agy-resident-only-'));

  try {
    closeConnection();
    process.env.DATABASE_PATH = path.join(directory, 'auth.db');
    await initializeDatabase();

    // Rows written by an older build: the column exists, but agy sessions still
    // carry the mode that build defaulted to.
    getConnection().prepare(
      'INSERT INTO sessions (session_id, provider, lifecycle_mode) VALUES (?, ?, ?)',
    ).run('agy-legacy-per-run', 'agy', 'per-run');
    getConnection().prepare(
      'INSERT INTO sessions (session_id, provider, lifecycle_mode) VALUES (?, ?, ?)',
    ).run('agy-already-resident', 'agy', 'resident');
    getConnection().prepare(
      'INSERT INTO sessions (session_id, provider, lifecycle_mode) VALUES (?, ?, ?)',
    ).run('claude-still-per-run', 'claude', 'per-run');

    // A second startup is what runs the migration over those rows (the first
    // one created the table before the rows existed).
    closeConnection();
    await initializeDatabase();

    const modeOf = (sessionId: string): string | null => {
      const row = getConnection()
        .prepare('SELECT lifecycle_mode FROM sessions WHERE session_id = ?')
        .get(sessionId) as { lifecycle_mode: string | null } | undefined;
      return row?.lifecycle_mode ?? null;
    };

    assert.equal(modeOf('agy-legacy-per-run'), 'resident', 'a stored per-run agy row must become resident');
    assert.equal(modeOf('agy-already-resident'), 'resident', 'the migration is idempotent');
    assert.equal(
      modeOf('claude-still-per-run'),
      'per-run',
      'another provider\'s per-run row must not be touched',
    );

    // Third startup: no row changes, so the migration stays a no-op.
    closeConnection();
    await initializeDatabase();
    assert.equal(modeOf('agy-legacy-per-run'), 'resident');
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test('a per-run dispatch is refused with a readable resident-only error', async () => {
  const provider = new AgyProvider();
  assert.ok(provider.hostDriver, 'the resident driver stays mounted');

  await assert.rejects(
    () => provider.runtime.run(
      'hello',
      { sessionId: 'agy-per-run-dispatch' },
      { send(): void {}, setSessionId(): void {} },
      {
        resolveProviderSessionId: () => null,
        resolveResumeModel: async (_sessionId: string, requested: string | null) => requested,
        getProviderModels: async () => [],
        normalizeMessage: (raw: unknown) => raw,
        isProviderInstalled: async () => true,
      } as never,
    ),
    (error: unknown) => error instanceof AppError
      && error.code === 'AGY_RESIDENT_ONLY'
      && error.statusCode === 409
      && /resident-only/i.test(error.message),
  );
});

test('a legacy custom model is filtered out of the catalog and cannot become the active model', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-resident-only-home-'));
  try {
    const settingsDir = path.join(home, '.gemini', 'antigravity-cli');
    await mkdir(settingsDir, { recursive: true });
    await writeFile(path.join(settingsDir, 'settings.json'), JSON.stringify({
      modelProvider: 'gemini',
      modelName: 'gemini-api://v4.1flash',
      model: 'V4.1 Flash',
      customModelsConfig: {
        customModels: {
          v41: {
            label: 'V4.1 Flash',
            modelName: 'gemini-api://v4.1flash',
            thinkingLevel: 'high',
          },
        },
      },
    }));

    const models = new AgyProviderModels({
      // The projected HOME makes `agy models` list the custom entry with its
      // label as both id and name; the catalog must drop it.
      listModels: async () => [
        ...BUILTIN_IDS.map((id) => `${id}\t${id}`),
        'V4.1 Flash\tV4.1 Flash',
      ].join('\n'),
      homeDir: () => home,
    });

    const catalog = await models.getSupportedModels();
    assert.deepEqual(
      catalog.OPTIONS.map((option) => option.value),
      BUILTIN_IDS,
      'the custom row must not appear in the picker',
    );
    assert.equal(catalog.DEFAULT, 'gemini-4-hydrogen-high', 'the default is a built-in');

    const active = await models.getCurrentActiveModel();
    assert.equal(
      active.model,
      'gemini-4-hydrogen-high',
      'a recorded legacy custom model reads back as the built-in default, never a selectable custom id',
    );

    // The guard the resident host driver reads: a custom id resolves to the
    // built-in default, while a built-in id is preserved.
    assert.equal(models.resolveBuiltinModelId('v41'), 'gemini-4-hydrogen-high');
    assert.equal(models.resolveBuiltinModelId('gemini-api://v4.1flash'), 'gemini-4-hydrogen-high');
    assert.equal(models.resolveBuiltinModelId('gemini-4-hydrogen-low'), 'gemini-4-hydrogen-low');
    assert.equal(models.isBuiltinModelId('v41'), false);
    assert.equal(models.isBuiltinModelId('gemini-4-hydrogen-high'), true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
