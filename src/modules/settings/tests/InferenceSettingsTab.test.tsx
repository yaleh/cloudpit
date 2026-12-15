import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import InferenceSettingsTab from '@/modules/settings/tabs/InferenceSettingsTab';
import type {
  InferenceProfileReading,
  InferenceSettingsReading,
} from '@/modules/settings/hooks/useInferenceProfiles';
import type { TaskHistoryFeatureReading } from '@/modules/settings/hooks/useTaskHistoryFeatureSettings';
import type * as SharedApi from '@/shared/api';

/**
 * Settings → Inference: the shared inference document's first-class panel.
 *
 * THE HTTP SEAM IS STUBBED, THE ENVELOPE IS REAL. `authenticatedFetch` is replaced; `readApiJson`
 * stays the production one, so a 409 travels through the same parsing a real revision conflict
 * does. The cases assert what the panel DID: the initial draft is a review (no PUT), Save carries
 * `expectedRevision`, a stale save conflicts and reloads, field errors land on the field the
 * server named, and a secret value never reaches the DOM or a save body that did not type one.
 */

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApi>();
  return {
    ...actual,
    authenticatedFetch: fetchMock,
    // `readApiJson` stays real so error envelopes behave as production.
  };
});

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useTranslation: () => ({ t: (key: string) => key }),
}));

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function profile(id: string, overrides: Partial<InferenceProfileReading> = {}): InferenceProfileReading {
  return {
    id,
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:8080/v1',
    model: `fixture:${id}`,
    authScheme: '',
    apiKeyFile: '~/.config/cloudpit/gateway.key',
    apiKeyVar: '',
    timeoutMs: 120000,
    maxOutputTokens: 4000,
    temperature: 0.2,
    budget: { callsPerMinute: 30, callsPerDay: 3000, maxOutputTokensPerRun: 200000 },
    capabilities: { structuredOutput: 'json-schema', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
    credential: { set: true, masked: '••••••' },
    ...overrides,
  };
}

function reading(overrides: Partial<InferenceSettingsReading> = {}): InferenceSettingsReading {
  return { source: 'file', revision: 'rev-1', profiles: [profile('default'), profile('task-history')], warnings: [], legacy: null, ...overrides };
}

/** The server-level task-history feature block the section reads beside the profiles. */
function featureReading(overrides: Partial<TaskHistoryFeatureReading> = {}): TaskHistoryFeatureReading {
  return {
    revision: 'feature-rev-1',
    source: 'defaults',
    settings: { profileId: 'task-history', batchSize: 4, maxSectionChars: 4000, overrides: {} },
    envConfigured: false,
    problem: null,
    project: null,
    ...overrides,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function install(...answers: Array<(call: Call) => Response | undefined>): Call[] {
  const calls: Call[] = [];
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null,
    };
    calls.push(call);
    for (const candidate of answers) {
      const answer = candidate(call);
      if (answer !== undefined) return answer;
    }
    // The task-history feature block has its own route. Answer it after the caller's own
    // candidates (so a case can override it), but before failing: its GET/PUT must never
    // reach the inference-document predicates above.
    if (call.url.includes('/api/settings/inference/task-history')) {
      return json(featureReading(call.method === 'PUT' ? { revision: 'feature-rev-2' } : {}));
    }
    throw new Error(`unexpected request ${call.method} ${call.url}`);
  });
  return calls;
}

beforeEach(() => {
  fetchMock.mockReset();
});

