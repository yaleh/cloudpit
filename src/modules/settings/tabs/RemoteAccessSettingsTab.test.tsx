import assert from 'node:assert/strict';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import type * as ReactI18next from 'react-i18next';
import { afterEach, test, vi } from 'vitest';

import RemoteAccessSettingsTab, {
  type RemoteAccessApi,
  type RemoteAccessHubConfig,
  type RemoteAccessSnapshot,
} from '@/modules/settings/tabs/RemoteAccessSettingsTab';
import { authenticatedFetch } from '@/shared/api';

/**
 * Settings → Remote Access criterion.
 *
 * Drives the real tab over an injected API and browser opener: connect opens the
 * verification URI and shows the user code, polling stays pending until the
 * control plane approves, success shows the public URL/QR/online state/version,
 * revoked shows the notice, disconnect returns to the not-connected view, and a
 * leaky payload's tunnelToken/instanceSecret never reach the DOM or console.
 */

vi.mock('@/shared/api', () => ({
  authenticatedFetch: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactI18next>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? _key,
    }),
  };
});

const TUNNEL_TOKEN = 'tunnel-token-DO-NOT-DISPLAY-9f3a';
const INSTANCE_SECRET = 'cipl_DO_NOT_DISPLAY_7c1d';

const AUTH = {
  userCode: 'ABCD-1234',
  verificationUri: 'https://hub.cloudpit.dev/activate',
  verificationUriComplete: 'https://hub.cloudpit.dev/activate?code=ABCD-1234',
  intervalSeconds: 5,
  expiresInSeconds: 600,
};

const CONNECTED = {
  status: 'connected' as const,
  publicUrl: 'https://demo-1234.cloudpit.dev',
  qrCodeDataUrl: 'data:image/png;base64,ZmFrZS1xcg==',
  cloudflaredState: 'online',
  cloudflaredVersion: '2026.1.0',
  lastError: null,
  // Deliberately leaky server payload: the UI must whitelist, never render these.
  tunnelToken: TUNNEL_TOKEN,
  instanceSecret: INSTANCE_SECRET,
} as RemoteAccessSnapshot & { tunnelToken: string; instanceSecret: string };

const HUB: RemoteAccessHubConfig = {
  hubUrl: 'https://hub.cloudpit.dev/api/connector',
  hubOrigin: 'https://hub.cloudpit.dev',
  source: 'default',
  editable: true,
  defaultHubUrl: 'https://hub.cloudpit.dev/api/connector',
  savedHubUrl: null,
};

