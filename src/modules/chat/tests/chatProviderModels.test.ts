import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { resetUserPreferences, writeUserPreference } from '@/shared/settings/userSettings';
import type { ProjectSession } from '@/shared/types';

/**
 * The four per-provider default models used to be four useState slots with four
 * copy-pasted reconciliation effects and a four-branch setter. They are now one
 * Record with one loop. These tests pin the behaviour that has to survive that:
 * each provider keeps its own model, under its own storage key, and choosing a
 * model persists it.
 */

const okJson = (data: unknown) => Promise.resolve({
  ok: true,
  json: async () => data,
});

// The api mock fns are hoisted so a test can swap an answer (a deferred catalog
// GET, a create response) without re-declaring the module mock. beforeAll-style
// defaults are re-installed in beforeEach below.
const apiMocks = vi.hoisted(() => ({
  userPreferences: vi.fn(),
  savePreferences: vi.fn(),
  models: vi.fn(),
  capabilities: vi.fn(),
  sessionActiveModel: vi.fn(),
  setSessionActiveModel: vi.fn(),
  setSessionActiveEffort: vi.fn(),
  createModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  duplicateModel: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    // The preference store PATCHes through api.user; it is stubbed rather than
    // exercised here, which keeps these tests about the model record.
    user: {
      preferences: apiMocks.userPreferences,
      savePreferences: apiMocks.savePreferences,
    },
    providers: {
      models: apiMocks.models,
      capabilities: apiMocks.capabilities,
      sessionActiveModel: apiMocks.sessionActiveModel,
      setSessionActiveModel: apiMocks.setSessionActiveModel,
      setSessionActiveEffort: apiMocks.setSessionActiveEffort,
      createModel: apiMocks.createModel,
      updateModel: apiMocks.updateModel,
      deleteModel: apiMocks.deleteModel,
      duplicateModel: apiMocks.duplicateModel,
    },
  },
}));

const renderProviderState = async (
  selectedSession: ProjectSession | null = null,
  currentSessionId: string | null = null,
) => {
  const { useChatProviderState } = await import(
    '@/modules/chat-session'
  );
  return renderHook(() =>
    useChatProviderState({ selectedSession, selectedProject: null, currentSessionId }),
  );
};

beforeEach(() => {
  localStorage.clear();
  // The preference store is a module-level singleton, so its in-memory copy
  // outlives localStorage.clear() and would leak one test's writes into the next.
  resetUserPreferences();

  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  apiMocks.userPreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.savePreferences.mockImplementation(() => okJson({ success: true, preferences: {} }));
  apiMocks.models.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.capabilities.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.sessionActiveModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.setSessionActiveModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.setSessionActiveEffort.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.createModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.updateModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.deleteModel.mockImplementation(() => okJson({ success: true, data: null }));
  apiMocks.duplicateModel.mockImplementation(() => okJson({ success: true, data: null }));
});

afterEach(() => {
  vi.resetModules();
});

test('each provider gets its own model from its own storage key', async () => {
  localStorage.setItem('claude-model', 'claude-stored');
  localStorage.setItem('cursor-model', 'cursor-stored');
  localStorage.setItem('codex-model', 'codex-stored');
  localStorage.setItem('opencode-model', 'opencode-stored');

  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.equal(result.current.providerModels.claude, 'claude-stored');
  });
  assert.equal(result.current.providerModels.cursor, 'cursor-stored');
  assert.equal(result.current.providerModels.codex, 'codex-stored');
  assert.equal(result.current.providerModels.opencode, 'opencode-stored');
});

test('a provider with no stored model falls back to its own default, not another provider’s', async () => {
  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.ok(result.current.providerModels.claude);
  });

  const models = result.current.providerModels;
  assert.equal(
    new Set(Object.values(models)).size,
    Object.keys(models).length,
    'each provider must have a distinct default model',
  );
});

test('an empty codex catalog falls back to a model the packaged CLI can run', async () => {
  // beforeEach cleared localStorage, and the mocked `providers.models` answers
  // `data: null`, so the catalog never arrives: the first paint shows the
  // fallback. It must be the model the packaged CLI marks as its account
  // default (`gpt-6.2-sol` on @openai/codex 0.166.0, 2026-12-08) — a retired
  // slug returns model_not_found before the catalog replaces it.
  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.equal(result.current.providerModels.codex, 'gpt-6.2-sol');
  });
});