test('an absent document is an empty state with both creations, and Save is the only writer', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading({ source: 'none', revision: 'missing', profiles: [] })) : undefined,
    (call) => call.url.endsWith('/initial-draft') && call.body?.source === 'defaults'
      ? json({ source: 'defaults', profiles: [profile('default', { credential: { set: false, masked: '••••••' } }), profile('task-history', { credential: { set: false, masked: '••••••' } })], warnings: [] })
      : undefined,
    (call) => call.method === 'PUT' ? json(reading({ revision: 'rev-2' })) : undefined,
  );
  const view = render(<InferenceSettingsTab />);

  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-empty]')));
  const root = view.container.querySelector('[data-inference-settings]') as HTMLElement;
  assert.equal(root.getAttribute('data-inference-source'), 'none');
  assert.equal(root.getAttribute('data-inference-status'), 'unconfigured');
  assert.equal(view.container.querySelector('[data-inference-revision-badge]')?.textContent, 'missing');
  assert.equal(view.getByText('inference.empty.defaultsAction') !== null, true);

  fireEvent.click(view.container.querySelector('[data-inference-setup-defaults]') as HTMLElement);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-editor]').length, 2));
  assert.equal(calls.some((call) => call.method === 'PUT'), false, 'the review writes nothing');

  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')));
  const put = calls.find((call) => call.method === 'PUT');
  assert.ok(put !== undefined);
  assert.equal(put.body?.expectedRevision, 'missing');
  const profiles = (put.body?.profiles ?? []) as Array<{ id: string }>;
  assert.deepEqual(profiles.map((entry) => entry.id), ['default', 'task-history']);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 2));
});

test('a legacy gateway is imported into an editable review, nothing written until Save', async () => {
  const legacy = { present: true, complete: true, problems: [], profile: profile('default') };
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading({ source: 'legacy', revision: 'missing', profiles: [], legacy })) : undefined,
    (call) => call.url.endsWith('/initial-draft') && call.body?.source === 'legacy'
      ? json({ source: 'legacy', profiles: [profile('default')], warnings: [] })
      : undefined,
    (call) => call.method === 'PUT' ? json(reading({ revision: 'rev-legacy' })) : undefined,
  );
  const view = render(<InferenceSettingsTab />);

  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-import-legacy]')));
  assert.ok(view.container.querySelector('[data-inference-legacy-in-effect]'), 'the legacy source is explained');
  fireEvent.click(view.container.querySelector('[data-inference-import-legacy]') as HTMLElement);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-editor]').length, 1));
  assert.equal(calls.some((call) => call.method === 'PUT'), false);

  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.equal(calls.filter((call) => call.method === 'PUT').length, 1));
});

test('the list names status, protocol/model, budget and the feature that uses each profile', async () => {
  install((call) => call.method === 'GET' && !call.url.includes('task-history')
    ? json(reading({ profiles: [profile('default'), profile('task-history', { credential: { set: false, masked: '••••••' } })] }))
    : undefined);
  const view = render(<InferenceSettingsTab />);

  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 2));
  const rows = [...view.container.querySelectorAll('[data-inference-profile]')] as HTMLElement[];
  const byId = new Map(rows.map((row) => [row.getAttribute('data-profile-id'), row]));
  assert.equal(byId.get('default')?.getAttribute('data-profile-status'), 'ready');
  assert.equal(byId.get('default')?.getAttribute('data-profile-used-by'), 'reply-suggestions');
  assert.equal(byId.get('task-history')?.getAttribute('data-profile-status'), 'missing-key');
  assert.equal(byId.get('task-history')?.getAttribute('data-profile-used-by'), 'task-history-report');
  assert.match(byId.get('default')?.textContent ?? '', /inference\.list\.budget/);
  assert.equal(JSON.stringify(byId.get('default')?.textContent).includes('~/.config'), false, 'no settings path is rendered');
});