function makeApi(overrides: Partial<RemoteAccessApi> = {}) {
  const api: RemoteAccessApi = {
    status: vi.fn(async () => ({ status: 'disconnected' as const })),
    connect: vi.fn(async () => AUTH),
    poll: vi.fn(async () => ({ status: 'pending' as const })),
    disconnect: vi.fn(async () => ({ status: 'disconnected' as const })),
    config: vi.fn(async () => HUB),
    saveConfig: vi.fn(async ({ hubUrl }: { hubUrl: string }) => ({
      ...HUB,
      hubUrl,
      hubOrigin: new URL(hubUrl).origin,
      source: 'setting' as const,
      savedHubUrl: hubUrl,
    })),
    testConfig: vi.fn(async (hubUrl: string) => ({
      hubUrl,
      hubOrigin: new URL(hubUrl).origin,
      reachable: true,
    })),
    ...overrides,
  };
  return api;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function captureConsole() {
  const lines: string[] = [];
  const push = (...args: unknown[]) => { lines.push(args.map((value) => String(value)).join(' ')); };
  vi.spyOn(console, 'log').mockImplementation(push);
  vi.spyOn(console, 'warn').mockImplementation(push);
  vi.spyOn(console, 'error').mockImplementation(push);
  return lines;
}

function assertNoSecrets(container: HTMLElement, consoleLines: string[]) {
  const dom = container.innerHTML;
  for (const secret of [TUNNEL_TOKEN, INSTANCE_SECRET]) {
    assert.ok(!dom.includes(secret), `secret leaked into DOM: ${secret}`);
    assert.ok(!consoleLines.some((line) => line.includes(secret)), `secret leaked into console: ${secret}`);
  }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test('connect opens the verification URI and shows the pending user code; polling stays pending', async () => {
  vi.useFakeTimers();
  const poll = vi.fn(async () => ({ status: 'pending' as const }));
  const api = makeApi({ poll });
  const openBrowser = vi.fn();
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={openBrowser} />);
  await flush();

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'disconnected');
  fireEvent.click(view.getByTestId('remote-access-connect'));
  await flush();

  assert.equal(openBrowser.mock.calls.length, 1, 'Connect opens the browser once');
  assert.equal(openBrowser.mock.calls[0][0], AUTH.verificationUriComplete);
  assert.equal(view.getByTestId('remote-access-status').getAttribute('data-status'), 'pending');
  assert.equal(view.getByTestId('remote-access-user-code').textContent, AUTH.userCode);
  assert.equal(
    view.getByTestId('remote-access-verification-url').textContent,
    AUTH.verificationUri,
    'the server-returned verification URI is rendered verbatim, never rebuilt locally',
  );

  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  assert.equal(poll.mock.calls.length, 1, 'poll fires after the server interval');
  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'pending');
  assert.equal(view.getByTestId('remote-access-user-code').textContent, AUTH.userCode);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  assert.equal(poll.mock.calls.length, 2, 'a pending poll schedules the next poll');
});

test('poll to success shows the public URL, QR, online status and cloudflared version without secrets', async () => {
  vi.useFakeTimers();
  const consoleLines = captureConsole();
  let polls = 0;
  const api = makeApi({
    poll: vi.fn(async () => (polls++ === 0 ? { status: 'pending' as const } : CONNECTED)),
  });
  const openBrowser = vi.fn();
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={openBrowser} />);
  await flush();

  fireEvent.click(view.getByTestId('remote-access-connect'));
  await flush();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  assert.equal(view.getByTestId('remote-access-status').getAttribute('data-status'), 'pending');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'connected');
  assert.equal(view.getByTestId('remote-access-public-url').textContent, CONNECTED.publicUrl);
  const qr = view.getByTestId('remote-access-qr');
  assert.equal(qr.getAttribute('src'), CONNECTED.qrCodeDataUrl);
  assert.ok(qr.getAttribute('alt')?.includes(String(CONNECTED.publicUrl)));
  assert.equal(view.getByTestId('remote-access-connection-state').getAttribute('data-connection-state'), 'online');
  assert.ok(view.getByTestId('remote-access-cloudflared-version').textContent?.includes(String(CONNECTED.cloudflaredVersion)));
  assert.equal(view.queryByTestId('remote-access-pending'), null, 'pending panel is cleared on success');
  assertNoSecrets(view.container, consoleLines);
});

test('revoked poll shows the revoked notice and keeps secrets out of DOM and console', async () => {
  vi.useFakeTimers();
  const consoleLines = captureConsole();
  const revoked = {
    status: 'revoked' as const,
    lastError: 'revoked by control plane',
    tunnelToken: TUNNEL_TOKEN,
    instanceSecret: INSTANCE_SECRET,
  } as RemoteAccessSnapshot & { tunnelToken: string; instanceSecret: string };
  const api = makeApi({ poll: vi.fn(async () => revoked) });
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={vi.fn()} />);
  await flush();

  fireEvent.click(view.getByTestId('remote-access-connect'));
  await flush();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'revoked');
  assert.ok(view.getByTestId('remote-access-revoked').textContent?.includes('revoked'));
  assert.equal(view.queryByTestId('remote-access-connected'), null);
  assert.equal(view.queryByTestId('remote-access-user-code'), null);
  assertNoSecrets(view.container, consoleLines);
});

