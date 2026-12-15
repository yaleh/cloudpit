/**
 * agy — the static model fallback is ROUTE-SCOPED, not universal.
 *
 * THE DEFECT. `AGY_PREDEFINED_MODELS` was measured through the configured
 * GATEWAY service profile; the official OAuth route advertises four
 * tier-suffixed ids and answers `gemini-4-hydrogen`/`gemini-4-neon` with
 * `-32602 Unknown model ID`. Because `discover()` answered the same table when
 * `agy models` failed, an official-route install with a broken/absent CLI was
 * handed a picker (and a resident turn selection) of ids its own live session
 * refuses.
 *
 * THE FIX. The table stays the gateway route's measured fallback and nothing
 * else: the official route serves an EMPTY catalog and reports
 * `catalog-unavailable` rather than inventing an id. Gateway rows can still be
 * offered, but only from a profile's LIVE discovery (never a second guess).
 *
 * This criterion reads the adapter directly (no process):
 *   1. `agyStaticCatalogForRoute` — official empty, gateway the measured table;
 *   2. official + failed discovery → empty OPTIONS / empty DEFAULT /
 *      `catalog-unavailable`, and the gateway-only ids are absent;
 *   3. gateway + live discovery → both builtins remain selectable;
 *   4. gateway profile offers merge with their binding, and the official table
 *      is still absent when the base discovery failed;
 *   5. negative control — feeding the gateway table to the official predicate
 *      reds it (the assertion is not vacuous).
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-model-catalog.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { AgyGatewayCatalogSource } from '@/modules/providers/list/agy/host/catalog/agy-profile-catalog.js';
import type { ProviderModelOption, ProviderModelsDefinition } from '@/shared/types.js';

process.env.JWT_SECRET ??= 'agy-model-catalog-test-secret';
delete process.env.VITE_IS_PLATFORM;

const {
  AGY_PREDEFINED_MODELS,
  agyStaticCatalogForRoute,
} = await import('@/modules/providers/list/agy/host/catalog/agy-builtin-models.js');
const { AgyProviderModels } = await import(
  '@/modules/providers/list/agy/agy-models.provider.js'
);

/** The two ids measured on the gateway route (the static table). */
const GATEWAY_ONLY_IDS = ['gemini-4-hydrogen', 'gemini-4-neon'];

/**
 * The measured gateway capture (`docs/evidence/agy-models-catalog/`), reduced
 * to the Gemini rows plus one aggregator row so the parser is exercised.
 */
const GATEWAY_CAPTURE = [
  'Fetching available models...',
  'qwen3.8-omni-flash\tqwen3.8-omni-flash',
  'gemini-4-hydrogen\tGemini 4 Hydrogen (Medium)',
  'gemini-4-neon\tGemini 4 Neon (High)',
  '',
].join('\n');

/** A gateway catalog source stand-in: one profile advertising the measured rows. */
function gatewaySource(options: {
  options: ProviderModelOption[];
}): AgyGatewayCatalogSource {
  return {
    listGatewayModelOptions: async () => options.options,
    invalidateProfileCatalog(): void {},
    refreshProfileCatalog: async (): Promise<void> => {},
  };
}

async function createHome(): Promise<{ home: string; dispose: () => Promise<void> }> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-model-catalog-'));
  return {
    home,
    dispose: async () => {
      await rm(home, { recursive: true, force: true });
    },
  };
}

/** The AC2 predicate: no gateway-only id may be an official (binding-less) option. */
function assertNoGatewayOnlyOfficialRows(catalog: ProviderModelsDefinition): void {
  for (const id of GATEWAY_ONLY_IDS) {
    const officialRow = catalog.OPTIONS.some(
      (option) => option.value === id && option.binding === undefined,
    );
    assert.equal(officialRow, false, `${id} must not be served as an official-route option`);
  }
}