test('editing, deleting and saving use the revision; a used profile needs an explicit confirmation', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading()) : undefined,
    (call) => call.method === 'PUT' ? json(reading({ revision: 'rev-2', profiles: [profile('task-history', { model: 'edited-model' })] })) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 2));

  fireEvent.click(view.container.querySelector('[data-inference-edit="default"]') as HTMLElement);
  const modelInput = view.container.querySelector('[data-inference-editor="default"] [data-inference-field="model"]') as HTMLInputElement;
  fireEvent.change(modelInput, { target: { value: 'edited-model' } });

  // A profile a feature requires asks first, even though an unused one is removed directly.
  fireEvent.click(view.container.querySelector('[data-inference-delete="default"]') as HTMLElement);
  assert.ok(view.container.querySelector('[data-inference-delete-confirm="default"]'));
  fireEvent.click(view.container.querySelector('[data-inference-delete-cancel]') as HTMLElement);
  assert.equal(view.container.querySelector('[data-inference-profile="default"]') !== null, true);

  fireEvent.click(view.container.querySelector('[data-inference-delete="default"]') as HTMLElement);
  fireEvent.click(view.container.querySelector('[data-inference-delete-confirm-button="default"]') as HTMLElement);
  assert.equal(view.container.querySelector('[data-inference-profile="default"]'), null);

  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')));
  const put = calls.find((call) => call.method === 'PUT');
  assert.ok(put !== undefined);
  assert.equal(put.body?.expectedRevision, 'rev-1');
  const profiles = (put.body?.profiles ?? []) as Array<{ id: string }>;
  assert.deepEqual(profiles.map((entry) => entry.id), ['task-history']);
});

test('local validation and a server conflict are both drawn; a conflict reloads instead of overwriting', async () => {
  let getCount = 0;
  const calls = install(
    (call) => {
      if (call.method !== 'GET' || call.url.includes('task-history')) return undefined;
      getCount += 1;
      return json(reading({ revision: `rev-${getCount}` }));
    },
    (call) => call.method === 'PUT'
      ? json({ success: false, error: { code: 'REVISION_CONFLICT', message: 'the inference settings changed since they were read; reload and save again' } }, 409)
      : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 2));

  fireEvent.click(view.container.querySelector('[data-inference-edit="default"]') as HTMLElement);
  const baseUrl = view.container.querySelector('[data-inference-editor="default"] [data-inference-field="baseUrl"]') as HTMLInputElement;
  fireEvent.change(baseUrl, { target: { value: '' } });
  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-field-error="baseUrl"]')));
  assert.equal(calls.some((call) => call.method === 'PUT'), false, 'invalid fields never reach the server');

  fireEvent.change(baseUrl, { target: { value: 'http://127.0.0.1:9000/v1' } });
  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-conflict]')));
  await waitFor(() => assert.equal(getCount, 2));
  const root = view.container.querySelector('[data-inference-settings]') as HTMLElement;
  assert.equal(root.getAttribute('data-inference-revision'), 'rev-2');
});

test('a server profile-invalid refusal lands on the field it names', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading({ profiles: [profile('default')] })) : undefined,
    (call) => call.method === 'PUT' ? json({
      success: false,
      error: { code: 'profile-invalid', message: 'inference profile default has an invalid budget.callsPerMinute' },
    }, 400) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 1));
  fireEvent.click(view.container.querySelector('[data-inference-edit="default"]') as HTMLElement);
  const model = view.container.querySelector('[data-inference-editor="default"] [data-inference-field="model"]') as HTMLInputElement;
  fireEvent.change(model, { target: { value: 'fixture:server-refused' } });
  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);

  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-field-error="budget.callsPerMinute"]')));
  const field = view.container.querySelector('[data-inference-field="budget.callsPerMinute"]') as HTMLInputElement;
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.match(view.container.querySelector('[data-inference-save-error]')?.textContent ?? '', /profile-invalid/);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1);
});