test('the default transport goes through the bearer-aware authenticatedFetch', async () => {
  const fetchMock = vi.mocked(authenticatedFetch);
  fetchMock
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'disconnected' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    .mockResolvedValueOnce(new Response(JSON.stringify(HUB), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    .mockResolvedValueOnce(new Response(JSON.stringify(AUTH), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

  const view = render(<RemoteAccessSettingsTab openBrowser={vi.fn()} />);
  await flush();

  assert.equal(fetchMock.mock.calls[0][0], '/api/remote-access/status');
  assert.equal(fetchMock.mock.calls[1][0], '/api/remote-access/config');
  fireEvent.click(view.getByTestId('remote-access-connect'));
  await flush();

  assert.equal(fetchMock.mock.calls[2][0], '/api/remote-access/connect');
  assert.equal(fetchMock.mock.calls[2][1]?.method, 'POST');
  assert.equal(view.getByTestId('remote-access-user-code').textContent, AUTH.userCode);
});

test('the hub field shows the saved address and source; an env lock is read-only', async () => {
  const locked = makeApi({
    config: vi.fn(async () => ({
      ...HUB,
      hubUrl: 'https://dev.cloudpit.dev/api/connector',
      hubOrigin: 'https://dev.cloudpit.dev',
      source: 'env' as const,
      editable: false,
      savedHubUrl: null,
    })),
  });
  const view = render(<RemoteAccessSettingsTab api={locked} openBrowser={vi.fn()} />);
  await flush();

  const input = view.getByTestId('remote-access-hub-url') as HTMLInputElement;
  assert.equal(input.value, 'https://dev.cloudpit.dev/api/connector');
  assert.equal(input.hasAttribute('readonly'), true, 'the env-locked field is read-only');
  assert.equal(view.getByTestId('remote-access-hub-source').getAttribute('data-source'), 'env');
  assert.match(view.getByTestId('remote-access-hub-source').textContent ?? '', /Environment/);
  assert.equal(view.queryByTestId('remote-access-hub-save'), null, 'an env-locked field cannot be saved');
  assert.ok(view.getByTestId('remote-access-hub-locked').textContent?.includes('PITLANE_BASE_URL'));
});

test('hub Save is enabled only while disconnected', async () => {
  for (const status of ['connected', 'pending', 'revoked'] as const) {
    const api = makeApi({
      status: vi.fn(async () => (
        status === 'pending' ? { status: 'pending' as const } : { status }
      )),
    });
    const view = render(<RemoteAccessSettingsTab api={api} openBrowser={vi.fn()} />);
    await flush();
    assert.equal(
      (view.getByTestId('remote-access-hub-save') as HTMLButtonElement).disabled,
      true,
      `Save must be disabled while ${status}`,
    );
    assert.ok(view.getByTestId('remote-access-hub-disconnect-first'), `the ${status} view says to disconnect first`);
    cleanup();
  }

  const view = render(<RemoteAccessSettingsTab api={makeApi()} openBrowser={vi.fn()} />);
  await flush();
  assert.equal((view.getByTestId('remote-access-hub-save') as HTMLButtonElement).disabled, false);
  assert.equal(view.queryByTestId('remote-access-hub-disconnect-first'), null);
});

test('Save PUTs the new hub through authenticatedFetch, returns disconnected, and Connect then uses it', async () => {
  const fetchMock = vi.mocked(authenticatedFetch);
  const saved = {
    ...HUB,
    hubUrl: 'https://dev.cloudpit.dev/api/connector',
    hubOrigin: 'https://dev.cloudpit.dev',
    source: 'setting' as const,
    savedHubUrl: 'https://dev.cloudpit.dev/api/connector',
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  fetchMock
    .mockResolvedValueOnce(json({ status: 'disconnected' }))
    .mockResolvedValueOnce(json(HUB))
    .mockResolvedValueOnce(json(saved))
    .mockResolvedValueOnce(json(AUTH));

  const view = render(<RemoteAccessSettingsTab openBrowser={vi.fn()} />);
  await flush();
  fireEvent.change(view.getByTestId('remote-access-hub-url'), {
    target: { value: 'https://dev.cloudpit.dev' },
  });
  fireEvent.click(view.getByTestId('remote-access-hub-save'));
  await flush();

  const [path, init] = fetchMock.mock.calls[2];
  assert.equal(path, '/api/remote-access/config');
  assert.equal(init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(init?.body)), { hubUrl: 'https://dev.cloudpit.dev' });
  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'disconnected');
  assert.equal((view.getByTestId('remote-access-hub-url') as HTMLInputElement).value, saved.hubUrl);
  assert.equal(view.getByTestId('remote-access-hub-source').getAttribute('data-source'), 'setting');

  fireEvent.click(view.getByTestId('remote-access-connect'));
  await flush();
  assert.equal(fetchMock.mock.calls[3][0], '/api/remote-access/connect', 'Connect now enrolls against the saved hub');
});

test('Test probes the hub through the config test endpoint and reports reachability', async () => {
  const testConfig = vi.fn(async (hubUrl: string) => ({
    hubUrl,
    hubOrigin: 'https://dev.cloudpit.dev',
    reachable: true,
  }));
  const api = makeApi({ testConfig });
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={vi.fn()} />);
  await flush();

  fireEvent.change(view.getByTestId('remote-access-hub-url'), {
    target: { value: 'https://dev.cloudpit.dev' },
  });
  fireEvent.click(view.getByTestId('remote-access-hub-test'));
  await flush();

  assert.deepEqual(testConfig.mock.calls, [['https://dev.cloudpit.dev']]);
  assert.match(view.getByTestId('remote-access-hub-notice').textContent ?? '', /reachable/i);
});

test('revoked state offers a reconnect that starts a fresh device flow', async () => {
  const connect = vi.fn(async () => AUTH);
  const openBrowser = vi.fn();
  const api = makeApi({
    status: vi.fn(async () => ({ status: 'revoked' as const })),
    connect,
  });
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={openBrowser} />);
  await flush();

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'revoked');
  assert.equal(view.queryByTestId('remote-access-connect'), null);
  fireEvent.click(view.getByTestId('remote-access-reconnect'));
  await flush();

  assert.equal(connect.mock.calls.length, 1, 'Reconnect starts a new device flow');
  assert.equal(openBrowser.mock.calls[0][0], AUTH.verificationUriComplete);
  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'pending');
  assert.equal(view.getByTestId('remote-access-user-code').textContent, AUTH.userCode);
});

