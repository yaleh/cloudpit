/**
 * CodeBuddy's catalog goes stale on cold start: the picker mounts before the
 * runtime has answered `session/new`/`session/load`, reads the one measured
 * fallback row, and (before this task) never asks again.
 *
 * The shipped pieces this criterion reads, wired as the page wires them:
 *
 *   (a) a codebuddy session's establishment issues exactly one
 *       `refreshProviderModelCatalog('codebuddy', {reason:'catalog-ready'})`,
 *       merges the 17-row answer into the codebuddy row only, and does not loop;
 *   (b) the focus re-read whitelist is the descriptor table's runtime-catalog
 *       set (agy and codebuddy), not a `provider === 'agy'` chain, and still
 *       throttles a focus burst to one read;
 *   (c) the menu says the list is waiting for the session and its refresh entry
 *       runs the refresh; the entry disappears once the catalog is merged;
 *   (d) two rows the runtime names identically ("Hy4 flash") stay tellable
 *       apart, while `option.value` is still the advertised id.
 *
 * Run: npx vitest run src/modules/chat/tests/codebuddyModelCatalogRefresh.test.tsx
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { ComposerModelMenu } from '@/modules/chat-composer';
import { useChatProviderState } from '@/modules/chat-session';
import { resetUserPreferences } from '@/shared/settings/userSettings';
import type {
  LLMProvider,
  ProjectSession,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types';

const CODEBUDDY_SESSION: ProjectSession = { id: 'session-codebuddy-catalog', __provider: 'codebuddy' };
const AGY_SESSION: ProjectSession = { id: 'session-agy-catalog', __provider: 'agy' };
const CLAUDE_SESSION: ProjectSession = { id: 'session-claude-catalog', __provider: 'claude' };

/** The cold-start row the server serves before a live session reports. */
const CODEBUDDY_COLD: ProviderModelsDefinition = {
  OPTIONS: [{
    value: 'hy4std',
    label: 'Hy4',
    description: 'Static fallback: the measured default model until a live session/new reports the catalog.',
  }],
  DEFAULT: 'hy4std',
};

