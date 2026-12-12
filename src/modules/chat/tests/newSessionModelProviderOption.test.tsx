import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { fireEvent, render, within } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { beforeEach, test, vi } from 'vitest';

import ProviderSelectionEmptyState from '@/modules/chat/transcript/ProviderSelectionEmptyState';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type {
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition,
} from '@/shared/types';

/**
 * The new-session Model Selector's taxonomy is ASSISTANT → ROUTE → MODEL.
 *
 * The screen asks "Choose Your AI Assistant", so the assistant (the runtime) is
 * the top-level section. A route (the default one, or a project-registered
 * upstream provider) is a view inside it; a model is always a row. A catalog row
 * whose own data names a provider must not turn the leaf into a section.
 *
 * These cases keep every row-level identity reading from AC-470 (bare row vs
 * variant, custom entry stays one row, the clicked triple round-trips, only the
 * selected variant is ticked) and replace the old "one branch per model" arm
 * with the property the design actually requires: one Codex section regardless
 * of how many routes or models it holds, and no `codex:model:*` group.
 */

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {};
}

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const definition = (
  options: ProviderModelsDefinition['OPTIONS'],
  extra: Partial<ProviderModelsDefinition> = {},
): ProviderModelsDefinition => ({ OPTIONS: options, DEFAULT: options[0]?.value ?? '', ...extra });

/**
 * The Codex catalog as the server answers it: bare built-ins, a variant whose
 * normalized `binding` names the registry's display label, and a legacy
 * `modelProviderId` row that must adapt to label=id.
 */
