import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import AgyServiceProfilesContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyServiceProfilesContent';
import type * as SharedApi from '@/shared/api';

/**
 * Settings → Agents → agy → Service profiles.
 *
 * THE READINGS, off what the page actually did:
 *
 *  1. Google Official is drawn as an implicit profile with `google-native` auth and NO
 *     editable base URL / secret field.
 *  2. A gateway profile and the migrated legacy profile are drawn with DIFFERENT auth badges
 *     (`gateway-acp` vs `gemini-api-key`), so the two routes are never conflated.
 *  3. No secret value is rendered — a reading carries only `{ set, masked }`, and every
 *     password input starts blank.
 *  4. A save is a revision-carrying PUT that omits a blank secret (set-only write) and never
 *     sends the implicit Google Official profile; a typed secret does travel as write-only.
 */
const apiMocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedApi>();
  return {
    ...actual,
    authenticatedFetch: apiMocks.fetch,
    // `readApiJson` stays real so the error envelope behaves as production.
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const ROUTE = '/api/settings/agy/service-profiles';
const SECRET_VALUE = 'test-gateway-secret-value';

const reading = {
  serviceProfiles: [
    {
      id: 'google-official',
      kind: 'google-official' as const,
      label: 'Google Official',
      enabled: true,
      baseUrl: null,
      wireProtocol: null,
      secretFile: null,
      auth: { method: 'google-native' as const, state: 'native' as const },
      secret: { set: false, source: 'none' as const, masked: '••••••' },
      environment: {},
      modelProvider: null,
      modelName: null,
      customModels: null,
      legacy: false,
      warnings: [],
    },
    {
      id: 'gateway-main',
      kind: 'gateway' as const,
      label: 'Primary gateway',
      enabled: true,
      baseUrl: 'https://gateway.example.test',
      wireProtocol: 'openai' as const,
      secretFile: '',
      auth: { method: 'gateway-acp' as const, state: 'configured' as const },
      secret: { set: true, source: 'file' as const, masked: '••••••' },
      environment: {
        baseUrlEnvironment: 'AGY_LLM_GATEWAY_URL',
        secretEnvironment: 'AGY_LLM_GATEWAY_API_KEY',
        wireProtocolEnvironment: 'AGY_LLM_GATEWAY_WIRE_PROTOCOL',
      },
      modelProvider: null,
      modelName: null,
      customModels: null,
      legacy: false,
      warnings: [],
    },
    {
      id: 'gemini',
      kind: 'gemini-compatible' as const,
      label: 'gemini',
      enabled: true,
      baseUrl: 'https://legacy.example.test',
      wireProtocol: 'gemini' as const,
      secretFile: '',
      auth: { method: 'gemini-api-key' as const, state: 'configured' as const },
      secret: { set: true, source: 'file' as const, masked: '••••••' },
      environment: {
        baseUrlEnvironment: 'GOOGLE_GEMINI_BASE_URL',
        secretEnvironment: 'GEMINI_API_KEY',
      },
      modelProvider: 'gemini',
      modelName: 'gemini-4-hydrogen-high',
      customModels: { v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash' } },
      legacy: true,
      warnings: [],
    },
  ],
  revision: 'rev-1',
  path: '/tmp/home/.config/cloudpit/agy.settings.json',
  legacyPath: '/tmp/home/.config/cloudpit/agy-custom-endpoint.json',
  warnings: [],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  apiMocks.fetch.mockReset();
});

test('renders profile identity and distinct auth status without rendering secrets', async () => {
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });

  const { container } = render(<AgyServiceProfilesContent />);

  await waitFor(() => {
    assert.equal(container.querySelectorAll('[data-agy-profile-id]').length, 3);
  });

  const byId = (id: string) => container.querySelector(`[data-agy-profile-id="${id}"]`);
  // 1. Google Official is implicit: native auth, no base URL / secret field.
  assert.equal(byId('google-official')?.getAttribute('data-agy-profile-auth'), 'google-native');
  assert.equal(byId('google-official')?.querySelector('[data-agy-profile-field="baseUrl"]'), null);
  assert.equal(byId('google-official')?.querySelector('[data-agy-profile-field="secret"]'), null);

  // 2. The ACP gateway and the migrated legacy endpoint are distinct routes.
  assert.equal(byId('gateway-main')?.getAttribute('data-agy-profile-auth'), 'gateway-acp');
  assert.equal(byId('gemini')?.getAttribute('data-agy-profile-auth'), 'gemini-api-key');
  assert.equal(byId('gemini')?.getAttribute('data-agy-profile-legacy'), 'true');
  assert.ok(byId('gemini')?.querySelector('[data-agy-profile-legacy-badge]'));
  assert.equal(byId('gateway-main')?.querySelector('[data-agy-profile-legacy-badge]'), null);

  // 3. No secret value anywhere; every password input starts blank.
  assert.equal(container.textContent?.includes(SECRET_VALUE), false);
  assert.equal(container.textContent?.includes('test-gemini-key'), false);
  for (const input of container.querySelectorAll('[data-agy-profile-field="secret"]')) {
    assert.equal((input as HTMLInputElement).value, '');
  }
  assert.equal(container.querySelector('[data-agy-profile-secret-value]'), null);
});

