import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import AgyServiceProfilesContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyServiceProfilesContent';
import { fillAgyProfileField, readAgyProfilesReading } from '@/modules/ui-scenario';
import type * as SharedApi from '@/shared/api';

/**
 * The agy Service-profiles panel's scenario reading, read off the panel the product renders.
 *
 * WHY THE REAL PANEL IS THE FIXTURE. `readAgyProfilesReading` reads `data-agy-profile-*`, which
 * `AgyServiceProfilesContent` draws from its own controller snapshot. Hand-writing that DOM would
 * only prove the reading agrees with this file; rendering the panel is what makes the reading the
 * page's declaration. The HTTP seam is stubbed, so no request leaves the test.
 *
 * WHY A RENAME IS THE STEP UNDER TEST. Editing a saved profile's id must keep its "secret stored"
 * indicator: the panel matches the stored row by the id the draft CAME from, so the badge survives
 * the very edit that keeps that secret. The reading makes that observation possible from a browser
 * scenario, and the PUT body below proves the same edit carries `previousId` — without which the
 * server would have nothing to migrate the stored key from.
 *
 * THE CLICK LEDGER IS THE FALSIFICATION ARM for the verbs: a verb that wrote the reading directly
 * would move the reading and leave the ledger empty.
 *
 * THE REAL i18n INSTANCE IS USED, not a `useTranslation` stub: the scenario surface's barrel
 * imports the chat module, which initialises i18next, so a partial mock breaks module load. No
 * assertion here reads translated text.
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

const ROUTE = '/api/settings/agy/service-profiles';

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
      id: 'tokyo-alpha',
      kind: 'gateway' as const,
      label: 'Tokyo Alpha',
      enabled: true,
      baseUrl: 'http://127.0.0.1:26510',
      wireProtocol: 'openai' as const,
      secretFile: 'tokyo-alpha.key',
      auth: { method: 'gateway-acp' as const, state: 'configured' as const },
      secret: { set: true, source: 'file' as const, masked: '••••••' },
      environment: {},
      modelProvider: null,
      modelName: null,
      customModels: null,
      legacy: false,
      warnings: [],
    },
  ],
  revision: 'rev-1',
  path: '/home/operator/.config/cloudpit/agy.settings.json',
  legacyPath: '/home/operator/.config/cloudpit/agy-custom-endpoint.json',
  warnings: [],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A save-answering seam: GET serves the reading, PUT records its body and bumps the revision. */
function installSaveSeam(putBodies: Array<Record<string, unknown>>): void {
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    if (url === ROUTE && init?.method === 'PUT') {
      putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ...reading, revision: 'rev-2' });
    }
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });
}

beforeEach(() => {
  apiMocks.fetch.mockReset();
  apiMocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === ROUTE && (init?.method ?? 'GET') === 'GET') return jsonResponse(reading);
    throw new Error(`unexpected request ${String(url)} ${String(init?.method)}`);
  });
});

test('the reading is the panel’s own declaration: implicit official row plus the gateway row', async () => {
  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.equal(container.querySelector('[data-agy-profiles]')?.getAttribute('data-agy-profiles'), 'idle');
  });

  const surface = readAgyProfilesReading();
  assert.equal(surface.open, true);
  assert.equal(surface.status, 'idle');
  assert.equal(surface.path, '/home/operator/.config/cloudpit/agy.settings.json');
  assert.equal(surface.empty, false);
  // The implicit profile is native auth and carries no secret; it is never an editable row.
  assert.deepEqual(surface.official, {
    id: 'google-official',
    kind: 'google-official',
    auth: 'google-native',
    state: 'native',
    secretSet: false,
    legacy: false,
  });
  assert.deepEqual(surface.rows, [
    {
      id: 'tokyo-alpha',
      kind: 'gateway',
      auth: 'gateway-acp',
      state: 'configured',
      secretSet: true,
      legacy: false,
    },
  ]);
});

test('the reading follows a rename: the stored secret indicator survives the edited id', async () => {
  const putBodies: Array<Record<string, unknown>> = [];
  installSaveSeam(putBodies);

  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.equal(readAgyProfilesReading().rows.length, 1);
  });

  // A real input event through the prototype setter — the same press a browser scenario makes.
  fillAgyProfileField(0, 'id', 'tokyo-beta');
  await waitFor(() => {
    assert.equal(readAgyProfilesReading().rows[0]?.id, 'tokyo-beta');
  });

  const renamed = readAgyProfilesReading().rows[0];
  assert.equal(renamed.secretSet, true, 'the edit keeps the stored secret, so the badge must stay');
  assert.equal(renamed.state, 'configured');

  (container.querySelector('[data-agy-profiles-save]') as HTMLButtonElement).click();
  await waitFor(() => {
    assert.equal(putBodies.length, 1);
  });
  const profiles = putBodies[0].serviceProfiles as Array<Record<string, unknown>>;
  assert.equal(profiles[0].id, 'tokyo-beta');
  assert.equal(profiles[0].previousId, 'tokyo-alpha');
});

test('drive verbs press the panel’s own controls, and a blank save keeps the stored secret', async () => {
  const putBodies: Array<Record<string, unknown>> = [];
  installSaveSeam(putBodies);

  const { container } = render(<AgyServiceProfilesContent />);
  await waitFor(() => {
    assert.equal(readAgyProfilesReading().rows.length, 1);
  });

  // The ledger: every verb below must be observed by the panel's own listener.
  let saves = 0;
  container.querySelector('[data-agy-profiles-save]')?.addEventListener('click', () => {
    saves += 1;
  });

  fillAgyProfileField(0, 'baseUrl', 'http://127.0.0.1:26511');
  await waitFor(() => {
    assert.equal(
      (container.querySelector('[data-agy-profile-field="baseUrl"]') as HTMLInputElement).value,
      'http://127.0.0.1:26511',
    );
  });

  fireEvent.click(container.querySelector('[data-agy-profiles-save]') as HTMLButtonElement);
  await waitFor(() => {
    assert.equal(putBodies.length, 1);
  });
  assert.equal(saves, 1);

  const profile = (putBodies[0].serviceProfiles as Array<Record<string, unknown>>)[0];
  assert.equal(profile.baseUrl, 'http://127.0.0.1:26511');
  // A blank secret field means "keep the stored key": it never travels in the body.
  assert.equal(Object.prototype.hasOwnProperty.call(profile, 'secret'), false);
  // `previousId` is a request-only field: an unchanged id must not rename anything.
  assert.equal(Object.prototype.hasOwnProperty.call(profile, 'previousId'), false);
});
