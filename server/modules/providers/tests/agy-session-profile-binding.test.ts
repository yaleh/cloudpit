/**
 * agy session ⇄ service-profile binding — persistence, restore and rebind.
 *
 * The criterion's arms (task `gap-agy-profile-bound-model-selection`):
 *   (a) the migration adds `service_profile_id`, and a session reload returns
 *       the persisted profile alongside the selected model;
 *   (b) two sessions on the same model id keep distinct profile identities, and
 *       restore reads the ROW (settings order is not an input);
 *   (c) same-profile model switching is live, while any profile change is
 *       refused with the explicit-rebind instruction;
 *   (d) the rebind operation is closed-host-only and validates the offer;
 *   (e) session creation records the profile identity and the model writer never
 *       puts an agy profile into the Codex provider column.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-session-profile-binding.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  sessionProfileBindingDb,
  sessionsDb,
} from '@/modules/database/index.js';
import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  toAgyGatewayModelOptions,
  type AgyGatewayProfileDescriptor,
} from '@/modules/providers/agy/agy-profile-model-catalog.js';
import {
  assertAgyModelSwitchAllowed,
  createAgySessionProfileBindingService,
  prepareSessionLaunchSelection,
  readActiveAgyServiceProfileId,
  recordSessionModelSelection,
  resolveAgySessionProfileBinding,
} from '@/modules/providers/agy/agy-session-profile-binding.js';
import { readAgySessionModelSelection } from '@/modules/providers/services/agy-model-repair.service.js';
import type { ProviderModelsDefinition } from '@/shared/types.js';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'agy-session-profile-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const GATEWAY_A: AgyGatewayProfileDescriptor = {
  id: 'gateway-a',
  label: 'Gateway A',
  baseUrl: 'https://gateway-a.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/a.key',
};

const GATEWAY_B: AgyGatewayProfileDescriptor = {
  id: 'gateway-b',
  label: 'Gateway B',
  baseUrl: 'https://gateway-b.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy/b.key',
};

/** Official built-ins plus two gateways that both advertise `v4.1flash`. */
const CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    ...toAgyGatewayModelOptions([
      { profile: GATEWAY_A, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }, { value: 'gpt-5.5', label: 'GPT 5.5' }] },
      { profile: GATEWAY_B, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
    ]),
  ],
  DEFAULT: 'gemini-4-hydrogen-high',
};

test('(a)+(b) the migration persists the pair and a reload resolves the row, not settings order', async () => {
  await withIsolatedDatabase(async () => {
    const columns = (
      getConnection().prepare('PRAGMA table_info(sessions)').all() as { name: string }[]
    ).map((column) => column.name);
    assert.ok(columns.includes('service_profile_id'), 'the migration adds the profile column');

    const selection: { model?: string; modelProviderId?: string; serviceProfileId?: string } = {
      model: 'v4.1flash',
      modelProviderId: 'gateway-a',
    };
    await prepareSessionLaunchSelection('agy', selection, {
      assertSelectableModel: async (_provider, model) => model,
      getProviderModels: async () => CATALOG,
    });
    sessionsDb.createAppSession('sess-a', 'agy', '/tmp/project', 'A', { model: selection.model });
    sessionsDb.createAppSession('sess-b', 'agy', '/tmp/project', 'B', { model: 'v4.1flash' });
    assert.equal(
      sessionProfileBindingDb.write('sess-a', {
        model: selection.model ?? '',
        serviceProfileId: selection.serviceProfileId ?? '',
      }),
      true,
    );
    assert.equal(
      sessionProfileBindingDb.write('sess-b', { model: 'v4.1flash', serviceProfileId: 'gateway-b' }),
      true,
    );

    const rowA = sessionProfileBindingDb.read('sess-a');
    const rowB = sessionProfileBindingDb.read('sess-b');
    assert.ok(rowA && rowB);
    assert.equal(rowA.provider, 'agy');
    assert.equal(rowA.model, 'v4.1flash');
    assert.equal(rowA.service_profile_id, 'gateway-a');
    assert.equal(rowB.service_profile_id, 'gateway-b');
    assert.notEqual(
      rowA.service_profile_id,
      rowB.service_profile_id,
      'identical model ids keep distinct profile identities',
    );

    const modelA = sessionsDb.getSessionById('sess-a')?.model;
    assert.equal(modelA, 'v4.1flash', 'the selected model is still on the row beside the profile');

    const binding = resolveAgySessionProfileBinding({
      provider: rowA.provider,
      model: rowA.model,
      service_profile_id: rowA.service_profile_id,
    });
    assert.deepEqual(binding, { serviceProfileId: 'gateway-a', model: 'v4.1flash', explicit: true });

    // Restore reads the row: reversing the configured profile order (what a
    // Settings edit could do) is not an input to the resolution.
    const settingsOrder = ['gateway-b', 'gateway-a'];
    assert.equal(settingsOrder[0], 'gateway-b');
    assert.equal(
      resolveAgySessionProfileBinding({
        provider: rowA.provider,
        model: rowA.model,
        service_profile_id: rowA.service_profile_id,
      })?.serviceProfileId,
      'gateway-a',
      'restore does not infer the profile from the current settings order',
    );

    assert.equal(
      readActiveAgyServiceProfileId('agy', 'sess-a', { sessionProfileBinding: sessionProfileBindingDb }),
      'gateway-a',
    );
    assert.equal(
      readActiveAgyServiceProfileId('claude', 'sess-a', { sessionProfileBinding: sessionProfileBindingDb }),
      null,
      'a non-agy session has no agy profile',
    );
  });
});