test('a save sends the revision, omits a blank secret, and keeps the legacy fields', async () => {
  const putBodies: Array<Record<string, unknown>> = [];
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    if (url === ROUTE && init?.method === 'PUT') {
      putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ...reading, revision: 'rev-2' });
    }
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });

  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.ok(container.querySelector('[data-agy-profiles-save]'));
    assert.equal(container.querySelectorAll('[data-agy-profile-id]').length, 3);
  });

  const baseUrl = container.querySelector('[data-agy-profile-id="gateway-main"] [data-agy-profile-field="baseUrl"]') as HTMLInputElement;
  fireEvent.change(baseUrl, { target: { value: 'https://gateway-2.example.test' } });
  fireEvent.click(container.querySelector('[data-agy-profiles-save]') as HTMLButtonElement);

  await waitFor(() => {
    assert.equal(putBodies.length, 1);
  });
  const body = putBodies[0];
  assert.equal(body.expectedRevision, 'rev-1');
  const profiles = body.serviceProfiles as Array<Record<string, unknown>>;
  // The implicit Google Official profile is never saved; the two storable ones are.
  assert.deepEqual(profiles.map((profile) => profile.id), ['gateway-main', 'gemini']);
  const gateway = profiles[0];
  assert.equal(gateway.baseUrl, 'https://gateway-2.example.test');
  assert.equal(gateway.wireProtocol, 'openai');
  // Blank secret => omitted, so the stored key is kept (set-only).
  assert.equal(Object.prototype.hasOwnProperty.call(gateway, 'secret'), false);
  // The migrated legacy profile keeps its model-selection fields and its own wire protocol.
  const legacy = profiles[1];
  assert.equal(legacy.wireProtocol, 'gemini');
  assert.equal(legacy.modelProvider, 'gemini');
  assert.equal(legacy.modelName, 'gemini-4-hydrogen-high');
  assert.deepEqual(legacy.customModels, { v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash' } });
});

test('a typed secret travels write-only in the save body', async () => {
  const putBodies: Array<Record<string, unknown>> = [];
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    if (url === ROUTE && init?.method === 'PUT') {
      putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ...reading, revision: 'rev-2' });
    }
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });

  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.equal(container.querySelectorAll('[data-agy-profile-id]').length, 3);
  });

  const secret = container.querySelector('[data-agy-profile-id="gateway-main"] [data-agy-profile-field="secret"]') as HTMLInputElement;
  fireEvent.change(secret, { target: { value: SECRET_VALUE } });
  fireEvent.click(container.querySelector('[data-agy-profiles-save]') as HTMLButtonElement);

  await waitFor(() => {
    assert.equal(putBodies.length, 1);
  });
  const body = putBodies[0];
  const profiles = body.serviceProfiles as Array<Record<string, unknown>>;
  assert.equal(profiles[0].secret, SECRET_VALUE);
  // The response reading (which the panel renders) still carries no value.
  assert.equal(container.textContent?.includes(SECRET_VALUE), false);
});

test('renaming an existing profile id preserves its saved secret indicator and sends previousId', async () => {
  const putBodies: Array<Record<string, unknown>> = [];
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    if (url === ROUTE && init?.method === 'PUT') {
      putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ...reading, revision: 'rev-2' });
    }
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });

  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.equal(container.querySelectorAll('[data-agy-profile-id]').length, 3);
  });

  const idInput = container.querySelector('[data-agy-profile-id="gateway-main"] [data-agy-profile-field="id"]') as HTMLInputElement;
  fireEvent.change(idInput, { target: { value: 'tokyo-alpha' } });

  const renamedCard = container.querySelector('[data-agy-profile-id="tokyo-alpha"]');
  assert.ok(renamedCard);
  assert.equal(renamedCard.getAttribute('data-agy-profile-secret-set'), 'true');
  assert.equal(renamedCard.getAttribute('data-agy-profile-state'), 'configured');

  fireEvent.click(container.querySelector('[data-agy-profiles-save]') as HTMLButtonElement);
  await waitFor(() => {
    assert.equal(putBodies.length, 1);
  });
  const profiles = putBodies[0].serviceProfiles as Array<Record<string, unknown>>;
  assert.equal(profiles[0].id, 'tokyo-alpha');
  assert.equal(profiles[0].previousId, 'gateway-main');
  assert.equal(Object.prototype.hasOwnProperty.call(profiles[0], 'secret'), false);
});