test('the static catalog is route-scoped: official empty, gateway the measured table', () => {
  assert.deepEqual(agyStaticCatalogForRoute('official'), { OPTIONS: [], DEFAULT: '' });
  assert.deepEqual(agyStaticCatalogForRoute('gateway'), AGY_PREDEFINED_MODELS);
  assert.deepEqual(
    agyStaticCatalogForRoute('gateway').OPTIONS.map((option) => option.value),
    GATEWAY_ONLY_IDS,
    'the gateway route keeps the two measured builtins',
  );
});

test('official route + failed discovery fails closed with no fabricated id', async () => {
  const { home, dispose } = await createHome();
  try {
    const models = new AgyProviderModels({
      listModels: async () => null,
      homeDir: () => home,
    });

    const catalog = await models.getSupportedModels();
    assert.deepEqual(catalog.OPTIONS, [], 'no official static capture exists, so no option is offered');
    assert.equal(catalog.DEFAULT, '', 'the picker must not name a default either');
    assert.equal(models.lastCatalogSource(), 'fallback');
    assert.equal(models.catalogStatus(), 'catalog-unavailable', 'the fail-closed state is visible');
    assertNoGatewayOnlyOfficialRows(catalog);

    // The turn-time resolver agrees: there is no verified static id on this route.
    assert.equal(models.resolveBuiltinModelId('gemini-4-hydrogen', 'official'), null);
    assert.equal(models.resolveBuiltinModelId('v41', 'official'), null);
    assert.equal(models.isBuiltinModelId('gemini-4-hydrogen', 'official'), false);
  } finally {
    await dispose();
  }
});

test('gateway route + live discovery keeps both builtins selectable', async () => {
  const { home, dispose } = await createHome();
  try {
    const models = new AgyProviderModels({
      listModels: async () => GATEWAY_CAPTURE,
      homeDir: () => home,
    });

    const catalog = await models.getSupportedModels();
    const values = catalog.OPTIONS.map((option) => option.value);
    for (const id of GATEWAY_ONLY_IDS) {
      assert.ok(values.includes(id), `${id} remains an option on the gateway route`);
    }
    assert.ok(values.includes('qwen3.8-omni-flash'), 'the live catalog is the authority, not the constant');
    assert.equal(models.catalogStatus(), 'available');
    assert.equal(models.resolveBuiltinModelId('gemini-4-hydrogen', 'gateway'), 'gemini-4-hydrogen');
    assert.equal(
      models.resolveBuiltinModelId('v41', 'gateway'),
      'qwen3.8-omni-flash',
      'a live catalog wins over the static table (its own first row is the default)',
    );
  } finally {
    await dispose();
  }
});

test('gateway profile offers merge with their binding and never revive the official table', async () => {
  const { home, dispose } = await createHome();
  try {
    const models = new AgyProviderModels({
      // The base (official) discovery failed; only the profile's live catalog
      // can contribute rows.
      listModels: async () => null,
      homeDir: () => home,
      gatewayCatalog: gatewaySource({
        options: [
          {
            value: 'gemini-4-hydrogen',
            label: 'Gemini 4 Hydrogen (Medium) · tokyo-alpha',
            binding: { id: 'tokyo-alpha', label: 'Tokyo Alpha', isDefault: false },
          },
        ],
      }),
    });

    const catalog = await models.getSupportedModels();
    assert.equal(catalog.OPTIONS.length, 1, 'only the profile-bound row is offered');
    assert.equal(catalog.OPTIONS[0].value, 'gemini-4-hydrogen');
    assert.equal(catalog.OPTIONS[0].binding?.id, 'tokyo-alpha');
    assert.equal(catalog.DEFAULT, 'gemini-4-hydrogen', 'the first gateway row is the fallback default');
    assert.equal(models.catalogStatus(), 'available');
    assertNoGatewayOnlyOfficialRows(catalog);
  } finally {
    await dispose();
  }
});

test('negative control: the gateway table would red the official predicate', () => {
  // If the official route still served the gateway table, AC2's assertion has to
  // fail. This proves the predicate is not vacuous.
  assert.throws(
    () => assertNoGatewayOnlyOfficialRows(AGY_PREDEFINED_MODELS),
    /must not be served as an official-route option/,
  );
});
