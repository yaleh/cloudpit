import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import InferenceSettingsTab from '@/modules/settings/tabs/InferenceSettingsTab';
import type {
  InferenceProfileSettings,
  InferenceSettingsReading,
} from '@/modules/settings/hooks/inference/inferenceProfileModel';
import type * as SharedApi from '@/shared/api';

/**
 * Settings → Inference: exactly three cards over the one v2 document.
 *
 * THE HTTP SEAM IS STUBBED, THE ENVELOPE IS REAL. `authenticatedFetch` is replaced; `readApiJson`
 * stays the production one, so a 409 travels through the same parsing a real revision conflict
 * does. The cases assert what the panel DID: three cards and no profile CRUD; the empty state
 * creates the document on Save and never before; the token is write-only; both profile cards
 * save the same document with the revision it was read at; a stale save conflicts and reloads;
 * Test connection is one call that never writes; the deep link focuses the task-history card.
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
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (
    options === undefined ? key : `${key}:${JSON.stringify(options)}`
  ) }),
}));

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function profile(overrides: Partial<InferenceProfileSettings> = {}): InferenceProfileSettings {
  return {
    model: 'fixture:model',
    timeoutMs: 5000,
    maxOutputTokens: 2000,
    temperature: 0.3,
    budget: { callsPerMinute: 30, callsPerDay: 3000 },
    ...overrides,
  };
}

function reading(overrides: Partial<InferenceSettingsReading> = {}): InferenceSettingsReading {
  return {
    revision: 'rev-1',
    provider: { protocol: 'openai', baseUrl: 'http://127.0.0.1:8080/v1' },
    profiles: {
      default: profile(),
      'task-history': profile({
        timeoutMs: 300000,
        maxOutputTokens: 8000,
        temperature: 0.2,
        batchSize: 4,
        maxSectionChars: 4000,
        budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
      }),
    },
    tokenSet: true,
    warnings: [],
    ...overrides,
  };
}

function emptyReading(): InferenceSettingsReading {
  return reading({ revision: 'missing', tokenSet: false, warnings: ['no access token is configured'] });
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
    throw new Error(`unexpected request ${call.method} ${call.url}`);
  });
  return calls;
}

function field(container: HTMLElement, id: string): HTMLInputElement {
  return container.querySelector(`[data-inference-field="${id}"]`) as HTMLInputElement;
}

function saveButton(container: HTMLElement, card: string): HTMLElement {
  return container.querySelector(`[data-inference-save="${card}"]`) as HTMLElement;
}

beforeEach(() => {
  fetchMock.mockReset();
  window.sessionStorage.clear();
});

test('renders exactly the three cards, with no profile list, import, legacy or key-path field', async () => {
  install((call) => call.method === 'GET' ? json(emptyReading()) : undefined);
  const view = render(<InferenceSettingsTab />);

  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));
  const cards = [...view.container.querySelectorAll('[data-inference-card]')] as HTMLElement[];
  assert.deepEqual(cards.map((card) => card.getAttribute('data-inference-card')), [
    'provider', 'reply-suggestions', 'task-history',
  ]);
  const root = view.container.querySelector('[data-inference-settings]') as HTMLElement;
  assert.equal(root.getAttribute('data-inference-source'), 'none');
  assert.equal(root.getAttribute('data-inference-status'), 'unconfigured');
  assert.equal(view.container.querySelector('[data-inference-revision-badge]')?.textContent, 'missing');

  const text = view.container.textContent ?? '';
  assert.equal(/Import from reply-suggestions|legacy gateway|Add profile|Delete profile|raw JSON/i.test(text), false);
  assert.equal(/key file|environment variable|apiKeyFile|apiKeyVar/i.test(text), false);
  for (const removed of ['data-inference-add', 'data-inference-profile', 'data-inference-setup-defaults', 'data-inference-editor']) {
    assert.equal(view.container.querySelector(`[${removed}]`), null, `${removed} is gone`);
  }
});

test('the empty state is usable: token plus both models save into the new document', async () => {
  const next = reading({ revision: 'rev-2', tokenSet: true });
  const calls = install(
    (call) => call.method === 'GET' ? json(emptyReading()) : undefined,
    (call) => call.method === 'PUT' ? json(next) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));
  assert.equal(calls.some((call) => call.method === 'PUT'), false, 'opening the tab writes nothing');

  fireEvent.change(field(view.container, 'baseUrl'), { target: { value: 'http://127.0.0.1:9000/v1' } });
  fireEvent.change(field(view.container, 'protocol'), { target: { value: 'openai' } });
  fireEvent.change(field(view.container, 'token'), { target: { value: 'secret-token-xyz' } });
  fireEvent.change(field(view.container, 'default.model'), { target: { value: 'fixture:reply' } });
  fireEvent.change(field(view.container, 'task-history.model'), { target: { value: 'fixture:report' } });
  fireEvent.click(saveButton(view.container, 'provider'));

  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')));
  const put = calls.find((call) => call.method === 'PUT');
  assert.ok(put !== undefined);
  assert.equal(put.body?.expectedRevision, 'missing');
  assert.deepEqual(put.body?.provider, { protocol: 'openai', baseUrl: 'http://127.0.0.1:9000/v1' });
  assert.equal(put.body?.token, 'secret-token-xyz');
  const profiles = put.body?.profiles as Record<string, Record<string, unknown>>;
  assert.equal(profiles.default?.model, 'fixture:reply');
  assert.equal(profiles['task-history']?.model, 'fixture:report');
  assert.equal(profiles.default?.batchSize, undefined, 'the batch plan belongs to task-history only');

  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-token-replace]')));
  assert.equal(view.container.textContent?.includes('secret-token-xyz'), false, 'the token is never rendered');
  assert.equal(view.container.querySelector('[data-inference-field="token"]'), null);
});

test('both profile cards save the same document with the revision the reading carried', async () => {
  const calls = install(
    (call) => call.method === 'GET' ? json(reading({ revision: 'rev-7' })) : undefined,
    (call) => call.method === 'PUT' ? json(reading({ revision: 'rev-8' })) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));

  fireEvent.change(field(view.container, 'default.model'), { target: { value: 'fixture:reply-v2' } });
  fireEvent.change(field(view.container, 'task-history.batchSize'), { target: { value: '7' } });
  fireEvent.change(field(view.container, 'task-history.maxOutputTokensPerRun'), { target: { value: '12345' } });
  fireEvent.click(saveButton(view.container, 'task-history'));

  await waitFor(() => assert.ok(calls.some((call) => call.method === 'PUT')));
  const put = calls.find((call) => call.method === 'PUT');
  assert.ok(put !== undefined);
  assert.equal(put.body?.expectedRevision, 'rev-7');
  assert.equal(put.body?.token, undefined, 'a blank token never travels');
  const profiles = put.body?.profiles as Record<string, Record<string, unknown>>;
  assert.equal(profiles.default?.model, 'fixture:reply-v2');
  assert.equal(profiles['task-history']?.batchSize, 7);
  assert.deepEqual(profiles['task-history']?.budget, {
    callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 12345,
  });
  await waitFor(() => assert.equal(
    (view.container.querySelector('[data-inference-settings]') as HTMLElement).getAttribute('data-inference-revision'),
    'rev-8',
  ));
});

test('a stale save is a readable conflict and reloads the latest reading', async () => {
  let gets = 0;
  const calls = install(
    (call) => {
      if (call.method !== 'GET') return undefined;
      gets += 1;
      return json(gets === 1
        ? reading({ revision: 'rev-1' })
        : reading({ revision: 'rev-2', provider: { protocol: 'anthropic', baseUrl: 'http://127.0.0.1:26510/' } }));
    },
    (call) => call.method === 'PUT'
      ? json({ success: false, error: { code: 'REVISION_CONFLICT', message: 'the inference settings changed since they were read' } }, 409)
      : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));

  fireEvent.change(field(view.container, 'baseUrl'), { target: { value: 'http://127.0.0.1:9999/v1' } });
  fireEvent.click(saveButton(view.container, 'provider'));

  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-conflict]')));
  await waitFor(() => assert.equal(gets, 2));
  const root = view.container.querySelector('[data-inference-settings]') as HTMLElement;
  assert.equal(root.getAttribute('data-inference-revision'), 'rev-2');
  assert.equal(field(view.container, 'baseUrl').value, 'http://127.0.0.1:26510/', 'the latest reading replaced the stale draft');
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 1, 'only the refused save was sent');
});

test('field-level validation stops an invalid save before any request', async () => {
  const calls = install((call) => call.method === 'GET' ? json(reading()) : undefined);
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));

  fireEvent.change(field(view.container, 'default.model'), { target: { value: '' } });
  fireEvent.click(saveButton(view.container, 'reply-suggestions'));
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-field-error="default.model"]')));
  assert.equal(calls.some((call) => call.method === 'PUT'), false);
});

test('Test connection performs one completion, shows model/latency or a typed failure, and never saves', async () => {
  const calls = install(
    (call) => call.method === 'GET' ? json(reading()) : undefined,
    (call) => call.url.endsWith('/api/settings/inference/test') ? json({
      ok: true,
      profileId: 'default',
      protocol: 'openai',
      model: 'fixture:probe-model',
      latencyMs: 42,
      stopReason: 'stop',
      usage: { inputTokens: 8, outputTokens: 1 },
      text: 'OK',
    }) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));

  fireEvent.click(view.container.querySelector('[data-inference-test="provider"]') as HTMLElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-test-result="ok"]')));
  const result = view.container.querySelector('[data-inference-test-result="ok"]')?.textContent ?? '';
  assert.match(result, /fixture:probe-model/);
  assert.match(result, /42/);
  const probe = calls.find((call) => call.url.endsWith('/api/settings/inference/test'));
  assert.ok(probe !== undefined);
  assert.deepEqual(probe.body, { profileId: 'default' });
  assert.equal(calls.some((call) => call.method === 'PUT'), false, 'a test never writes the document');
});

test('a typed test failure is drawn without a settings path', async () => {
  install(
    (call) => call.method === 'GET' ? json(reading()) : undefined,
    (call) => call.url.endsWith('/api/settings/inference/test') ? json({
      ok: false, profileId: 'default', latencyMs: 5, code: 'upstream-http', message: 'the upstream call failed (HTTP 500)',
    }) : undefined,
  );
  const view = render(<InferenceSettingsTab />);
  await waitFor(() => assert.equal(view.container.querySelectorAll('[data-inference-card]').length, 3));
  fireEvent.click(view.container.querySelector('[data-inference-test="provider"]') as HTMLElement);
  await waitFor(() => assert.ok(view.container.querySelector('[data-inference-test-result="failed"]')));
  const text = view.container.querySelector('[data-inference-test-result="failed"]')?.textContent ?? '';
  assert.match(text, /upstream-http/);
  assert.equal(/\.config\/cloudpit|inference\.settings\.json/.test(text), false);
});

test('the report panel deep link focuses the Task history report card', async () => {
  window.sessionStorage.setItem('cloudpit.inference.focus-profile', 'task-history');
  install((call) => call.method === 'GET' ? json(emptyReading()) : undefined);
  const view = render(<InferenceSettingsTab />);

  await waitFor(() => assert.equal(
    view.container.querySelector('[data-inference-card="task-history"]')?.getAttribute('data-inference-focused'),
    'true',
  ));
  assert.equal(
    view.container.querySelector('[data-inference-card="provider"]')?.getAttribute('data-inference-focused'),
    'false',
  );
  assert.equal(window.sessionStorage.getItem('cloudpit.inference.focus-profile'), null, 'the intent is one-shot');
});

test('every key the three cards read is localized in English and Simplified Chinese', () => {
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
  for (const required of [
    'title', 'description', 'status.unconfigured', 'status.configured', 'fieldInvalid',
    'provider.title', 'provider.protocolLabel', 'provider.baseUrlLabel', 'provider.tokenLabel',
    'provider.tokenSaved', 'provider.replace', 'provider.test', 'provider.testOk', 'provider.testFailed',
    'replySuggestions.title', 'taskHistory.title', 'taskHistory.batchSizeLabel',
    'taskHistory.maxSectionCharsLabel', 'maxOutputTokensPerRunLabel',
  ]) {
    assert.ok(englishKeys.includes(required), `en.inference.${required} exists`);
    assert.ok(chineseKeys.includes(required), `zh-CN.inference.${required} exists`);
  }
  assert.deepEqual(chineseKeys, englishKeys, 'zh-CN carries the same inference key set as en');
});
