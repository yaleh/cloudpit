import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import DshProfileSettingsContent from '@/modules/settings/tabs/agents-settings/sections/content/DshProfileSettingsContent';
import type * as SharedApi from '@/shared/api';

const apiMocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApi>();
  return { ...actual, authenticatedFetch: apiMocks.fetch };
});

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const KEY_SENTINEL = 'sk-ui-private-sentinel';
const reading = {
  profile: {
    endpoint: { kind: 'official' as const, baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-flash' },
    credentialRef: 'secret-test.key',
  },
  revision: 'revision-1',
  credential: { set: true, masked: '••••••' },
  path: '/tmp/cloudpit/dsh.settings.json',
  warnings: [],
};

const response = (data: unknown, status = 200) => Promise.resolve(new Response(
  JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } },
));

beforeEach(() => apiMocks.fetch.mockReset());

test('renders a blank write-only key, both endpoint modes, and service-instance boundary', async () => {
  apiMocks.fetch.mockImplementation(async () => response(reading));
  const { container, getByLabelText, getByText } = render(<DshProfileSettingsContent />);
  await waitFor(() => assert.ok(container.querySelector('[data-dsh-profile-status="ready"]')));
  const secret = getByLabelText('dshProfile.apiKey') as HTMLInputElement;
  assert.equal(secret.type, 'password');
  assert.equal(secret.value, '');
  assert.ok(getByText('dshProfile.credentialStored'));
  assert.ok(getByText('dshProfile.serviceScopeWarning'));
  assert.ok(getByText('dshProfile.nextHostNotice'));
  assert.equal(container.textContent?.includes(KEY_SENTINEL), false);
  const mode = getByLabelText('dshProfile.endpointMode') as HTMLSelectElement;
  assert.deepEqual(Array.from(mode.options).map((option) => option.value), ['official', 'litellm']);
});

test('LiteLLM save sends the edited model and URL, clears the key field and never reads a key back', async () => {
  apiMocks.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') return response(reading);
    return response({ ...reading, revision: 'revision-2', profile: {
      endpoint: { kind: 'litellm', baseURL: 'https://proxy.example/v1', model: 'team-model' },
      credentialRef: 'secret-test.key',
    } });
  });
  const { container, getByLabelText, getByRole } = render(<DshProfileSettingsContent />);
  await waitFor(() => assert.ok(container.querySelector('[data-dsh-profile-status="ready"]')));
  fireEvent.change(getByLabelText('dshProfile.endpointMode'), { target: { value: 'litellm' } });
  fireEvent.change(getByLabelText('dshProfile.baseURL'), { target: { value: 'https://proxy.example/v1' } });
  fireEvent.change(getByLabelText('dshProfile.model'), { target: { value: 'team-model' } });
  fireEvent.change(getByLabelText('dshProfile.apiKey'), { target: { value: KEY_SENTINEL } });
  fireEvent.click(getByRole('button', { name: 'dshProfile.save' }));
  await waitFor(() => assert.equal(apiMocks.fetch.mock.calls.length, 2));
  const [, request] = apiMocks.fetch.mock.calls[1] as [string, RequestInit];
  const body = JSON.parse(String(request.body));
  assert.equal(body.expectedRevision, 'revision-1');
  assert.deepEqual(body.profile.endpoint, { kind: 'litellm', baseURL: 'https://proxy.example/v1', model: 'team-model' });
  assert.equal(body.apiKey, KEY_SENTINEL);
  await waitFor(() => assert.equal((getByLabelText('dshProfile.apiKey') as HTMLInputElement).value, ''));
  assert.equal(container.textContent?.includes(KEY_SENTINEL), false);
});

test('blank-key save preserves the stored secret and explicit remove sends only the removal action', async () => {
  apiMocks.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') return response(reading);
    const body = JSON.parse(String(init.body));
    return response({
      ...reading,
      revision: 'revision-2',
      credential: { set: body.removeCredential !== true, masked: '••••••' },
      profile: { ...reading.profile, credentialRef: body.removeCredential === true ? null : reading.profile.credentialRef },
    });
  });
  const { container, getByRole, getByText } = render(<DshProfileSettingsContent />);
  await waitFor(() => assert.ok(container.querySelector('[data-dsh-profile-status="ready"]')));
  fireEvent.click(getByRole('button', { name: 'dshProfile.save' }));
  await waitFor(() => assert.equal(apiMocks.fetch.mock.calls.length, 2));
  const firstRequest = apiMocks.fetch.mock.calls[1];
  assert.ok(firstRequest);
  const firstBody = JSON.parse(String((firstRequest[1] as RequestInit).body));
  assert.equal('apiKey' in firstBody, false);
  fireEvent.click(getByRole('button', { name: 'dshProfile.removeKey' }));
  await waitFor(() => assert.equal(apiMocks.fetch.mock.calls.length, 3));
  const removeRequest = apiMocks.fetch.mock.calls[2];
  assert.ok(removeRequest);
  const removeBody = JSON.parse(String((removeRequest[1] as RequestInit).body));
  assert.equal(removeBody.removeCredential, true);
  assert.equal('apiKey' in removeBody, false);
  await waitFor(() => assert.ok(getByText('dshProfile.credentialMissing')));
});
