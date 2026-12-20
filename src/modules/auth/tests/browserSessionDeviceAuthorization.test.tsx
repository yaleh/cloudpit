/**
 * AC (gap-shared-instance-mcp-device-flow): the same-origin device-authorization page.
 *
 * The component is driven against a scripted fetch surface, so the assertions are
 * about its own behaviour: the page asks the server for exactly the entered user
 * code, renders the literal polling origin / session / approving role / read-only
 * default / declared write opt-ins, and posts ONLY `{ userCode, decision }` — it
 * never sends an identity or role, because the server binds the approval to the
 * cookie principal. A server refusal (expired code) is shown in place.
 *
 * Run: npx vitest run src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserSessionDeviceAuthorization } from '@/modules/auth/BrowserSessionDeviceAuthorization';
import type { DeviceRequestView } from '@/modules/auth/BrowserSessionDeviceAuthorization';

const USER_CODE = 'ABCD-EFGH';

function requestView(overrides: Partial<DeviceRequestView> = {}): DeviceRequestView {
  return {
    status: 'pending',
    origin: 'https://cloudpit.example',
    sessionPath: '/session/seeded-session',
    requestedMutations: [],
    requestedFrames: [],
    readOnlyDefault: true,
    role: 'writer',
    sessionLifetimes: { standardSeconds: 900, rememberedSeconds: 604_800 },
    remembered: false,
    expiresAt: Date.now() + 600_000,
    expiresIn: 600,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type FetchCall = [url: string, init: RequestInit];

/** Records every fetch call as a typed (url, init) pair and answers through `handler`. */
function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const stub = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const call: FetchCall = [String(input), init ?? {}];
    calls.push(call);
    return Promise.resolve(handler(call[0], call[1]));
  });
  vi.stubGlobal('fetch', stub);
  return { calls };
}

function requestBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BrowserSessionDeviceAuthorization', () => {
  it('looks up the entered code and shows the exact origin/session/role/read-only intent', async () => {
    const fetchStub = mockFetch((url) => {
      expect(url).toBe('/api/shared-instance/device/lookup');
      return jsonResponse({ success: true, request: requestView({ requestedMutations: ['DELETE /api/x'] }) });
    });

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);

    expect(await screen.findByText('https://cloudpit.example')).toBeTruthy();
    expect(screen.getByText('/session/seeded-session')).toBeTruthy();
    expect(screen.getByText('writer')).toBeTruthy();
    expect(screen.getByText(/Read-only by default/)).toBeTruthy();
    expect(screen.getByText('DELETE /api/x')).toBeTruthy();

    const [call] = fetchStub.calls;
    expect(call[1].method).toBe('POST');
    expect((call[1].headers as Record<string, string>)['x-csrf-token']).toBe('csrf-token-value');
    expect(requestBody(call[1])).toEqual({ userCode: USER_CODE });
  });

  it('approves with only the user code and decision; the server binds the principal', async () => {
    const fetchStub = mockFetch((url) => {
      if (url.endsWith('/lookup')) return jsonResponse({ success: true, request: requestView() });
      expect(url).toBe('/api/shared-instance/device/decision');
      return jsonResponse({ success: true, request: requestView({ status: 'approved' }) });
    });

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);
    fireEvent.click(await screen.findByRole('button', { name: /Approve as writer/i }));

    expect(await screen.findByText(/Approved for a 15 minutes session\. Return to the runner/)).toBeTruthy();
    const decisionCall = fetchStub.calls.find(([url]) => url.endsWith('/decision'));
    expect(decisionCall).toBeTruthy();
    const body = requestBody(decisionCall![1]);
    expect(body).toEqual({ userCode: USER_CODE, decision: 'approve' });
    expect(body).not.toHaveProperty('userId');
    expect(body).not.toHaveProperty('role');
    expect(body).not.toHaveProperty('remember');
  });

  it('shows the default lifetime and an unchecked remember control', async () => {
    mockFetch(() => jsonResponse({ success: true, request: requestView() }));

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);
    await screen.findByText('https://cloudpit.example');

    const remember = screen.getByLabelText(/Remember this MCP browser for 7 days/) as HTMLInputElement;
    expect(remember.checked).toBe(false);
    expect(screen.getByText(/Leave this unchecked for a 15 minutes session/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Approve as writer · 15 minutes/ })).toBeTruthy();
  });

  it('sends remember:true only after the user ticks the control, and reports the granted lifetime', async () => {
    const fetchStub = mockFetch((url) => {
      if (url.endsWith('/lookup')) return jsonResponse({ success: true, request: requestView() });
      return jsonResponse({ success: true, request: requestView({ status: 'approved', remembered: true }) });
    });

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);
    const remember = await screen.findByLabelText(/Remember this MCP browser for 7 days/);
    fireEvent.click(remember);
    expect(screen.getByRole('button', { name: /Approve as writer · 7 days/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Approve as writer · 7 days/ }));

    expect(await screen.findByText(/Approved for a 7 days session\. Return to the runner/)).toBeTruthy();
    const decisionCall = fetchStub.calls.find(([url]) => url.endsWith('/decision'));
    expect(requestBody(decisionCall![1])).toEqual({ userCode: USER_CODE, decision: 'approve', remember: true });
  });

  it('never sends a remember flag on denial', async () => {
    const fetchStub = mockFetch((url) => {
      if (url.endsWith('/lookup')) return jsonResponse({ success: true, request: requestView() });
      return jsonResponse({ success: true, request: requestView({ status: 'denied' }) });
    });

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);
    fireEvent.click(await screen.findByLabelText(/Remember this MCP browser for 7 days/));
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));

    expect(await screen.findByText(/Denied\. The runner will not receive a session/)).toBeTruthy();
    const decisionCall = fetchStub.calls.find(([url]) => url.endsWith('/decision'));
    expect(requestBody(decisionCall![1])).toEqual({ userCode: USER_CODE, decision: 'deny' });
  });

  it('denies with the same minimal payload and reports the denial', async () => {
    const fetchStub = mockFetch((url) => {
      if (url.endsWith('/lookup')) return jsonResponse({ success: true, request: requestView() });
      return jsonResponse({ success: true, request: requestView({ status: 'denied' }) });
    });

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(await screen.findByText(/Denied\. The runner will not receive a session/)).toBeTruthy();
    const decisionCall = fetchStub.calls.find(([url]) => url.endsWith('/decision'));
    expect(requestBody(decisionCall![1])).toEqual({ userCode: USER_CODE, decision: 'deny' });
  });

  it('shows a readable refusal for an expired code and offers no decision', async () => {
    mockFetch(() => jsonResponse({
      success: false,
      error: { code: 'SHARED_INSTANCE_DEVICE_EXPIRED', message: 'expired' },
    }, 410));

    render(<BrowserSessionDeviceAuthorization csrfToken="csrf-token-value" initialUserCode={USER_CODE} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/expired/i);
    expect(screen.queryByRole('button', { name: /Approve as/i })).toBeNull();
  });

  it('accepts a typed code and looks it up on submit', async () => {
    const fetchStub = mockFetch(() => jsonResponse({ success: true, request: requestView() }));

    render(<BrowserSessionDeviceAuthorization csrfToken={null} />);
    const input = screen.getByLabelText(/User code/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'jjjj-kkkk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Look up' }));

    await waitFor(() => expect(fetchStub.calls.length).toBe(1));
    const [call] = fetchStub.calls;
    expect((call[1].headers as Record<string, string>)['x-csrf-token']).toBeUndefined();
    expect(requestBody(call[1])).toEqual({ userCode: 'JJJJ-KKKK' });
  });
});