test('a catalog hydration response that lands after a create does not erase the new model', async () => {
  // AC-027 race, chat host: the mount-time catalog GETs are in flight while a
  // model is created. Those GET bodies predate the POST; landing them untagged
  // used to replace the whole record and drop the created model from the
  // composer's picker.
  let settleHydration: () => void = () => {};
  const hydration = new Promise<{ ok: boolean; json: () => Promise<unknown> }>((resolve) => {
    settleHydration = () => resolve({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          models: {
            OPTIONS: [{ value: 'built-in-model', label: 'Built-in Model', isCustom: false }],
            DEFAULT: 'built-in-model',
          },
        },
      }),
    });
  });
  apiMocks.models.mockImplementation(() => hydration);

  const createdCatalog = {
    OPTIONS: [{ value: 'e2e-gateway', label: 'E2E Gateway Model', recordId: 1, isCustom: true }],
    DEFAULT: 'e2e-gateway',
  };
  apiMocks.createModel.mockImplementation(() => okJson({
    success: true,
    data: { model: createdCatalog.OPTIONS[0], models: createdCatalog },
  }));

  const { result } = await renderProviderState();

  await act(async () => {
    await result.current.providerModelActions.create('claude', {
      model: 'E2E Gateway Model',
      id: 'e2e-gateway',
    });
  });
  assert.ok(
    result.current.providerModelCatalog.claude?.OPTIONS.some((option) => option.value === 'e2e-gateway'),
    'the created model must be in the catalog before hydration lands',
  );

  await act(async () => {
    settleHydration();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  assert.ok(
    result.current.providerModelCatalog.claude?.OPTIONS.some((option) => option.value === 'e2e-gateway'),
    'hydration must merge under the mutation, not replace the catalog with its pre-create snapshot',
  );
});

test('choosing a model persists it under that provider’s key only', async () => {
  const { result } = await renderProviderState();
  await waitFor(() => {
    assert.ok(result.current.providerModels.codex);
  });
  const claudeBefore = result.current.providerModels.claude;

  act(() => {
    result.current.setStoredProviderModel('codex', 'codex-chosen');
  });

  assert.equal(result.current.providerModels.codex, 'codex-chosen');
  assert.equal(localStorage.getItem('codex-model'), 'codex-chosen');
  assert.equal(
    result.current.providerModels.claude,
    claudeBefore,
    'setting one provider must not disturb another',
  );
  assert.equal(localStorage.getItem('claude-model'), null);
});

test('a custom model’s declared effort values drive the composer, and a model without them offers none', async () => {
  localStorage.setItem('claude-model', 'effort-model');
  apiMocks.models.mockImplementation(async (provider: string) => okJson({
    success: true,
    data: provider === 'claude' ? {
      models: {
        OPTIONS: [
          {
            value: 'effort-model',
            label: 'Effort Model',
            isCustom: true,
            effort: { default: 'high', values: [{ value: 'low' }, { value: 'high' }] },
          },
          { value: 'plain-model', label: 'Plain Model', isCustom: true },
        ],
        DEFAULT: 'plain-model',
        EFFORT_LEVELS: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
    } : null,
  }));

  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.equal(result.current.currentProviderModel, 'effort-model');
  });
  // The composer reads the SELECTED model's own declaration, not the
  // provider-wide vocabulary: a custom model narrows the menu to what it
  // actually accepts.
  assert.deepEqual(
    result.current.currentProviderEffortOptions,
    [{ value: 'low' }, { value: 'high' }],
  );

  // Switching to a model that declares nothing empties the menu rather than
  // falling back to the provider's built-in levels.
  act(() => {
    result.current.setStoredProviderModel('claude', 'plain-model');
  });
  assert.equal(result.current.currentProviderModel, 'plain-model');
  assert.deepEqual(result.current.currentProviderEffortOptions, []);
});