const CODEX_CATALOG = definition([
  { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', description: 'balanced workhorse' },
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
], {
  ASSISTANT: { id: 'codex', productLabel: 'Codex', vendorLabel: 'OpenAI' },
});

const CLAUDE_CATALOG = definition([
  { value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
  { value: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
], {
  ASSISTANT: { id: 'claude', productLabel: 'Claude', vendorLabel: 'Anthropic' },
});

const EMPTY_CATALOG = definition([]);

const CATALOG: Partial<Record<LLMProvider, ProviderModelsDefinition>> = {
  claude: CLAUDE_CATALOG,
  cursor: EMPTY_CATALOG,
  codex: CODEX_CATALOG,
  opencode: EMPTY_CATALOG,
  agy: EMPTY_CATALOG,
};

const PROVIDER_MODELS: Record<LLMProvider, string> = {
  claude: 'claude-sonnet-4-5',
  cursor: '',
  codex: 'gpt-5.6-terra',
  opencode: '',
  agy: '',
  codebuddy: '',
  dsh: '',
};

type EmptyStateProps = React.ComponentProps<typeof ProviderSelectionEmptyState>;

function renderEmptyState(overrides: Partial<EmptyStateProps> = {}) {
  const setProvider = vi.fn();
  const setProviderModel = vi.fn();
  const view = render(
    <ProviderSelectionEmptyState
      selectedSession={null}
      currentSessionId={null}
      provider="codex"
      setProvider={setProvider}
      textareaRef={{ current: null }}
      providerModels={PROVIDER_MODELS}
      setProviderModel={setProviderModel}
      providerModelCatalog={CATALOG}
      providerModelActions={{} as ProviderModelActions}
      providerModelsLoading={false}
      tasksEnabled={false}
      isTaskMasterInstalled={null}
      setInput={() => undefined}
      canRunResident={false}
      residentEnabled={false}
      onToggleResident={() => undefined}
      {...overrides}
    />,
  );
  return { view, setProvider, setProviderModel };
}

function openPicker(view: ReturnType<typeof renderEmptyState>['view']) {
  fireEvent.click(view.getByRole('button', { name: /Click to change model/i }));
}

const groupHeadings = () => Array.from(
  document.querySelectorAll<HTMLElement>('[data-model-group-key]'),
);

const groupKeysFor = (provider: LLMProvider) => groupHeadings()
  .filter((heading) => heading.getAttribute('data-model-group-provider') === provider)
  .map((heading) => heading.getAttribute('data-model-group-key'));

const codexGroup = (): Element => {
  const heading = document.querySelector('[data-model-group-key="codex"]');
  assert.ok(heading, 'the picker must render one Codex section');
  const group = heading.closest('[cmdk-group]');
  assert.ok(group, 'the Codex section must be a rendered group');
  return group;
};

const routeLabelsFor = (provider: LLMProvider): string[] => Array.from(
  document.querySelectorAll<HTMLElement>(`[data-model-route-provider="${provider}"]`),
).map((route) => route.getAttribute('data-model-route-label') ?? '');

const rowsIn = (container: Element): HTMLElement[] => Array.from(
  container.querySelectorAll<HTMLElement>('[data-model-value]'),
);

/** One rendered row, addressed by its full identity — two rows may share the model id. */
const row = (model: string, providerId: string | null = null): HTMLElement => {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[data-model-value]')).find(
    (element) => element.getAttribute('data-model-value') === model
    && element.getAttribute('data-model-provider-id') === providerId,
  );
  assert.ok(found, `the picker must render the row ${model}${providerId === null ? '' : ` (${providerId})`}`);
  return found;
};

beforeEach(() => {
  vi.restoreAllMocks();
});

test('(a) the top-level sections are assistants; Codex is one section with route subheads, not model heads', () => {
  const { view } = renderEmptyState();
  openPicker(view);

  assert.deepEqual(groupKeysFor('codex'), ['codex'], 'Codex is exactly one top-level section');
  assert.equal(
    groupKeysFor('codex').some((key) => key?.startsWith('codex:model:')),
    false,
    'a model-keyed Codex branch is the regression this design removes',
  );
  assert.match(
    groupHeadings().find((heading) => heading.getAttribute('data-model-group-key') === 'codex')
      ?.textContent ?? '',
    /Codex/,
  );
  assert.match(
    groupHeadings().find((heading) => heading.getAttribute('data-model-group-key') === 'codex')
      ?.textContent ?? '',
    /OpenAI/,
    'the vendor is secondary text, not the section identity',
  );

  assert.deepEqual(
    routeLabelsFor('codex'),
    ['Default route', 'FJDAC Local', 'bob'],
    'routes are the default identity plus each binding, with the registry label where published',
  );
  assert.deepEqual(
    rowsIn(codexGroup()).map((element) => element.getAttribute('data-model-provider-id')),
    [null, null, 'fjdac', 'fjdac', 'bob'],
    'every catalog identity renders exactly once, in catalog order inside its route',
  );

  view.unmount();
});

test('(b) rows keep their full identity; selecting a variant hands back provider + model + binding', () => {
  const { view, setProvider, setProviderModel } = renderEmptyState();
  openPicker(view);

  assert.equal(rowsIn(codexGroup()).length, 5, 'the catalog carries five identities');
  assert.match(row('gpt-5.6-terra', 'fjdac').textContent ?? '', /GPT-5\.6-Terra/);
  assert.doesNotMatch(
    row('gpt-5.6-terra', 'fjdac').textContent ?? '',
    /\(FJDAC Local\)/,
    'inside a visible route section the heading names the route; the row need not repeat it',
  );
  assert.doesNotMatch(row('gpt-5.6-terra').textContent ?? '', /\(/, 'the bare row prints no route');

  fireEvent.click(row('gpt-5.6-terra', 'fjdac'));
  assert.deepEqual(setProvider.mock.calls[0], ['codex']);
  assert.deepEqual(
    setProviderModel.mock.calls[0],
    ['codex', 'gpt-5.6-terra', 'fjdac'],
    'the clicked row identity travels with the model',
  );
  assert.match(
    within(view.container).getByRole('button', { name: /Click to change model/i }).textContent ?? '',
    /GPT-5\.6-Terra \(FJDAC Local\)/,
    'the collapsed card shows the human route label, not the raw slug',
  );

  view.unmount();
  const bare = renderEmptyState();
  openPicker(bare.view);
  fireEvent.click(row('gpt-5.6-terra'));
  assert.deepEqual(
    bare.setProviderModel.mock.calls[0],
    ['codex', 'gpt-5.6-terra', null],
    'the bare row inherits the default route and sends no binding',
  );
});

test('(c) a custom model stays one row, under the route it is bound to', () => {
  const { view, setProviderModel } = renderEmptyState();
  openPicker(view);

  const customRows = document.querySelectorAll<HTMLElement>('[data-model-value="house-model"]');
  assert.equal(customRows.length, 1, 'a custom entry is one row, never expanded into variants');
  assert.equal(customRows[0].getAttribute('data-model-provider-id'), 'fjdac');
  assert.match(customRows[0].textContent ?? '', /House Model/);

  fireEvent.click(customRows[0]);
  assert.deepEqual(setProviderModel.mock.calls[0], ['codex', 'house-model', 'fjdac']);
  view.unmount();
});

test('(d) only the selected route variant is ticked; its same-model siblings are not', () => {
  const { view } = renderEmptyState({ currentModelProviderId: 'bob' });
  openPicker(view);

  const ticked = Array.from(document.querySelectorAll<HTMLElement>('[data-model-selected="true"]'));
  assert.deepEqual(
    ticked.map((element) => element.getAttribute('data-model-provider-id')),
    ['bob'],
    'the model id alone is shared by three rows; the tick must follow the route too',
  );
  view.unmount();
});

test('(e) a catalog with no binding rows keeps one route and no route subhead', () => {
  const { view } = renderEmptyState();
  openPicker(view);

  const claudeHeading = groupHeadings().find(
    (heading) => heading.getAttribute('data-model-group-key') === 'claude',
  );
  assert.ok(claudeHeading, 'Claude is one top-level section');
  assert.match(claudeHeading.textContent ?? '', /Claude/, 'the section is the assistant product name');
  assert.deepEqual(routeLabelsFor('claude'), [], 'a single route needs no second level');
  assert.deepEqual(
    rowsIn(claudeHeading.closest('[cmdk-group]') as Element)
      .map((element) => element.getAttribute('data-model-provider-id')),
    [null, null],
    'both models render under the section itself',
  );

  view.unmount();
});

test('(f) the layout does not change when the binding rows disappear (a failed provider read)', () => {
  const bound = renderEmptyState();
  openPicker(bound.view);
  const withRoutes = {
    sections: groupKeysFor('codex'),
    routes: routeLabelsFor('codex'),
    rows: rowsIn(codexGroup()).length,
  };
  bound.view.unmount();

  const bareOnly = renderEmptyState({
    providerModelCatalog: {
      ...CATALOG,
      codex: definition([
        { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
        { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
      ], { ASSISTANT: { id: 'codex', productLabel: 'Codex', vendorLabel: 'OpenAI' } }),
    },
  });
  openPicker(bareOnly.view);

  assert.deepEqual(groupKeysFor('codex'), ['codex'], 'the assistant section is unchanged');
  assert.deepEqual(
    groupKeysFor('codex'),
    withRoutes.sections,
    'a failed route read never re-taxonomizes the provider',
  );
  assert.deepEqual(routeLabelsFor('codex'), [], 'no route subhead when only the default route has offers');
  assert.equal(rowsIn(codexGroup()).length, 2, 'only the rows the catalog still carries render');
  assert.equal(
    document.querySelectorAll('[data-model-group-key^="codex:model:"]').length,
    0,
    'the fallback is not a model-keyed taxonomy',
  );
});

test('(g) a 29-offer catalog renders one Codex section, two routes, and all offers', () => {
  const many = definition([
    ...Array.from({ length: 10 }, (_, index) => ({
      value: `builtin-${index}`,
      label: `Builtin ${index}`,
    })),
    ...Array.from({ length: 19 }, (_, index) => ({
      value: `route-${index}`,
      label: `Route ${index} · fjdac`,
      modelProviderId: 'fjdac',
      binding: { id: 'fjdac', label: 'FJDAC Local' },
    })),
  ], { ASSISTANT: { id: 'codex', productLabel: 'Codex', vendorLabel: 'OpenAI' } });

  const { view } = renderEmptyState({
    providerModelCatalog: { ...CATALOG, codex: many },
  });
  openPicker(view);

  assert.deepEqual(groupKeysFor('codex'), ['codex']);
  assert.deepEqual(routeLabelsFor('codex'), ['Default route', 'FJDAC Local']);
  assert.equal(rowsIn(codexGroup()).length, 29, 'every offer is reachable exactly once');
  assert.equal(
    document.querySelectorAll('[data-model-group-key^="codex:model:"]').length,
    0,
    'the offer count never becomes the section count',
  );

  view.unmount();
});

test('(h) the source carries no provider-name table or data-sparsity grouping heuristic', () => {
  const picker = readFileSync(
    path.join(process.cwd(), 'src/modules/chat/transcript/ProviderSelectionEmptyState.tsx'),
    'utf8',
  );
  const normalizer = readFileSync(
    path.join(process.cwd(), 'src/shared/modelCatalog/index.ts'),
    'utf8',
  );

  assert.doesNotMatch(picker, /bindsUpstreamProvider|PROVIDER_META/, 'the old taxonomy switch is gone');
  assert.match(picker, /buildAssistantCatalogs/, 'the picker consumes the shared normalizer');
  assert.doesNotMatch(
    `${picker}\n${normalizer}`,
    /(?:provider|state\.provider)\s*===\s*['"]codex['"]/,
    'no provider-name branch replaced the data-driven design',
  );
});

/** The cold-start row the server serves before a live codebuddy session reports. */
const CODEBUDDY_COLD_CATALOG = definition([
  { value: 'hy4std', label: 'Hy4', description: 'Static fallback: the measured default model.' },
]);
const CODEBUDDY_LIVE_CATALOG = definition([
  { value: 'hy4std', label: 'Hy4' },
  { value: 'hy4flash-free', label: 'Hy4 flash' },
  { value: 'glm-5.4', label: 'GLM-5.4' },
]);

test('the new-session picker names the fallback source/count and refreshes on open and on click', () => {
  const onRefreshCatalog = vi.fn();
  const { view } = renderEmptyState({
    provider: 'codebuddy',
    providerModelCatalog: { ...CATALOG, codebuddy: CODEBUDDY_COLD_CATALOG },
    onRefreshCatalog,
  });

  openPicker(view);
  assert.equal(onRefreshCatalog.mock.calls.length, 1, 'opening the picker is a bounded re-read trigger');
  assert.match(
    view.getByTestId('provider-selection-catalog-source').textContent ?? '',
    /Fallback · 1 model/i,
    'the cold row is named as a fallback with its row count',
  );
  const entry = view.getByTestId('model-catalog-awaiting-session');
  assert.match(entry.textContent ?? '', /waiting for the session/i);
  assert.match(entry.textContent ?? '', /refresh/i);
  fireEvent.click(entry);
  assert.equal(onRefreshCatalog.mock.calls.length, 2, 'the entry runs the same refresh');
});

test('the new-session picker names a live catalog and draws no waiting entry', () => {
  const { view } = renderEmptyState({
    provider: 'codebuddy',
    providerModelCatalog: { ...CATALOG, codebuddy: CODEBUDDY_LIVE_CATALOG },
    onRefreshCatalog: vi.fn(),
  });

  openPicker(view);
  assert.match(
    view.getByTestId('provider-selection-catalog-source').textContent ?? '',
    /Live catalog · 3 models/i,
    'the runtime list reports its live source and row count',
  );
  assert.equal(view.queryByTestId('model-catalog-awaiting-session'), null, 'no cold entry when live');
});

test('a loading catalog is not labelled live or fallback', () => {
  const { view } = renderEmptyState({
    provider: 'codebuddy',
    providerModelCatalog: { ...CATALOG, codebuddy: CODEBUDDY_COLD_CATALOG },
    providerModelsLoading: true,
    onRefreshCatalog: vi.fn(),
  });

  openPicker(view);
  assert.match(view.getByTestId('provider-selection-catalog-source').textContent ?? '', /Loading catalog/i);
  assert.equal(view.queryByTestId('model-catalog-awaiting-session'), null, 'no refresh entry while loading');
});

/**
 * The ready sentence interpolates BOTH names, and it is withheld until the model is known.
 *
 * TWO DEFECTS, ONE FAMILY. `escapeValue: false` makes i18next substitute whatever it is given:
 * · a declared token with NO value renders `{{provider}}` verbatim (the shipped defect);
 * · a declared token with an EMPTY value renders `with .` — a sentence that names nothing, and
 *   which no token-contract test can reject because every token was supplied.
 * The second is why the paragraph is conditional rather than trusting the interpolation.
 */
test('the ready sentence names both the provider and the model', () => {
  const { view } = renderEmptyState();
  const sentence = view.container.querySelector('[data-provider-ready-prompt="true"]');

  assert.ok(sentence, 'the sentence is drawn when the model is known');
  assert.equal(
    sentence.textContent,
    'Ready to use Codex with gpt-5.6-terra. Start typing your message below.',
  );
  assert.doesNotMatch(sentence.textContent ?? '', /\{\{/, 'no template placeholder reaches the reader');
});

test('the ready sentence is withheld while the model is unknown, rather than naming nothing', () => {
  // A cold page: the host has not resolved a model for the assistant yet.
  const { view } = renderEmptyState({
    providerModels: { ...PROVIDER_MODELS, codex: '' },
  });

  assert.equal(
    view.container.querySelector('[data-provider-ready-prompt="true"]'),
    null,
    'an empty model must not render "Ready to use Codex with ."',
  );
});
