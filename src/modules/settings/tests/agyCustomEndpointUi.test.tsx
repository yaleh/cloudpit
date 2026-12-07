import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import AgyCustomEndpointContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent';
import type * as SharedApi from '@/shared/api';

/**
 * Settings → Agents → agy → the Gemini-compatible custom endpoint (AC-485).
 *
 * THE READINGS, off what the page actually did:
 *
 *  1. The GET reading draws the form, the custom-model rows (object entries), and the
 *     write-only secret state — no secret value is rendered.
 *  2. A save is a version-carrying PUT whose `endpoint.customModels` is the OBJECT keyed by
 *     the row ids (not the row array), and the typed secret travels as `secret`.
 *  3. The connection test POSTs to the probe route and renders the path/model the server
 *     answered.
 *  4. The negative arm: duplicate model ids are refused before any PUT — the draft error is
 *     visible and the network saw only the initial GET.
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
    modelName: 'v41',
    secretFile: '',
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

test('reads the saved endpoint, saves object-form custom models, and probes it', async () => {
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
        model: 'v4.1flash',
        requestPath: 'http://127.0.0.1:4000/v1beta/models/v4.1flash:generateContent',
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

  // 1. The reading drew the seeded custom model and the write-only secret state.
  await waitFor(() => {
    assert.equal(
      container.querySelector('[data-agy-endpoint-secret-set]')?.getAttribute('data-agy-endpoint-secret-set'),
      'true',
    );
  });
  assert.equal(container.querySelectorAll('[data-agy-endpoint-model-index]').length, 1);
  const secretInput = container.querySelector('[data-testid="agy-endpoint-secret"]') as HTMLInputElement;
  assert.equal(secretInput.value, '');
  assert.equal(container.textContent?.includes('test-gemini-key'), false);

  // 2. Edit the base URL, add a second custom model, and type a write-only secret.
  const baseUrl = container.querySelector('[data-agy-endpoint-field="baseUrl"]') as HTMLInputElement;
  fireEvent.change(baseUrl, { target: { value: 'http://127.0.0.1:4100' } });
  fireEvent.click(container.querySelector('[data-agy-endpoint-add-model]') as HTMLElement);
  const rows = container.querySelectorAll('[data-agy-endpoint-model-index]');
  assert.equal(rows.length, 2);
  const second = rows[1];
  // Fill the label/URL before the id: the row is keyed by its id, so changing the id remounts
  // the row and would detach `second`.
  fireEvent.change(second.querySelector('[data-agy-endpoint-model-field="label"]') as HTMLElement, { target: { value: 'V4.2 Flash' } });
  fireEvent.change(second.querySelector('[data-agy-endpoint-model-field="modelName"]') as HTMLElement, { target: { value: 'gemini-api://v4.2flash' } });
  fireEvent.change(second.querySelector('[data-agy-endpoint-model-field="key"]') as HTMLElement, { target: { value: 'v42' } });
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
  // Object form: keyed by id, not the panel's row array.
  assert.deepEqual(Object.keys(body.endpoint.customModels).sort(), ['v41', 'v42']);
  assert.equal(body.endpoint.customModels.v42.label, 'V4.2 Flash');
  assert.equal(body.endpoint.customModels.v42.modelName, 'gemini-api://v4.2flash');
  assert.equal(body.endpoint.baseUrl, 'http://127.0.0.1:4100');

  // 3. Probe renders the server's path/model reading.
  fireEvent.click(container.querySelector('[data-agy-endpoint-test]') as HTMLElement);
  await waitFor(() => {
    assert.equal(
      container.querySelector('[data-testid="agy-endpoint-probe"]')?.getAttribute('data-agy-endpoint-probe'),
      'ok',
    );
  });
  assert.match(container.textContent ?? '', /v4\.1flash/);
});

test('refuses duplicate custom-model ids before any save request', async () => {
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    throw new Error(`unexpected request ${String(url)}`);
  });

  const { container } = render(<AgyCustomEndpointContent />);
  await waitFor(() => {
    assert.equal(container.querySelectorAll('[data-agy-endpoint-model-index]').length, 1);
  });

  fireEvent.click(container.querySelector('[data-agy-endpoint-add-model]') as HTMLElement);
  const rows = container.querySelectorAll('[data-agy-endpoint-model-index]');
  // The new row duplicates the seeded id `v41`.
  fireEvent.change(rows[1].querySelector('[data-agy-endpoint-model-field="key"]') as HTMLElement, { target: { value: 'v41' } });
  fireEvent.change(rows[1].querySelector('[data-agy-endpoint-model-field="modelName"]') as HTMLElement, { target: { value: 'gemini-api://x' } });
  fireEvent.click(container.querySelector('[data-agy-endpoint-save]') as HTMLElement);

  await waitFor(() => {
    assert.ok(screen.queryByTestId('agy-endpoint-draft-error') !== null);
  });
  assert.equal(apiMocks.fetch.mock.calls.some(([, init]) => init?.method === 'PUT'), false);
});