test('the one-call Test probes the draft, states its cost, and never saves', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading({ profiles: [profile('default')] })) : undefined,
    (call) => call.url.endsWith('/test') ? json({
      ok: true,
      profileId: 'default',
      protocol: 'openai',
      model: 'fixture:default',
      latencyMs: 12,
      stopReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 2 },
      text: 'OK',
    }) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 1));
  fireEvent.click(view.container.querySelector('[data-inference-edit="default"]') as HTMLElement);

  assert.match(view.container.querySelector('[data-inference-test-cost]')?.textContent ?? '', /inference\.editor\.testCost/);
  fireEvent.click(view.container.querySelector('[data-inference-test]') as HTMLElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-test-result="ok"]')));
  assert.match(view.container.querySelector('[data-inference-test-result="ok"]')?.textContent ?? '', /inference\.editor\.testOk/);

  const probe = calls.find((call) => call.url.endsWith('/test'));
  assert.ok(probe !== undefined);
  const probeProfile = (probe.body?.profile ?? {}) as { id?: string };
  assert.equal(probeProfile.id, 'default');
  assert.equal(calls.some((call) => call.method === 'PUT'), false, 'a test never writes the document');
});

test('a secret is write-only: a stored secret is never rendered and a blank field never travels', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading({ profiles: [profile('default')] })) : undefined,
    (call) => call.method === 'PUT' ? json(reading({ revision: 'rev-2', profiles: [profile('default')] })) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-profile]').length, 1));

  fireEvent.click(view.container.querySelector('[data-inference-edit="default"]') as HTMLElement);
  const secret = view.container.querySelector('[data-inference-field="secret"]') as HTMLInputElement;
  assert.equal(secret.value, '', 'the write-only input starts blank');
  assert.equal(view.container.textContent?.includes('••••••'), false, 'the mask is a reading, not a rendered value');
  assert.equal(view.container.textContent?.includes('~/.config/cloudpit/gateway.key'), false);

  // A valid edit marks the page dirty; the blank secret must still be omitted from the save.
  const model = view.container.querySelector('[data-inference-editor="default"] [data-inference-field="model"]') as HTMLInputElement;
  fireEvent.change(model, { target: { value: 'fixture:edited' } });
  fireEvent.click(view.container.querySelector('[data-inference-save]') as HTMLElement);
  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')));
  const put = calls.find((call) => call.method === 'PUT');
  assert.ok(put !== undefined);
  const sent = ((put.body?.profiles ?? []) as Array<Record<string, unknown>>)[0];
  assert.equal(sent?.secret, undefined, 'a blank secret keeps the stored key and is omitted');
  assert.equal(JSON.stringify(sent).includes('••••••'), false);
});

test('the task-history block edits the server-level file, names a project override, and saves under its own revision', async () => {
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading()) : undefined,
    (call) => call.url.includes('/api/settings/inference/task-history') && call.method === 'GET'
      ? json(featureReading({
        source: 'server',
        revision: 'feature-rev-7',
        settings: { profileId: 'task-history', batchSize: 4, maxSectionChars: 4000, overrides: {} },
        project: {
          projectId: 'p-1', projectPath: '/repo/project', overridePresent: true,
          effectiveSource: 'project', effective: { profileId: 'task-history', batchSize: 9, maxSectionChars: 4000, overrides: {} },
          problem: null,
        },
      }))
      : undefined,
  );
  const view = render(<InferenceSettingsTab projectId="p-1" />);
  await waitFor(() => assert.ok(view.container.querySelector('[data-task-history-feature]')));
  const feature = view.container.querySelector('[data-task-history-feature]') as HTMLElement;

  // The project override is NAMED and the effective reading is the project's, not the editable one.
  const override = view.container.querySelector('[data-task-history-project-override]') as HTMLElement;
  assert.equal(override.getAttribute('data-task-history-project-path'), '/repo/project');
  assert.match(override.textContent ?? '', /inference\.taskHistory\.projectOverride/);
  assert.equal(feature.getAttribute('data-task-history-source'), 'server');
  assert.equal(view.container.querySelector('[data-task-history-revision-badge]')?.textContent, 'feature-rev-7');
  const effective = view.container.querySelector('[data-task-history-effective]') as HTMLElement;
  assert.equal(effective.getAttribute('data-task-history-effective-source'), 'project');
  assert.equal(effective.getAttribute('data-task-history-effective-batch'), '9');

  const batchSize = view.container.querySelector('[data-task-history-field="batchSize"]') as HTMLInputElement;
  assert.equal(batchSize.value, '4', 'the form edits the server-level block, not the override');
  fireEvent.change(batchSize, { target: { value: '7' } });
  fireEvent.click(view.container.querySelector('[data-task-history-save]') as HTMLElement);

  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT' && call.url.includes('task-history'))));
  const put = calls.find((call) => call.method === 'PUT' && call.url.includes('task-history'));
  assert.ok(put !== undefined);
  assert.equal(put.body?.expectedRevision, 'feature-rev-7');
  assert.equal(put.body?.batchSize, 7);
  assert.equal(put.body?.profile, 'task-history');
  assert.equal(put.url.includes('projectId=p-1'), true, 'the project context travels for the override warning');
});