/** The runtime list the measured `session/new` frame advertises (17 rows). */
const CODEBUDDY_READY_OPTIONS: ProviderModelOption[] = [
  { value: 'hy4std', label: 'Hy4', description: 'x0.29 credits' },
  { value: 'hy4flash-free', label: 'Hy4 flash', description: 'x0.00 credits' },
  { value: 'hy4flash', label: 'Hy4 flash', description: 'x0.03 credits' },
  { value: 'minimax-m4', label: 'MiniMax-M4', description: 'x0.35 credits' },
  { value: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
  { value: 'glm-5.4', label: 'GLM-5.4', description: 'x0.69 credits' },
  { value: 'glm-5.3', label: 'GLM-5.3', description: 'x0.69 credits' },
  { value: 'glm-5.3-flash', label: 'GLM-5.3-Flash', description: 'x0.08 credits' },
  { value: 'glm-5.2', label: 'GLM-5.2', description: 'x0.79 credits' },
  { value: 'space-bunny', label: 'Space-Bunny', description: 'x0.08 credits' },
  { value: 'minimax-m3.1-flash', label: 'MiniMax-M3.1-Flash', description: 'x0.08 credits' },
  { value: 'kimi-k3.1-pro', label: 'Kimi-K3.1-Pro', description: 'x0.97 credits' },
  { value: 'kimi-k3-1', label: 'Kimi-K3', description: 'x1.62 credits' },
  { value: 'kimi-k2.8-preview', label: 'Kimi-K2.8-Preview', description: 'x0.77 credits' },
  { value: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro', description: 'x0.51 credits' },
  { value: 'step-5', label: 'Step-5', description: 'x0.33 credits' },
  { value: 'mimo-v2.6-pro', label: 'Xiaomi MiMo-V2.6-Pro', description: 'x0.13 credits' },
];

const CODEBUDDY_READY: ProviderModelsDefinition = {
  OPTIONS: CODEBUDDY_READY_OPTIONS,
  DEFAULT: 'hy4std',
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

const CLAUDE_CATALOG: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
  ],
  DEFAULT: 'sonnet',
};

beforeEach(() => {
  installMatchMedia();
  localStorage.clear();
  resetUserPreferences();
  Object.values(apiMocks).forEach((mock) => mock.mockReset());

  apiMocks.models.mockImplementation((provider: string, options?: { refresh?: boolean }) => {
    if (provider === 'codebuddy') {
      return okJson({
        success: true,
        data: { models: options?.refresh ? CODEBUDDY_READY : CODEBUDDY_COLD },
      });
    }
    if (provider === 'claude') {
      return okJson({ success: true, data: { models: CLAUDE_CATALOG } });
    }
    if (provider === 'agy') {
      return okJson({ success: true, data: { models: { OPTIONS: [{ value: 'gemini', label: 'Gemini' }], DEFAULT: 'gemini' } } });
    }
    return okJson({ success: true, data: { models: null } });
  });
  apiMocks.capabilities.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({
    success: true,
    data: { model: 'hy4std', source: 'session' },
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetUserPreferences();
  localStorage.clear();
});

const renderProviderState = (session: ProjectSession) => renderHook(() => useChatProviderState({
  selectedSession: session,
  selectedProject: null,
}));

const refreshCalls = (provider?: string) => apiMocks.models.mock.calls.filter(
  ([calledProvider, options]) => (options as { refresh?: boolean } | undefined)?.refresh === true
    && (provider === undefined || calledProvider === provider),
);

const optionValues = (
  catalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>,
  provider: LLMProvider,
): string[] => (catalog[provider]?.OPTIONS ?? []).map((option) => option.value);

test('(a) a codebuddy session refreshes once and merges the runtime catalog into its row only', async () => {
  const hook = renderProviderState(CODEBUDDY_SESSION);

  await waitFor(() => {
    assert.equal(
      optionValues(hook.result.current.providerModelCatalog, 'codebuddy').length,
      CODEBUDDY_READY_OPTIONS.length,
      'the catalog-ready refresh replaces the one fallback row with the runtime list',
    );
  });

  const catalogReady = refreshCalls('codebuddy').filter(
    ([, options]) => (options as { reason?: string }).reason === 'catalog-ready',
  );
  assert.equal(catalogReady.length, 1, 'exactly one catalog-ready refresh per session establishment');

  // It updates codebuddy only; a sibling provider's row is untouched.
  assert.deepEqual(
    optionValues(hook.result.current.providerModelCatalog, 'claude'),
    ['sonnet', 'opus'],
    'the refresh must not clobber another provider\'s catalog',
  );

  // Let the refresh's own selection re-read settle: it must not re-arm the effect.
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  assert.equal(
    refreshCalls('codebuddy').length,
    1,
    'the session-ready refresh does not loop into repeated reads',
  );
});

test('(b) the focus re-read follows the descriptor runtime-catalog set and still throttles', async () => {
  // Positive control: agy keeps its focus re-read.
  const agy = renderProviderState(AGY_SESSION);
  await waitFor(() => assert.ok(agy.result.current.providerModelCatalog.agy));

  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => {
    assert.equal(refreshCalls('agy').length, 1, 'agy is still in the focus whitelist');
  });
  await act(async () => { await Promise.resolve(); });
  assert.equal(refreshCalls('agy').length, 1, 'a focus burst collapses to one refresh');
  cleanup();

  // CodeBuddy joined that set through its descriptor row.
  const codebuddy = renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(optionValues(codebuddy.result.current.providerModelCatalog, 'codebuddy').length, 17);
  });
  const beforeFocus = refreshCalls('codebuddy').length;
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => {
    assert.ok(
      refreshCalls('codebuddy').some(([, options]) => (options as { reason?: string }).reason === 'focus'),
      'a codebuddy session re-reads on focus',
    );
  });
  assert.ok(refreshCalls('codebuddy').length > beforeFocus);
  cleanup();

  // Negative control: a provider outside the runtime-catalog set does not.
  const claude = renderProviderState(CLAUDE_SESSION);
  await waitFor(() => assert.ok(claude.result.current.providerModelCatalog.claude));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => { await Promise.resolve(); });
  assert.equal(refreshCalls('claude').length, 0, 'claude is not a runtime-catalog provider');
});

