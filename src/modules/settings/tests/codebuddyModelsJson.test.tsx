import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import AgentCategoryContentSection from '@/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection';
import type {
  CodebuddyModelProbe,
  CodebuddyModelWrite,
  CodebuddyModelsReading,
} from '@/modules/settings/utils/codebuddyModelsController';
import type * as SharedApi from '@/shared/api';
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import type { ProviderModelsDefinition } from '@/shared/types';

/**
 * Settings → Agents → CodeBuddy → Models: the user-level `models.json` panel (AC6).
 *
 * FIVE READINGS, each taken off what the page actually did:
 *
 *  1. The panel is drawn from PROVIDER_DESCRIPTORS data (`modelConfigKind === 'codebuddy-models'`),
 *     shows the exact file path/mode/version, the single-operator + OS-user-global warnings,
 *     the "new sessions / restart" notice, and a MASKED key (only "stored" is shown).
 *  2. Rows can be added, edited and deleted.
 *  3. A save is a FULL replacement carrying the exact version the reading arrived with; a
 *     blank key is omitted so the file keeps the stored secret, and the number fields travel
 *     as numbers.
 *  4. A stale save (409) is a visible conflict and the draft survives, never a silent overwrite.
 *  5. The connection test names only the SAVED id (the server resolves url/key) and shows the
 *     server's billable-probe sentence.
 *
 * The English and Chinese locale packs are also pinned here: both must carry the same key set,
 * and the title must literally be "CodeBuddy models.json" (the panel's name in AC6/AC10).
 */

const apiMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  models: vi.fn(),
  updateModel: vi.fn(),
  createModel: vi.fn(),
  duplicateModel: vi.fn(),
  deleteModel: vi.fn(),
  modelEnvStatus: vi.fn(),
}));

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApi>();
  return {
    ...actual,
    // The panel's three calls go through `authenticatedFetch`; `readApiJson` stays real so a
    // 409 arrives as an ApiRequestError exactly as production parses it.
    authenticatedFetch: apiMocks.fetch,
    api: {
      ...actual.api,
      providers: {
        ...actual.api.providers,
        models: apiMocks.models,
        createModel: apiMocks.createModel,
        updateModel: apiMocks.updateModel,
        duplicateModel: apiMocks.duplicateModel,
        deleteModel: apiMocks.deleteModel,
        modelEnvStatus: apiMocks.modelEnvStatus,
      },
    },
  };
});

