import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import AgyCustomEndpointContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent';
import type * as SharedApi from '@/shared/api';

/**
 * Settings → Agents → agy → the Gemini-compatible custom endpoint (A decision).
 *
 * THE READINGS, off what the page actually did:
 *
 *  1. The GET reading draws the route form (modelProvider, baseUrl, modelName,
 *     secret state) and NO custom-model editor: agy's resident ACP server
 *     selects built-in models only, so the panel does not offer a row that the
 *     runtime cannot select.
 *  2. A save is a version-carrying PUT that still carries modelProvider,
 *     baseUrl and the write-only secret; a legacy `customModels` object is
 *     round-tripped unchanged rather than silently dropped.
 *  3. The connection test POSTs to the probe route and renders the path/model
 *     the server answered.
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

const ROUTE = '/api/settings/agy/custom-endpoint';

const reading = {
  endpoint: {
    id: 'gemini',
    enabled: true,
    modelProvider: 'gemini',
    baseUrl: 'http://127.0.0.1:4000',
    modelName: 'gemini-4-hydrogen-high',
    secretFile: '',
    // A legacy object: read back and written through, never edited.
    customModels: {
      v41: { label: 'V4.1 Flash', modelName: 'gemini-api://v4.1flash', thinkingLevel: 'high' },
    },
  },
  secret: { set: true, source: 'file' as const, masked: '••••••' },
  warnings: [],
  version: 'version-1',
  path: '/tmp/home/.config/cloudpit/agy-custom-endpoint.json',
  agySettingsPath: '/tmp/home/.gemini/antigravity-cli/settings.json',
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

test('edits the endpoint route without a custom-model editor and saves it', async () => {
  const savedReading = {
    ...reading,
    endpoint: { ...reading.endpoint, baseUrl: 'http://127.0.0.1:4100' },
    version: 'version-2',
  };
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    if (url === `${ROUTE}/test`) {
      return jsonResponse({
        ok: true,
        model: 'gemini-4-hydrogen-high',
        requestPath: 'http://127.0.0.1:4000/v1beta/models/gemini-4-hydrogen-high:generateContent',
        status: 200,
        latencyMs: 12,
        responseText: 'OK',
        error: null,
      });
    }
    if (url === ROUTE && init?.method === 'PUT') return jsonResponse(savedReading);
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });

  const { container } = render(<AgyCustomEndpointContent />);

  // 1. The reading drew the route form and the write-only secret state.
  await waitFor(() => {
    assert.equal(
      container.querySelector('[data-agy-endpoint-secret-set]')?.getAttribute('data-agy-endpoint-secret-set'),
      'true',
    );
  });

  // No custom-model editor: neither a row nor the add/remove affordances exists.
  assert.equal(container.querySelectorAll('[data-agy-endpoint-model-index]').length, 0);
  assert.equal(container.querySelector('[data-agy-endpoint-add-model]'), null);
  assert.equal(container.textContent?.includes('agyCustomEndpoint.customModels'), false);

  const secretInput = container.querySelector('[data-testid="agy-endpoint-secret"]') as HTMLInputElement;
  assert.equal(secretInput.value, '');
  assert.equal(container.textContent?.includes('test-gemini-key'), false);

  // 2. Edit the route fields and type a write-only secret.
  const baseUrl = container.querySelector('[data-agy-endpoint-field="baseUrl"]') as HTMLInputElement;
  fireEvent.change(baseUrl, { target: { value: 'http://127.0.0.1:4100' } });
  const modelProvider = container.querySelector('[data-agy-endpoint-field="modelProvider"]') as HTMLInputElement;
  fireEvent.change(modelProvider, { target: { value: 'gemini' } });
  const modelName = container.querySelector('[data-agy-endpoint-field="modelName"]') as HTMLInputElement;
  fireEvent.change(modelName, { target: { value: 'gemini-4-hydrogen-low' } });
  fireEvent.change(secretInput, { target: { value: 'typed-secret' } });

  fireEvent.click(container.querySelector('[data-agy-endpoint-save]') as HTMLElement);

  await waitFor(() => {
    const put = apiMocks.fetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    assert.ok(put !== undefined, 'a PUT must have been sent');
  });
  const put = apiMocks.fetch.mock.calls.find(([, init]) => init?.method === 'PUT');
  const body = JSON.parse(String(put?.[1]?.body));
  assert.equal(body.expectedVersion, 'version-1');
  assert.equal(body.secret, 'typed-secret');
  assert.equal(body.endpoint.baseUrl, 'http://127.0.0.1:4100');
  assert.equal(body.endpoint.modelProvider, 'gemini');
  assert.equal(body.endpoint.modelName, 'gemini-4-hydrogen-low');
  // A legacy object on disk is preserved; it is not a selection surface here.
  assert.deepEqual(Object.keys(body.endpoint.customModels), ['v41']);
  assert.equal(body.endpoint.customModels.v41.label, 'V4.1 Flash');

  // 3. Probe renders the server's path/model reading.
  fireEvent.click(container.querySelector('[data-agy-endpoint-test]') as HTMLElement);
  await waitFor(() => {
    assert.equal(
      container.querySelector('[data-testid="agy-endpoint-probe"]')?.getAttribute('data-agy-endpoint-probe'),
      'ok',
    );
  });
  assert.match(container.textContent ?? '', /gemini-4-hydrogen-high/);
});