const menuTrigger = (): HTMLElement =>
  screen.getByRole('button', { name: 'Select model and reasoning effort' });

const openModelRows = (): HTMLElement[] => {
  fireEvent.click(menuTrigger());
  const menu = screen.getByRole('menu', { name: 'Select model and reasoning effort' });
  // The model list starts one click away; the section toggle is its own row.
  fireEvent.click(within(menu).getByRole('menuitem'));
  return within(menu).queryAllByRole('menuitemradio');
};

test('(c) the cold-start entry says the list is waiting and its refresh runs the refresh', async () => {
  const onRefreshCatalog = vi.fn();
  const view = render(
    <ComposerModelMenu
      effort="medium"
      effortOptions={[]}
      onSelectEffort={() => undefined}
      provider="codebuddy"
      model="hy4std"
      modelProviderId={null}
      modelOptions={CODEBUDDY_COLD.OPTIONS}
      onSelectModel={() => undefined}
      modelsLoading={false}
      onRefreshCatalog={onRefreshCatalog}
    />,
  );

  fireEvent.click(menuTrigger());
  const menu = screen.getByRole('menu', { name: 'Select model and reasoning effort' });
  // Visible without expanding the model section: the one row must not read as
  // "these are all the models".
  const entry = within(menu).getByTestId('model-catalog-awaiting-session');
  assert.match(entry.textContent ?? '', /waiting for the session/i);
  assert.match(entry.textContent ?? '', /refresh/i);
  fireEvent.click(entry);
  assert.equal(onRefreshCatalog.mock.calls.length, 1, 'the entry runs the catalog refresh');

  // With the runtime list merged, the entry is gone.
  view.rerender(
    <ComposerModelMenu
      effort="medium"
      effortOptions={[]}
      onSelectEffort={() => undefined}
      provider="codebuddy"
      model="hy4std"
      modelProviderId={null}
      modelOptions={CODEBUDDY_READY.OPTIONS}
      onSelectModel={() => undefined}
      modelsLoading={false}
      onRefreshCatalog={onRefreshCatalog}
    />,
  );
  const readyMenu = screen.getByRole('menu', { name: 'Select model and reasoning effort' });
  assert.equal(
    within(readyMenu).queryByTestId('model-catalog-awaiting-session'),
    null,
    'the waiting entry disappears once the full catalog is merged',
  );
});

test('(d) the two "Hy4 flash" rows are distinguishable while values stay the advertised ids', () => {
  const onSelectModel = vi.fn();
  render(
    <ComposerModelMenu
      effort="medium"
      effortOptions={[]}
      onSelectEffort={() => undefined}
      provider="codebuddy"
      model="hy4std"
      modelProviderId={null}
      modelOptions={CODEBUDDY_READY_OPTIONS}
      onSelectModel={onSelectModel}
      modelsLoading={false}
    />,
  );

  const rows = openModelRows();
  assert.ok(rows.length >= 17, `all 17 runtime rows render: ${rows.length}`);
  const labels = rows.map((row) => (row.textContent ?? '').trim());
  assert.ok(labels.includes('Hy4 flash (x0.00 credits)'), `free flash is named: ${JSON.stringify(labels)}`);
  assert.ok(labels.includes('Hy4 flash (x0.03 credits)'), 'paid flash is named');
  assert.equal(
    labels.filter((label) => label === 'Hy4 flash').length,
    0,
    'no two rows share a byte-identical label',
  );

  // The value the runtime receives is unchanged by the display label.
  const freeRow = rows.find((row) => (row.textContent ?? '').trim() === 'Hy4 flash (x0.00 credits)');
  assert.ok(freeRow, 'the free row is present');
  fireEvent.click(freeRow);
  assert.deepEqual(
    onSelectModel.mock.calls[0],
    ['hy4flash-free', null],
    'the clicked row still hands over the advertised model id',
  );
});

const reasonCalls = (provider: string, reason: string) => refreshCalls(provider).filter(
  ([, options]) => (options as { reason?: string }).reason === reason,
);

const renderEmptyProviderState = () => renderHook(() => useChatProviderState({
  selectedSession: null,
  selectedProject: null,
}));