vi.mock('@/modules/mcp', () => ({ McpServers: () => null }));
vi.mock('@/modules/skills', () => ({ ProviderSkills: () => null }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ok = (data: unknown) => Promise.resolve({ ok: true, json: async () => data } as Response);
const failure = (status: number, code: string, message: string) => Promise.resolve({
  ok: false,
  status,
  json: async () => ({ success: false, error: { code, message } }),
} as Response);

const READING: CodebuddyModelsReading = {
  path: '/home/tester/.codebuddy/models.json',
  exists: true,
  version: 'version-1',
  mode: '600',
  models: [
    {
      id: 'v41flash',
      name: 'v4.1 flash',
      vendor: 'local',
      url: 'http://127.0.0.1:26510/v1/chat/completions',
      apiKeySet: true,
      apiKeyRef: null,
      maxInputTokens: 128000,
      supportsToolCall: true,
    },
  ],
  warnings: ['models[2].maxOutputTokens is not a finite number; it is ignored'],
};

const SAVED_READING: CodebuddyModelsReading = { ...READING, version: 'version-2' };

const CATALOG: ProviderModelsDefinition = {
  DEFAULT: 'hy4std',
  OPTIONS: [{ value: 'hy4std', label: 'Hy4' }],
};

let saveBodies: Array<{ models: CodebuddyModelWrite[]; expectedVersion: string }> = [];
let testBodies: Array<{ id: string }> = [];
let saveResponder: () => Promise<Response> = () => ok(SAVED_READING);
let readResponder: () => Promise<Response> = () => ok(READING);
let testResponder: () => Promise<Response> = () => ok({
  outcome: 'ok',
  ok: true,
  url: 'http://127.0.0.1:26510/v1/chat/completions',
  status: 200,
  billable: true,
  billingNote: 'This connection test sends one real Chat Completions request; your provider may bill it.',
  detail: 'HTTP 200: {"choices":[]}',
} satisfies CodebuddyModelProbe);

beforeEach(() => {
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
  saveBodies = [];
  testBodies = [];
  saveResponder = () => ok(SAVED_READING);
  readResponder = () => ok(READING);
  testResponder = () => ok({
    outcome: 'ok',
    ok: true,
    url: 'http://127.0.0.1:26510/v1/chat/completions',
    status: 200,
    billable: true,
    billingNote: 'This connection test sends one real Chat Completions request; your provider may bill it.',
    detail: 'HTTP 200: {"choices":[]}',
  } satisfies CodebuddyModelProbe);

  apiMocks.fetch.mockImplementation((url: string, options: { method?: string; body?: string } = {}) => {
    if (url === '/api/settings/codebuddy/models/test') {
      testBodies.push(JSON.parse(options.body ?? '{}'));
      return testResponder();
    }
    if (url !== '/api/settings/codebuddy/models') {
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response);
    }
    if (options.method === 'PUT') {
      saveBodies.push(JSON.parse(options.body ?? '{}'));
      return saveResponder();
    }
    return readResponder();
  });
  apiMocks.models.mockImplementation(() => ok({ success: true, data: { models: CATALOG } }));
  apiMocks.createModel.mockImplementation(() => ok({ success: true, data: { models: CATALOG } }));
  apiMocks.updateModel.mockImplementation(() => ok({ success: true, data: { models: CATALOG } }));
  apiMocks.modelEnvStatus.mockImplementation(() => ok({ success: true, data: { status: {} } }));
});

const ORIGINAL_CODEBUDDY_DESCRIPTOR = { ...PROVIDER_DESCRIPTORS.codebuddy };

afterEach(() => {
  PROVIDER_DESCRIPTORS.codebuddy = { ...ORIGINAL_CODEBUDDY_DESCRIPTOR };
});

const renderModels = (agent: 'codebuddy' | 'claude' = 'codebuddy') => render(
  <AgentCategoryContentSection
    selectedAgent={agent}
    selectedCategory="models"
    agentContextById={{} as never}
    claudePermissions={{ allowedTools: [], disallowedTools: [], skipPermissions: false }}
    onClaudePermissionsChange={() => {}}
    cursorPermissions={{ allowedCommands: [], disallowedCommands: [], skipPermissions: false }}
    onCursorPermissionsChange={() => {}}
    codexPermissionMode="default"
    onCodexPermissionModeChange={() => {}}
    projects={[]}
  />,
);

const rowIds = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-testid="codebuddy-model-row"]')]
    .map((row) => row.getAttribute('data-codebuddy-model-id') ?? '');

const fieldValue = (view: ReturnType<typeof render>, field: string): string =>
  (view.container.querySelector(`[data-codebuddy-model-field="${field}"]`) as HTMLInputElement).value;

test('the CodeBuddy models panel draws the file path/mode/version, the warnings and the masked key', async () => {
  const view = renderModels();
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-panel')));

  assert.ok(view.getByText('codebuddyModels.title'));
  assert.equal(view.getByTestId('codebuddy-models-path').textContent, READING.path);
  assert.equal(view.getByTestId('codebuddy-models-mode').textContent, '600');
  assert.equal(view.getByTestId('codebuddy-models-version').textContent, 'version-1');

  // The three boundary sentences are on the page, not only in the document.
  assert.ok(view.getByTestId('codebuddy-models-single-operator').textContent?.includes('codebuddyModels.singleOperatorWarning'));
  assert.ok(view.getByTestId('codebuddy-models-shared').textContent?.includes('codebuddyModels.sharedWarning'));
  assert.ok(view.getByTestId('codebuddy-models-next-session').textContent?.includes('codebuddyModels.nextSessionNotice'));

  // The row is the reading's, and the stored key is never drawn as a value.
  assert.deepEqual(rowIds(view.container), ['v41flash']);
  assert.equal(fieldValue(view, 'id'), 'v41flash');
  assert.equal(fieldValue(view, 'url'), 'http://127.0.0.1:26510/v1/chat/completions');
  const keyInput = view.getByTestId('codebuddy-model-api-key') as HTMLInputElement;
  assert.equal(keyInput.type, 'password', 'the key field is a password box');
  assert.equal(keyInput.value, '', 'no stored secret value is ever drawn into the form');
  assert.ok(view.getByTestId('codebuddy-model-key-state').textContent?.includes('codebuddyModels.keyStored'));

  // The tolerant-read warning is shown rather than hidden.
  assert.ok(view.getByText(READING.warnings[0]!));
});

