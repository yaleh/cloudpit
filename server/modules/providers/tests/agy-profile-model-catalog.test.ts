/**
 * agy catalog offer identity — Google Official vs each configured gateway.
 *
 * The criterion's arms (task `gap-agy-profile-bound-model-selection`):
 *   (a) the official catalog and each gateway profile's discovered catalog are
 *       distinct offers in the one picker catalog;
 *   (b) two profiles advertising the SAME model id stay two offers, because the
 *       identity is `(serviceProfileId, model)` and not the bare id;
 *   (c) a freeform/unknown model is refused for a named profile — including a
 *       model that ANOTHER profile advertises;
 *   (d) discovery comes from the profile's own ACP catalog and is cached; a
 *       profile without a secret contributes no rows (no guessed catalog);
 *   (e) the profiles document reader accepts only enabled ACP-gateway profiles
 *       and never treats the legacy Gemini-compatible route as one.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-profile-model-catalog.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGY_GOOGLE_OFFICIAL_PROFILE_ID,
  assertAgyProfileModelOffer,
  createAgyGatewayCatalogSource,
  readAgyCatalogOffers,
  readAgyGatewayProfiles,
  toAgyGatewayModelOptions,
  type AgyGatewayProfileDescriptor,
} from '@/modules/providers/agy/agy-profile-model-catalog.js';
import type { ProviderModelOption, ProviderModelsDefinition } from '@/shared/types.js';

/** The measured built-in ids (one display label omitted from the picker tests). */
const OFFICIAL_OPTIONS: ProviderModelOption[] = [
  { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
];

const GATEWAY_A: AgyGatewayProfileDescriptor = {
  id: 'gateway-a',
  label: 'Gateway A',
  baseUrl: 'https://gateway-a.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy-secrets/a.key',
};

const GATEWAY_B: AgyGatewayProfileDescriptor = {
  id: 'gateway-b',
  label: 'Gateway B',
  baseUrl: 'https://gateway-b.example/v1',
  wireProtocol: 'openai',
  secretFile: '/tmp/agy-secrets/b.key',
};

/** The official catalog plus two gateway catalogs; `v4.1flash` is deliberately in both. */
function catalogWithGateways(): ProviderModelsDefinition {
  const gatewayOptions = toAgyGatewayModelOptions([
    {
      profile: GATEWAY_A,
      models: [
        { value: 'v4.1flash', label: 'V4.1 Flash' },
        { value: 'gpt-5.5', label: 'GPT 5.5' },
      ],
    },
    { profile: GATEWAY_B, models: [{ value: 'v4.1flash', label: 'V4.1 Flash' }] },
  ]);
  return { OPTIONS: [...OFFICIAL_OPTIONS, ...gatewayOptions], DEFAULT: 'gemini-4-hydrogen-high' };
}

test('(a) official and per-gateway catalogs are distinct offers in one catalog', () => {
  const catalog = catalogWithGateways();
  const reading = readAgyCatalogOffers(catalog);

  assert.deepEqual(
    reading.official.map((option) => option.value),
    ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-low'],
    'official rows stay binding-less and remain their own route',
  );
  assert.equal(reading.gateway.length, 3, 'two gateway-A offers plus one gateway-B offer');
  assert.deepEqual(
    [...new Set(reading.gateway.map((offer) => offer.profileId))].sort(),
    ['gateway-a', 'gateway-b'],
  );

  const official = assertAgyProfileModelOffer(
    catalog,
    AGY_GOOGLE_OFFICIAL_PROFILE_ID,
    'gemini-4-hydrogen-high',
  );
  assert.equal('value' in official, true, 'the official offer is the catalog row itself');

  const gatewayOffer = assertAgyProfileModelOffer(catalog, 'gateway-a', 'gpt-5.5');
  assert.equal('profileId' in gatewayOffer && gatewayOffer.profileId, 'gateway-a');
  assert.equal('profileId' in gatewayOffer && gatewayOffer.profileLabel, 'Gateway A');
});

test('(b) duplicate model ids never collapse across profiles', () => {
  const catalog = catalogWithGateways();
  const duplicates = catalog.OPTIONS.filter((option) => option.value === 'v4.1flash');
  assert.equal(duplicates.length, 2, 'the same id under two profiles is two picker rows');
  assert.deepEqual(
    duplicates.map((option) => option.binding?.id),
    ['gateway-a', 'gateway-b'],
    'the binding id — not the model id — tells the offers apart',
  );
  assert.equal(new Set(duplicates.map((option) => option.binding?.id)).size, 2);

  const reading = readAgyCatalogOffers(catalog);
  const offers = reading.gateway.filter((offer) => offer.model === 'v4.1flash');
  assert.equal(offers.length, 2);
  assert.deepEqual(offers.map((offer) => offer.profileId), ['gateway-a', 'gateway-b']);
});

test('(c) a freeform or foreign model is refused for the named profile', () => {
  const catalog = catalogWithGateways();

  assert.throws(
    () => assertAgyProfileModelOffer(catalog, 'gateway-a', 'invented-model-9'),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_MODEL_UNKNOWN',
    'a freeform gateway model has no row and is refused',
  );
  assert.throws(
    () => assertAgyProfileModelOffer(catalog, 'gateway-b', 'gpt-5.5'),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_MODEL_UNKNOWN',
    'a model another profile advertises is not selectable under this profile',
  );
  assert.throws(
    () => assertAgyProfileModelOffer(catalog, AGY_GOOGLE_OFFICIAL_PROFILE_ID, 'v4.1flash'),
    (error: unknown) => (error as { code?: string }).code === 'AGY_PROFILE_MODEL_UNKNOWN',
    'a gateway-only id is not an official offer',
  );
  assert.throws(
    () => assertAgyProfileModelOffer(catalog, 'gateway-missing', 'v4.1flash'),
    (error: unknown) => (error as { code?: string }).code === 'AGY_SERVICE_PROFILE_UNKNOWN',
    'an unconfigured profile is named as such',
  );
});

test('(d) gateway catalogs come from discovery, are cached, and skip secret-less profiles', async () => {
  const discoveries: string[] = [];
  let now = 0;
  const source = createAgyGatewayCatalogSource({
    readProfiles: () => [GATEWAY_A, GATEWAY_B],
    loadSecret: (profile) => (profile.id === 'gateway-a' ? 'write-only-secret' : null),
    now: () => now,
    cacheTtlMs: 5_000,
    discover: async (profile) => {
      discoveries.push(profile.id);
      return [{ value: 'v4.1flash', label: 'V4.1 Flash' }];
    },
  });

  const first = await source.listGatewayModelOptions();
  assert.deepEqual(discoveries, ['gateway-a'], 'only the profile with a secret is discovered');
  assert.equal(first.length, 1, 'the secret-less profile contributes no row');
  assert.equal(first[0].binding?.id, 'gateway-a');
  assert.equal(
    JSON.stringify(first).includes('write-only-secret'),
    false,
    'the secret never reaches a picker row',
  );

  now = 1_000;
  const second = await source.listGatewayModelOptions();
  assert.deepEqual(discoveries, ['gateway-a'], 'a read inside the TTL is cached');
  assert.deepEqual(second, first);

  now = 10_000;
  await source.listGatewayModelOptions();
  assert.deepEqual(discoveries, ['gateway-a', 'gateway-a'], 'the TTL expires and discovery reruns');
});

test('(e) only enabled ACP-gateway profiles are read from the document', () => {
  const document = JSON.stringify({
    serviceProfiles: [
      {
        id: 'gateway-ok',
        label: 'Gateway OK',
        kind: 'gateway',
        enabled: true,
        baseUrl: 'https://ok.example/v1',
        wireProtocol: 'openai',
        secretFile: '',
      },
      {
        id: 'legacy-gemini',
        label: 'Legacy',
        kind: 'gemini-compatible',
        enabled: true,
        baseUrl: 'https://gemini.example',
        wireProtocol: 'gemini',
      },
      {
        id: 'disabled-gateway',
        label: 'Disabled',
        kind: 'gateway',
        enabled: false,
        baseUrl: 'https://off.example/v1',
        wireProtocol: 'openai',
      },
      {
        id: 'wrong-protocol',
        label: 'Wrong',
        kind: 'gateway',
        enabled: true,
        baseUrl: 'https://wrong.example/v1',
        wireProtocol: 'genai',
      },
    ],
  });
  const profiles = readAgyGatewayProfiles({
    homeDir: () => '/tmp/agy-profile-home',
    env: {},
    readTextFile: (filePath) => {
      assert.equal(filePath, '/tmp/agy-profile-home/.config/cloudpit/agy.settings.json');
      return document;
    },
  });

  assert.deepEqual(profiles.map((profile) => profile.id), ['gateway-ok']);
  assert.equal(
    profiles[0].secretFile,
    '/tmp/agy-profile-home/.config/cloudpit/agy.secrets/gateway-ok.key',
    'the default secret path sits beside the document',
  );

  const envNamed = readAgyGatewayProfiles({
    homeDir: () => '/tmp/agy-profile-home',
    env: { AGY_SERVICE_PROFILES_SETTINGS_PATH: '/tmp/elsewhere/profiles.json' },
    readTextFile: (filePath) => {
      assert.equal(filePath, '/tmp/elsewhere/profiles.json');
      return '{}';
    },
  });
  assert.deepEqual(envNamed, []);
});