test('(e) 8 focus events in one burst issue exactly one focus catalog read', async () => {
  const hook = renderProviderState(CODEBUDDY_SESSION);
  await waitFor(() => {
    assert.equal(optionValues(hook.result.current.providerModelCatalog, 'codebuddy').length, 17);
  });
  const before = refreshCalls('codebuddy').length;

  act(() => {
    for (let index = 0; index < 8; index += 1) {
      window.dispatchEvent(new Event('focus'));
    }
  });
  await waitFor(() => assert.equal(reasonCalls('codebuddy', 'focus').length, 1));
  await act(async () => { await Promise.resolve(); });
  assert.equal(reasonCalls('codebuddy', 'focus').length, 1, 'the dedupe guard holds through the burst');
  assert.equal(refreshCalls('codebuddy').length, before + 1, 'no extra read accompanies the burst');
});

test('(f) switching provider with no open session re-reads that runtime catalog once', async () => {
  const hook = renderEmptyProviderState();
  await waitFor(() => assert.ok(hook.result.current.providerModelCatalog.claude));
  assert.equal(reasonCalls('codebuddy', 'provider-switch').length, 0, 'mount does not claim a switch');

  act(() => { hook.result.current.setProvider('codebuddy'); });
  await waitFor(() => assert.equal(reasonCalls('codebuddy', 'provider-switch').length, 1));
  await act(async () => { await Promise.resolve(); });
  assert.equal(reasonCalls('codebuddy', 'provider-switch').length, 1, 'one bounded read, no loop');
  assert.equal(
    optionValues(hook.result.current.providerModelCatalog, 'codebuddy').length,
    17,
    'the switch merges the live catalog without a session',
  );
});

test('(g) the picker-open command is deduplicated', async () => {
  const hook = renderEmptyProviderState();
  await waitFor(() => assert.ok(hook.result.current.providerModelCatalog.claude));

  act(() => {
    hook.result.current.requestRuntimeCatalogRefresh('codebuddy', 'picker-open');
    hook.result.current.requestRuntimeCatalogRefresh('codebuddy', 'picker-open');
  });
  await waitFor(() => assert.equal(reasonCalls('codebuddy', 'picker-open').length, 1));
  await act(async () => { await Promise.resolve(); });
  assert.equal(reasonCalls('codebuddy', 'picker-open').length, 1, 'repeated opens do not queue reads');
});

test('(h) opening the composer menu is a catalog re-read trigger; closing is not', () => {
  const onOpen = vi.fn();
  render(
    <ComposerModelMenu
      effort="medium"
      effortOptions={[]}
      onSelectEffort={() => undefined}
      provider="codebuddy"
      model="hy4std"
      modelProviderId={null}
      modelOptions={CODEBUDDY_READY_OPTIONS}
      onSelectModel={() => undefined}
      modelsLoading={false}
      onOpen={onOpen}
    />,
  );

  fireEvent.click(menuTrigger());
  assert.equal(onOpen.mock.calls.length, 1, 'opening the menu asks for a bounded catalog re-read');
  fireEvent.click(menuTrigger());
  assert.equal(onOpen.mock.calls.length, 1, 'closing the menu asks for nothing');
  fireEvent.click(menuTrigger());
  assert.equal(onOpen.mock.calls.length, 2, 'a later open asks again; the controller dedupes the burst');
});

test('(i) a catalog re-read logs its provider, reason and row count', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  try {
    const hook = renderProviderState(CODEBUDDY_SESSION);
    await waitFor(() => {
      assert.equal(optionValues(hook.result.current.providerModelCatalog, 'codebuddy').length, 17);
    });

    act(() => {
      hook.result.current.requestRuntimeCatalogRefresh('codebuddy', 'picker-open');
    });
    await waitFor(() => {
      assert.ok(
        info.mock.calls.some(([line]) => String(line).includes('provider=codebuddy')
          && String(line).includes('reason=picker-open')
          && String(line).includes('models=17')),
        `the log names the trigger and the row count: ${JSON.stringify(info.mock.calls)}`,
      );
    });
  } finally {
    info.mockRestore();
  }
});