test('rows can be added, edited and deleted', async () => {
  const view = renderModels();
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-panel')));

  fireEvent.click(view.getByTestId('codebuddy-models-add'));
  assert.deepEqual(rowIds(view.container), ['v41flash', '']);
  assert.ok(view.getAllByText('codebuddyModels.newModel').length >= 1);

  const fields = view.container.querySelectorAll('[data-codebuddy-model-field="id"]');
  fireEvent.change(fields[1]!, { target: { value: 'glm-5.4' } });
  assert.deepEqual(rowIds(view.container), ['v41flash', 'glm-5.4']);

  fireEvent.click(view.getAllByTestId('codebuddy-model-remove')[1]!);
  assert.deepEqual(rowIds(view.container), ['v41flash']);

  // Editing the existing row's name is reflected in the draft the save will send.
  fireEvent.change(view.container.querySelector('[data-codebuddy-model-field="name"]')!, {
    target: { value: 'v4.1 flash (renamed)' },
  });
  assert.equal(fieldValue(view, 'name'), 'v4.1 flash (renamed)');
});

test('a save is a full replacement carrying the reading version, and a blank key is omitted', async () => {
  const view = renderModels();
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-panel')));

  fireEvent.click(view.getByTestId('codebuddy-models-save'));
  await waitFor(() => assert.equal(saveBodies.length, 1));

  const payload = saveBodies[0]!;
  assert.equal(payload.expectedVersion, 'version-1', 'the save proves which file it was based on');
  assert.deepEqual(payload.models, [
    {
      id: 'v41flash',
      name: 'v4.1 flash',
      vendor: 'local',
      url: 'http://127.0.0.1:26510/v1/chat/completions',
      maxInputTokens: 128000,
      supportsToolCall: true,
      supportsImages: false,
      supportsReasoning: false,
      // No `apiKey`: leaving the field blank keeps the stored secret.
    },
  ]);
  await waitFor(() => assert.equal(view.getByTestId('codebuddy-models-version').textContent, 'version-2'));
});

test('a stale save (409) is a visible conflict and the draft survives', async () => {
  saveResponder = () => failure(409, 'VERSION_CONFLICT', 'The file changed since it was read.');
  const view = renderModels();
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-panel')));

  fireEvent.click(view.getByTestId('codebuddy-models-save'));
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-conflict')));

  assert.ok(view.getByTestId('codebuddy-models-conflict').textContent?.includes('codebuddyModels.conflict'));
  assert.equal(saveBodies.length, 1);
  assert.equal(saveBodies[0]!.expectedVersion, 'version-1');
  assert.deepEqual(rowIds(view.container), ['v41flash'], 'the draft is kept, never replaced by the file that won');
  assert.equal(view.getByTestId('codebuddy-models-version').textContent, 'version-1', 'the old reading stays until a reload');
});

test('the connection test names only the saved id and shows the billable sentence', async () => {
  const view = renderModels();
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-panel')));

  fireEvent.click(view.getByTestId('codebuddy-model-test'));
  await waitFor(() => assert.equal(testBodies.length, 1));

  assert.deepEqual(testBodies[0], { id: 'v41flash' }, 'no url or key travels from the browser');
  await waitFor(() => assert.ok(view.getByTestId('codebuddy-models-probe')));
  const probe = view.getByTestId('codebuddy-models-probe').textContent ?? '';
  assert.match(probe, /may bill it/);
  assert.match(probe, /HTTP 200/);
});

test('the panel is chosen by the descriptor row, not by a provider id', async () => {
  PROVIDER_DESCRIPTORS.codebuddy = { ...PROVIDER_DESCRIPTORS.codebuddy, modelConfigKind: 'none' };
  const view = renderModels();
  // The outer section is drawn synchronously from the descriptor table, so its absence is a
  // real answer: a provider whose row declares `none` draws no panel.
  assert.equal(view.queryByTestId('codebuddy-models-panel'), null);
  await waitFor(() => assert.ok(apiMocks.models.mock.calls.length > 0));
});

test('both shipped locales carry the panel name and the same key set', () => {
  const root = path.resolve(process.cwd(), 'src/modules/i18n/locales');
  const en = JSON.parse(readFileSync(path.join(root, 'en/settings.json'), 'utf8')) as Record<string, Record<string, unknown>>;
  const zh = JSON.parse(readFileSync(path.join(root, 'zh-CN/settings.json'), 'utf8')) as Record<string, Record<string, unknown>>;
  assert.equal(en.codebuddyModels!.title, 'CodeBuddy models.json');
  assert.equal(zh.codebuddyModels!.title, 'CodeBuddy models.json');
  assert.deepEqual(
    Object.keys(en.codebuddyModels!).sort(),
    Object.keys(zh.codebuddyModels!).sort(),
    'a half-translated panel would render raw keys to that language',
  );
});