test('a stale task-history save is a readable conflict and the latest reading is reloaded', async () => {
  let featureGets = 0;
  const calls = install(
    (call) => call.method === 'GET' && !call.url.includes('task-history') ? json(reading()) : undefined,
    (call) => {
      if (!call.url.includes('/api/settings/inference/task-history')) return undefined;
      if (call.method === 'GET') {
        featureGets += 1;
        return json(featureReading({ source: 'server', revision: `feature-rev-${featureGets}` }));
      }
      return json({ success: false, error: { code: 'REVISION_CONFLICT', message: 'the task-history feature settings changed' } }, 409);
    },
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelector('[data-task-history-revision-badge]')?.textContent, 'feature-rev-1'));

  fireEvent.change(view.container.querySelector('[data-task-history-field="batchSize"]') as HTMLElement, { target: { value: '6' } });
  fireEvent.click(view.container.querySelector('[data-task-history-save]') as HTMLElement);

  await waitFor(() => assert.ok(view.container.querySelector('[data-task-history-conflict]')));
  await waitFor(() => assert.equal(view.container.querySelector('[data-task-history-revision-badge]')?.textContent, 'feature-rev-2'));
  assert.equal(featureGets, 2, 'the stale editor reloads instead of overwriting');
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1, 'only the refused save was sent');
});

test('every key the panel reads is localized in English and Simplified Chinese', () => {
  const localesDir = resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales');
  const load = (locale: string): Record<string, unknown> => JSON.parse(
    readFileSync(resolve(localesDir, locale, 'settings.json'), 'utf8'),
  ) as Record<string, unknown>;
  const flatten = (value: unknown, prefix: string, out: string[]): string[] => {
    if (typeof value === 'string') { out.push(prefix); return out; }
    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) flatten(child, prefix === '' ? key : `${prefix}.${key}`, out);
    }
    return out;
  };
  const english = load('en');
  const chinese = load('zh-CN');
  assert.equal(typeof (english.mainTabs as Record<string, unknown>)?.inference, 'string', 'mainTabs.inference is declared');
  assert.equal(typeof (chinese.mainTabs as Record<string, unknown>)?.inference, 'string', 'zh-CN mainTabs.inference is declared');
  const englishKeys = flatten(english.inference, '', []).sort();
  const chineseKeys = flatten(chinese.inference, '', []).sort();
  // Literal anchors keep a locale from dropping a key while both files agree.
  for (const required of [
    'title', 'description', 'source.none', 'status.unconfigured', 'empty.defaultsAction',
    'empty.legacyAction', 'list.usedBy', 'list.deleteUsedWarning', 'editor.secretLabel',
    'editor.testCost', 'editor.fieldInvalid', 'features.task-history-report',
  ]) {
    assert.ok(englishKeys.includes(required), `en.inference.${required} exists`);
    assert.ok(chineseKeys.includes(required), `zh-CN.inference.${required} exists`);
  }
  assert.deepEqual(chineseKeys, englishKeys, 'zh-CN carries the same inference key set as en');
});