test('agy catalog hydration preserves a selected service-profile binding', async () => {
  localStorage.setItem('agy-model', 'v4.1flash');
  localStorage.setItem('agy-model-provider', 'deepseek-v41flash');
  apiMocks.models.mockImplementation(async (provider: string) => okJson({
    success: true,
    data: provider === 'agy' ? {
      models: {
        OPTIONS: [{
          value: 'v4.1flash',
          label: 'v4.1flash · deepseek-v41flash',
          binding: { id: 'deepseek-v41flash', label: 'DeepSeek V4.1 Flash' },
        }],
        DEFAULT: 'gemini-4-hydrogen-high',
      },
    } : null,
  }));

  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.deepEqual(
      result.current.providerModelCatalog.agy?.OPTIONS[0]?.binding,
      { id: 'deepseek-v41flash', label: 'DeepSeek V4.1 Flash' },
    );
  });
  assert.equal(
    localStorage.getItem('agy-model-provider'),
    'deepseek-v41flash',
    'hydration must retain the stored profile paired with the gateway model',
  );
});

test('a route-owned session id restores its recorded agy model and service profile', async () => {
  writeUserPreference('selectedProvider', 'agy');
  apiMocks.sessionActiveModel.mockImplementation(async (_provider: string, sessionId: string) => okJson({
    success: true,
    data: {
      provider: 'agy',
      sessionId,
      model: 'v4.1flash',
      effort: 'default',
      permissionMode: 'default',
      serviceProfileId: 'gateway-local',
      source: 'session',
    },
  }));

  const { result } = await renderProviderState(null, 'route-resident-session');

  await waitFor(() => {
    assert.equal(result.current.currentProviderModel, 'v4.1flash');
  });
  assert.equal(result.current.currentProviderModelProviderId, 'gateway-local');
  assert.equal(apiMocks.sessionActiveModel.mock.calls[0]?.[1], 'route-resident-session');
});

test('setting the same model twice keeps the record identity stable', async () => {
  const { result } = await renderProviderState();
  await waitFor(() => {
    assert.ok(result.current.providerModels.claude);
  });

  act(() => {
    result.current.setStoredProviderModel('claude', 'pinned');
  });
  const afterFirst = result.current.providerModels;

  act(() => {
    result.current.setStoredProviderModel('claude', 'pinned');
  });

  assert.equal(
    result.current.providerModels,
    afterFirst,
    'a no-op write must not allocate a new record and wake consumers',
  );
});

test('the active provider’s model is what currentProviderModel reports', async () => {
  // The provider selection is a stored preference; the per-provider model is
  // still a plain localStorage key.
  writeUserPreference('selectedProvider', 'cursor');
  localStorage.setItem('cursor-model', 'cursor-active');

  const { result } = await renderProviderState();

  await waitFor(() => {
    assert.equal(result.current.provider, 'cursor');
  });
  assert.equal(result.current.currentProviderModel, 'cursor-active');
});

test('a session provider outside the capability matrix is not adopted', async () => {
  // Debug sessions carry their own runtime identity, which has no row in the
  // provider matrix. Adopting it would leave the composer with no capabilities
  // and persist an unusable id as the user's preference.
  const { readSelectedProvider, writeSelectedProvider } = await import('@/shared/settings/selectedProvider');
  writeSelectedProvider('claude');

  const debugSession = {
    id: 'debug-session',
    __provider: 'debug',
  } as unknown as ProjectSession;

  const { result } = await renderProviderState(debugSession);

  assert.equal(result.current.provider, 'claude');
  assert.equal(
    readSelectedProvider(),
    'claude',
    'an unknown runtime provider must not be written into the user preference',
  );
});

test('a session provider inside the capability matrix is still adopted', async () => {
  // Control leg: the guard above must not turn adoption off altogether.
  const { readSelectedProvider, writeSelectedProvider } = await import('@/shared/settings/selectedProvider');
  writeSelectedProvider('claude');

  const codexSession = {
    id: 'codex-session',
    __provider: 'codex',
  } as unknown as ProjectSession;

  const { result } = await renderProviderState(codexSession);

  await waitFor(() => {
    assert.equal(result.current.provider, 'codex');
  });
  assert.equal(readSelectedProvider(), 'codex');
});
