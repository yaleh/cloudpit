/**
 * The fallback notice's "Refresh model list" action and the focus re-read.
 *
 * Task `gap-agy-profile-catalog-refresh`. The gateway profile catalog is cached
 * for five minutes; when the gateway renames or removes a model, the picker
 * keeps serving the stale id until the TTL expires. This criterion reads the
 * shipped pieces wired as the page wires them:
 *
 *   (a) the real `useChatProviderState.refreshProviderModelCatalog` calls the
 *       models route with `refresh`, applies the answer, and re-reads the open
 *       session's selection;
 *   (b) the real `ComposerModelFallbackNotice` draws the action and clicking it
 *       runs the refresh — the menu then drops the stale id and shows the new
 *       one;
 *   (c) a window focus re-read is throttled: a focus burst collapses to one
 *       refresh and does not loop.
 *
 * Run: npx vitest run src/modules/chat/tests/modelCatalogRefresh.test.tsx
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ComposerModelFallbackNotice } from '@/modules/chat-composer';
import ComposerModelMenu from '@/modules/chat-composer/composer/menus/ComposerModelMenu';
import { useChatProviderState } from '@/modules/chat-session';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type {
  LLMProvider,
  ProjectSession,
  ProviderModelsDefinition,
} from '@/shared/types';

const SESSION_ID = 'session-catalog-refresh';
const SESSION: ProjectSession = { id: SESSION_ID, __provider: 'agy' };
const RESOLVED_MODEL = 'gemini-4-hydrogen-high';

const OLD_CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'old-model', label: 'Old Model' },
    { value: RESOLVED_MODEL, label: 'Gemini 4 Hydrogen (High)' },
  ],
  DEFAULT: RESOLVED_MODEL,
};

const NEW_CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'new-model', label: 'New Model' },
    { value: RESOLVED_MODEL, label: 'Gemini 4 Hydrogen (High)' },
  ],
  DEFAULT: RESOLVED_MODEL,
};

const EN_CHAT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales', 'en', 'chat.json'), 'utf8'),
) as Record<string, unknown>;

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: EN_CHAT } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const okJson = (data: unknown) => Promise.resolve({
  ok: true,
  json: async () => data,
});

const apiMocks = vi.hoisted(() => ({
  models: vi.fn(),
  capabilities: vi.fn(),
  sessionActiveModel: vi.fn(),
  setSessionActiveModel: vi.fn(),
  setSessionActiveEffort: vi.fn(),
  setSessionServiceProfile: vi.fn(),
  sessionHostsClose: vi.fn(),
  createModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  duplicateModel: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      models: apiMocks.models,
      capabilities: apiMocks.capabilities,
      sessionActiveModel: apiMocks.sessionActiveModel,
      setSessionActiveModel: apiMocks.setSessionActiveModel,
      setSessionActiveEffort: apiMocks.setSessionActiveEffort,
      setSessionServiceProfile: apiMocks.setSessionServiceProfile,
      createModel: apiMocks.createModel,
      updateModel: apiMocks.updateModel,
      deleteModel: apiMocks.deleteModel,
      duplicateModel: apiMocks.duplicateModel,
    },
    sessionHosts: {
      close: apiMocks.sessionHostsClose,
    },
  },
  ApiRequestError: class ApiRequestError extends Error {
    code?: string;
    status: number;
    constructor(message: string, options: { code?: string; status: number }) {
      super(message);
      this.code = options.code;
      this.status = options.status;
    }
  },
}));

const installMatchMedia = () => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
};

beforeEach(() => {
  installMatchMedia();
  localStorage.clear();
  resetUserPreferences();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());

  // Per-provider catalog. Only agy serves a real list; the refresh swaps it.
  apiMocks.models.mockImplementation((provider: string, options?: { refresh?: boolean }) => {
    if (provider !== 'agy') {
      return okJson({ success: true, data: { models: null } });
    }
    return okJson({ success: true, data: { models: options?.refresh ? NEW_CATALOG : OLD_CATALOG } });
  });
  apiMocks.capabilities.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({
    success: true,
    data: { model: RESOLVED_MODEL, source: 'session' },
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetUserPreferences();
  localStorage.clear();
});

const renderProviderState = () => renderHook(() => useChatProviderState({
  selectedSession: SESSION,
  selectedProject: null,
}));

const agyOptionValues = (catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>): string[] =>
  (catalog.agy?.OPTIONS ?? []).map((option) => option.value);

test('the notice action refreshes the catalog; the menu drops the stale id and shows the new one', async () => {
  const hook = renderProviderState();
  await waitFor(() => {
    assert.deepEqual(agyOptionValues(hook.result.current.providerModelCatalog), ['old-model', RESOLVED_MODEL]);
  });
  assert.equal(
    hook.result.current.providerModelCatalog.agy?.DEFAULT,
    RESOLVED_MODEL,
    'premise: a normal read served the cached list',
  );

  // The shipped notice, wired to the shipped refresh action.
  const onDismiss = vi.fn();
  const notice = render(
    <ComposerModelFallbackNotice
      notice={{ requestedModel: 'old-model', resolvedModel: RESOLVED_MODEL, serviceProfileId: 'gateway-main' }}
      onDismiss={onDismiss}
      onRefresh={() => {
        void hook.result.current.refreshProviderModelCatalog('agy', { reason: 'user-refresh' });
      }}
    />,
  );

  const sessionReadsBefore = apiMocks.sessionActiveModel.mock.calls.length;
  fireEvent.click(notice.getByTestId('model-fallback-refresh'));

  await waitFor(() => {
    assert.deepEqual(
      agyOptionValues(hook.result.current.providerModelCatalog),
      ['new-model', RESOLVED_MODEL],
      'the catalog now shows the gateway\'s current list',
    );
  });
  assert.ok(
    apiMocks.models.mock.calls.some(
      ([provider, options]) => provider === 'agy'
        && (options as { refresh?: boolean } | undefined)?.refresh === true
        && (options as { reason?: string } | undefined)?.reason === 'user-refresh',
    ),
    'the action calls the refresh route with the reason',
  );
  assert.ok(
    apiMocks.sessionActiveModel.mock.calls.length > sessionReadsBefore,
    'the current selection is revalidated after the refresh',
  );

  // The menu renders the refreshed rows: stale id gone, new id present.
  const menuView = render(
    <ComposerModelMenu
      effort="medium"
      effortOptions={[]}
      onSelectEffort={() => undefined}
      provider="agy"
      model={RESOLVED_MODEL}
      modelProviderId={null}
      modelOptions={hook.result.current.providerModelCatalog.agy?.OPTIONS ?? []}
      onSelectModel={() => undefined}
      modelsLoading={false}
    />,
  );
  fireEvent.click(menuView.getByRole('button', { name: 'Select model and reasoning effort' }));
  const menu = screen.getByRole('menu', { name: 'Select model and reasoning effort' });
  // The model list starts one click away; the section toggle is its own row.
  fireEvent.click(within(menu).getByRole('menuitem'));
  const rowLabels = within(menu).getAllByRole('menuitemradio').map((row) => (row.textContent ?? '').trim());
  assert.ok(rowLabels.includes('New Model'), `the refreshed row is offered: ${JSON.stringify(rowLabels)}`);
  assert.ok(!rowLabels.includes('Old Model'), 'the stale row is gone');
});

test('a window focus re-read is throttled and does not loop', async () => {
  const hook = renderProviderState();
  await waitFor(() => {
    assert.deepEqual(agyOptionValues(hook.result.current.providerModelCatalog), ['old-model', RESOLVED_MODEL]);
  });

  const refreshCalls = () => apiMocks.models.mock.calls.filter(
    ([, options]) => (options as { refresh?: boolean } | undefined)?.refresh === true,
  ).length;
  assert.equal(refreshCalls(), 0, 'premise: mounting does not force a refresh');

  act(() => {
    // A focus burst (both events fire for one tab return) must collapse to one.
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
  });

  await waitFor(() => {
    assert.equal(refreshCalls(), 1, 'the focus re-read is throttled to one refresh');
  });
  // Let any second read (had the throttle failed) settle before reading the count.
  await act(async () => { await Promise.resolve(); });
  assert.equal(refreshCalls(), 1, 'a focus burst does not loop into repeated refreshes');
});