test('disconnect shows the disconnected view again', async () => {
  const consoleLines = captureConsole();
  const disconnect = vi.fn(async () => ({ status: 'disconnected' as const }));
  const api = makeApi({
    status: vi.fn(async () => CONNECTED),
    disconnect,
  });
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={vi.fn()} />);
  await flush();

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'connected');
  fireEvent.click(view.getByTestId('remote-access-disconnect'));
  await flush();

  assert.equal(disconnect.mock.calls.length, 1, 'Disconnect calls the API once');
  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'disconnected');
  assert.ok(view.getByTestId('remote-access-connect'), 'Connect is available again');
  assert.equal(view.queryByTestId('remote-access-connected'), null);
  assertNoSecrets(view.container, consoleLines);
});

test('(mobile 390px component reading) connected view stacks and its controls fit the viewport', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  const api = makeApi({ status: vi.fn(async () => CONNECTED) });
  const view = render(<RemoteAccessSettingsTab api={api} openBrowser={vi.fn()} />);
  await flush();

  assert.equal(view.getByTestId('remote-access-settings').getAttribute('data-remote-status'), 'connected');
  const connected = view.getByTestId('remote-access-connected');
  assert.ok(connected.innerHTML.includes('flex-col'), 'the URL and QR stack vertically at mobile width');
  assert.ok(view.getByTestId('remote-access-qr').className.includes('max-w-full'), 'QR never exceeds the viewport');
  const disconnect = view.getByTestId('remote-access-disconnect');
  assert.ok(disconnect.className.includes('w-full') && disconnect.className.includes('h-11'), 'touch target spans the mobile row');
});
