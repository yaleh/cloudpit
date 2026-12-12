import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  buildAssistantCatalogs,
  modelOfferLabel,
  modelRouteLabel,
  normalizeAssistantCatalog,
  normalizeModelOffers,
  normalizeModelRoutes,
  type LaunchTarget,
} from '@/shared/modelCatalog';
import type { ProviderModelOption, ProviderModelsDefinition } from '@/shared/types';

const definition = (
  options: ProviderModelOption[],
  extra: Partial<ProviderModelsDefinition> = {},
): ProviderModelsDefinition => ({ OPTIONS: options, DEFAULT: options[0]?.value ?? '', ...extra });

const CODEX = definition([
  { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
  {
    value: 'gpt-5.6-terra',
    label: 'GPT-5.6-Terra · fjdac',
    modelProviderId: 'fjdac',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
  },
  { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra · bob', modelProviderId: 'bob' },
  { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  {
    value: 'house-model',
    label: 'House Model · fjdac',
    modelProviderId: 'fjdac',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
    isCustom: true,
    config: { env: [], codexProviderId: 'fjdac' },
  },
  {
    value: 'duplicate',
    label: 'Duplicate · fjdac',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
  },
  {
    value: 'duplicate',
    label: 'Duplicate · fjdac again',
    binding: { id: 'fjdac', label: 'FJDAC Local' },
  },
], {
  ASSISTANT: { id: 'codex', productLabel: 'Codex', vendorLabel: 'OpenAI' },
});

test('(a) offers are keyed by (model, binding) and kept in catalog order', () => {
  const offers = normalizeModelOffers(CODEX.OPTIONS, 'codex');

  assert.deepEqual(
    offers.map((offer) => offer.target),
    [
      { provider: 'codex', model: 'gpt-5.6-terra', bindingId: null },
      { provider: 'codex', model: 'gpt-5.6-terra', bindingId: 'fjdac' },
      { provider: 'codex', model: 'gpt-5.6-terra', bindingId: 'bob' },
      { provider: 'codex', model: 'gpt-6.1-sol', bindingId: null },
      { provider: 'codex', model: 'house-model', bindingId: 'fjdac' },
      { provider: 'codex', model: 'duplicate', bindingId: 'fjdac' },
    ],
    'one offer per identity, duplicates collapsed, catalog order preserved',
  );

  assert.equal(
    offers.filter((offer) => offer.target.model === 'duplicate').length,
    1,
    'two rows with the same (model, binding) collapse to one identity',
  );

  const terra = offers.filter((offer) => offer.target.model === 'gpt-5.6-terra');
  assert.deepEqual(
    terra.map((offer) => offer.modelLabel),
    ['GPT-5.6-Terra', 'GPT-5.6-Terra', 'GPT-5.6-Terra'],
    'the server ` · provider` display suffix is read off the model name',
  );
});

test('(b) the published binding label wins; the legacy provider id adapts to label=id', () => {
  const offers = normalizeModelOffers(CODEX.OPTIONS, 'codex');
  const byBinding = new Map(offers.map((offer) => [offer.binding?.id ?? 'default', offer]));

  assert.equal(byBinding.get('fjdac')?.binding?.label, 'FJDAC Local');
  assert.deepEqual(
    byBinding.get('bob')?.binding,
    { id: 'bob', label: 'bob' },
    'a catalog that predates `binding` is adapted once, without a second parser',
  );
  assert.equal(byBinding.get('default')?.binding, null, 'a bare row inherits the default route');
});

test('(c) routes are default-first, then bindings in first-appearance order', () => {
  const routes = normalizeModelRoutes(CODEX.OPTIONS, 'codex');

  assert.deepEqual(
    routes.map((route) => route.binding?.id ?? 'default'),
    ['default', 'fjdac', 'bob'],
  );
  assert.deepEqual(
    routes.map((route) => route.offers.length),
    [2, 3, 1],
    'each offer belongs to exactly one route',
  );
  assert.equal(routes[0].key, 'codex:route:default');
  assert.equal(routes[1].key, 'codex:route:fjdac');
});

test('(d) an assistant section is the stable top-level axis; routes are a view inside it', () => {
  const section = normalizeAssistantCatalog('codex', CODEX);

  assert.equal(section.key, 'codex');
  assert.equal(section.provider, 'codex');
  assert.equal(section.productLabel, 'Codex');
  assert.equal(section.vendorLabel, 'OpenAI');
  assert.equal(section.offers.length, 6);
  assert.equal(section.hasMultipleRoutes, true);
  assert.deepEqual(
    section.routes.map((route) => modelRouteLabel(route, 'Default route')),
    ['Default route', 'FJDAC Local', 'bob'],
  );
});

test('(e) a catalog without bindings keeps one route and the same assistant section', () => {
  const bareOnly = definition([{ value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' }]);
  const section = normalizeAssistantCatalog('codex', bareOnly);

  assert.equal(section.key, 'codex');
  assert.equal(section.productLabel, 'Codex');
  assert.equal(section.hasMultipleRoutes, false);
  assert.deepEqual(
    section.routes.map((route) => route.binding),
    [null],
    'no binding rows must not create a route of its own',
  );
});

test('(e2) a bound-only catalog has one visible route, so it grows no heading', () => {
  const boundOnly = definition([
    {
      value: 'house-model',
      label: 'House Model · fjdac',
      modelProviderId: 'fjdac',
      binding: { id: 'fjdac', label: 'FJDAC Local' },
    },
  ]);
  const section = normalizeAssistantCatalog('codex', boundOnly);

  assert.deepEqual(
    section.routes.map((route) => route.binding?.id ?? 'default'),
    ['default', 'fjdac'],
    'the default route stays addressable even when empty',
  );
  assert.equal(section.hasMultipleRoutes, false, 'only non-empty routes count as a second level');
});

test('(f) a missing catalog is the SAME assistant section with zero offers, never a new taxonomy', () => {
  const missing = normalizeAssistantCatalog('codex', undefined);
  const empty = normalizeAssistantCatalog('codex', definition([]));

  assert.deepEqual(missing, empty);
  assert.equal(missing.key, 'codex');
  assert.equal(missing.productLabel, 'Codex');
  assert.equal(missing.offers.length, 0);
  assert.equal(missing.hasMultipleRoutes, false);
  assert.deepEqual(missing.routes.map((route) => route.binding), [null]);
});

test('(g) the server-published assistant label wins; the descriptor is the legacy fallback', () => {
  const published = normalizeAssistantCatalog('codex', CODEX);
  assert.equal(published.productLabel, 'Codex');
  assert.equal(published.vendorLabel, 'OpenAI');

  const fallback = normalizeAssistantCatalog('claude', definition([]));
  assert.equal(fallback.productLabel, 'Claude');
  assert.equal(fallback.vendorLabel, 'Anthropic');
});

test('(h) the picker builds every known assistant section in one stable order', () => {
  const sections = buildAssistantCatalogs({
    codex: CODEX,
    claude: definition([{ value: 'sonnet', label: 'Sonnet' }]),
  });

  assert.deepEqual(
    sections.map((section) => section.key),
    ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh'],
    'the top-level sections are assistants, not models or vendors',
  );
  assert.deepEqual(
    sections.map((section) => section.productLabel),
    ['Claude', 'Codex', 'Cursor', 'OpenCode', 'CodeBuddy', 'Antigravity', 'DeepSeek'],
  );
  assert.equal(
    sections.filter((section) => section.key === 'codex').length,
    1,
    'one Codex section, regardless of how many routes or models it holds',
  );
});

test('(i) a row label suppresses a visible route heading and spells it when flattened', () => {
  const offers = normalizeModelOffers(CODEX.OPTIONS, 'codex');
  const fjdac = offers.find((offer) => offer.binding?.id === 'fjdac');
  assert.ok(fjdac);

  assert.equal(modelOfferLabel(fjdac, false), 'GPT-5.6-Terra');
  assert.equal(modelOfferLabel(fjdac, true), 'GPT-5.6-Terra (FJDAC Local)');

  const bare = offers.find((offer) => offer.binding === null);
  assert.ok(bare);
  assert.equal(modelOfferLabel(bare, true), 'GPT-5.6-Terra');
});

test('(j) a LaunchTarget is the complete identity and round-trips unchanged', () => {
  const offer = normalizeModelOffers(CODEX.OPTIONS, 'codex')[1];
  const target: LaunchTarget = offer.target;
  assert.deepEqual({ ...target }, { provider: 'codex', model: 'gpt-5.6-terra', bindingId: 'fjdac' });
  assert.equal(
    normalizeModelOffers(CODEX.OPTIONS, 'codex')[1].target.bindingId,
    target.bindingId,
    'a second normalization reads the same identity',
  );
});