test('(c) same-profile model changes are live; profile changes need the explicit rebind', () => {
  assert.doesNotThrow(() => assertAgyModelSwitchAllowed('gateway-a', 'gateway-a'));
  assert.doesNotThrow(() => assertAgyModelSwitchAllowed(null, 'gateway-a'));
  assert.throws(
    () => assertAgyModelSwitchAllowed('gateway-a', 'gateway-b'),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_REBIND_REQUIRED',
    'switching profiles is refused with the rebind instruction',
  );
  const legacy = resolveAgySessionProfileBinding({ provider: 'agy', model: null, service_profile_id: null });
  assert.deepEqual(legacy, {
    serviceProfileId: AGY_GOOGLE_OFFICIAL_PROFILE_ID,
    model: null,
    explicit: false,
  });
  assert.equal(
    resolveAgySessionProfileBinding({ provider: 'codex', model: 'gpt', service_profile_id: null }),
    null,
  );
});

test('(d) rebind is closed-host-only and validates the offer', () => {
  const rows = new Map<string, { provider: string; model: string | null; service_profile_id: string | null }>([
    ['sess-a', { provider: 'agy', model: 'v4.1flash', service_profile_id: 'gateway-a' }],
    ['sess-codex', { provider: 'codex', model: 'gpt-5.5', service_profile_id: null }],
  ]);
  let hostLive = true;
  const service = createAgySessionProfileBindingService({
    readRow: (sessionId) => rows.get(sessionId) ?? null,
    writeBinding: (sessionId, binding) => {
      const row = rows.get(sessionId);
      if (!row) return false;
      rows.set(sessionId, { ...row, model: binding.model, service_profile_id: binding.serviceProfileId });
      return true;
    },
    isResidentHostLive: () => hostLive,
  });

  assert.throws(
    () => service.rebind({ sessionId: 'sess-a', serviceProfileId: 'gateway-b', model: 'v4.1flash', catalog: CATALOG }),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST',
    'a live resident host must be closed first',
  );
  assert.equal(rows.get('sess-a')?.service_profile_id, 'gateway-a', 'a refused rebind writes nothing');

  hostLive = false;
  assert.throws(
    () => service.rebind({ sessionId: 'sess-a', serviceProfileId: 'gateway-b', model: 'made-up', catalog: CATALOG }),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_MODEL_UNKNOWN',
    'an unknown offer is refused even with the host closed',
  );
  assert.throws(
    () => service.rebind({ sessionId: 'sess-codex', serviceProfileId: 'gateway-a', model: 'gpt-5.5', catalog: CATALOG }),
    (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_UNSUPPORTED',
  );

  const result = service.rebind({
    sessionId: 'sess-a',
    serviceProfileId: 'gateway-b',
    model: 'v4.1flash',
    catalog: CATALOG,
  });
  assert.equal(result.serviceProfileId, 'gateway-b');
  assert.equal(result.profileLabel, 'Gateway B');
  assert.equal(result.changed, true);
  assert.deepEqual(rows.get('sess-a'), {
    provider: 'agy',
    model: 'v4.1flash',
    service_profile_id: 'gateway-b',
  });
});

test('(e) model writes stay within the bound profile and never use the Codex column', async () => {  let stored = { model: 'v4.1flash', service_profile_id: 'gateway-a' };
  const setSessionModelCalls: Array<{ model: string; modelProviderId: string | null | undefined }> = [];
  const deps = {
    assertSelectableModel: async (_provider: string, model: string) => model,
    getProviderModels: async () => CATALOG,
    setSessionModel: (
      _provider: string,
      _sessionId: string,
      model: string,
      modelProviderId?: string | null,
    ) => {
      setSessionModelCalls.push({ model, modelProviderId });
      stored = { ...stored, model };
      return {
        provider: 'agy' as const,
        sessionId: 'sess-a',
        model,
        effort: null,
        permissionMode: null,
        modelProviderId: null,
        modelProviderProblem: null,
        source: 'session' as const,
      };
    },
    sessionProfileBinding: {
      read: () => stored,
      write: (_sessionId: string, binding: { model: string; serviceProfileId: string }) => {
        stored = { model: binding.model, service_profile_id: binding.serviceProfileId };
        return true;
      },
    },
  };

  const switched = await recordSessionModelSelection(
    'agy',
    'sess-a',
    { model: 'gpt-5.5', serviceProfileId: 'gateway-a' },
    deps,
  );
  assert.equal(switched.serviceProfileId, 'gateway-a');
  assert.deepEqual(stored, { model: 'gpt-5.5', service_profile_id: 'gateway-a' });
  assert.equal(
    setSessionModelCalls.at(-1)?.modelProviderId,
    undefined,
    'the agy profile is not handed to the Codex provider-binding writer',
  );

  await assert.rejects(
    recordSessionModelSelection('agy', 'sess-a', { model: 'v4.1flash', serviceProfileId: 'gateway-b' }, deps),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_REBIND_REQUIRED',
    'the same model id under another profile is still a profile change, not a model switch',
  );
  await assert.rejects(
    recordSessionModelSelection('agy', 'sess-a', { model: 'freeform-model', serviceProfileId: 'gateway-a' }, deps),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_MODEL_UNKNOWN',
  );

  const officialSelection = { model: 'gemini-4-hydrogen-high' } as { model: string; modelProviderId?: string };
  await prepareSessionLaunchSelection('agy', officialSelection, deps);
  assert.equal(
    (officialSelection as { serviceProfileId?: string }).serviceProfileId,
    AGY_GOOGLE_OFFICIAL_PROFILE_ID,
    'a bare official model records the implicit official profile identity',
  );

  const gatewaySelection: { model: string; modelProviderId?: string; serviceProfileId?: string } = {
    model: 'v4.1flash',
    modelProviderId: 'gateway-a',
  };
  await prepareSessionLaunchSelection('agy', gatewaySelection, deps);
  assert.equal(gatewaySelection.serviceProfileId, 'gateway-a');
  assert.equal(
    'modelProviderId' in gatewaySelection,
    false,
    'the picker binding is translated to the profile field, not left as Codex storage',
  );

  const claudeSelection = { model: 'claude-sonnet' };
  await prepareSessionLaunchSelection(
    'claude',
    claudeSelection,
    { ...deps, assertSelectableModel: async () => 'claude-normalized' },
  );
  assert.equal(claudeSelection.model, 'claude-normalized', 'non-agy validation is unchanged');
});

test('(f) the read-side report validates the recorded pair, suggests a same-profile model, and never writes', async () => {
  const rows = new Map<string, { provider: string; model: string | null; service_profile_id: string | null }>([
    ['sess-valid', { provider: 'agy', model: 'v4.1flash', service_profile_id: 'gateway-a' }],
    ['sess-invalid', { provider: 'agy', model: 'gemini-4-hydrogen-high', service_profile_id: 'gateway-a' }],
  ]);
  let writes = 0;
  const sessionProfileBinding = {
    read: (sessionId: string) => rows.get(sessionId) ?? null,
    write: (sessionId: string, binding: { model: string; serviceProfileId: string }) => {
      writes += 1;
      rows.set(sessionId, { provider: 'agy', model: binding.model, service_profile_id: binding.serviceProfileId });
      return true;
    },
  };
  const getProviderModels = async (): Promise<ProviderModelsDefinition> => CATALOG;

  const valid = await readAgySessionModelSelection('agy', 'sess-valid', {
    getProviderModels,
    sessionProfileBinding,
  });
  assert.equal(valid.modelSelectionProblem, null, 'a valid pair carries no problem');
  assert.equal(valid.suggestedModel, null);
  assert.equal(valid.serviceProfileId, 'gateway-a');

  const invalid = await readAgySessionModelSelection('agy', 'sess-invalid', {
    getProviderModels,
    sessionProfileBinding,
    readLiveModelHint: () => ({ currentModelId: 'v4.1flash', availableModels: [{ id: 'v4.1flash' }] }),
  });
  assert.equal(invalid.modelSelectionProblem?.status, 'invalid');
  assert.equal(invalid.modelSelectionProblem?.code, 'AGY_MODEL_NOT_ADVERTISED');
  assert.equal(invalid.modelSelectionProblem?.serviceProfileId, 'gateway-a');
  assert.deepEqual(invalid.modelSelectionProblem?.supportedModels, ['v4.1flash', 'gpt-5.5']);
  assert.equal(invalid.suggestedModel, 'v4.1flash', 'the live current model is preferred');

  const noLiveHost = await readAgySessionModelSelection('agy', 'sess-invalid', {
    getProviderModels,
    sessionProfileBinding,
  });
  assert.equal(noLiveHost.suggestedModel, 'v4.1flash', 'with no live host the first offer of the profile is suggested');

  const unverified = await readAgySessionModelSelection('agy', 'sess-invalid', {
    getProviderModels: async () => {
      throw new Error('catalog discovery failed');
    },
    sessionProfileBinding,
  });
  assert.equal(unverified.modelSelectionProblem?.status, 'unverified');
  assert.equal(unverified.modelSelectionProblem?.code, 'AGY_MODEL_CATALOG_UNAVAILABLE');
  assert.equal(unverified.suggestedModel, null, 'an unreadable catalog cannot suggest a model');
  assert.equal(writes, 0, 'the read side never writes the row');

  const nonAgy = await readAgySessionModelSelection('claude', 'sess-valid', {
    getProviderModels,
    sessionProfileBinding,
  });
  assert.equal(nonAgy.modelSelectionProblem, null);
  assert.equal(nonAgy.suggestedModel, null);
  assert.equal(nonAgy.serviceProfileId, undefined);
});
