/**
 * The same-origin device-authorization page
 * (gap-shared-instance-mcp-device-flow).
 *
 * The isolated MCP runner prints a verification URI and a short user code. The
 * user opens this page in their ALREADY-SIGNED-IN shared-instance browser; the page
 * reads the request through the ordinary cookie + CSRF surface and shows exactly
 * what is being asked for — the literal polling origin, the requested session path,
 * the approving role, and the read-only default — before any decision. Approve and
 * Deny are the only actions; neither sends an identity, because the server binds the
 * decision to the resolved principal.
 *
 * The page never receives a device code: its only secret is the user code, which is
 * in the page URL because the user copies it from the runner. The runner retrieves
 * the one-time ticket by polling; this page has no way to mint a cookie.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { useAuth } from '@/modules/auth/context/AuthContext';
import { fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth/shared-instance/sharedInstanceRequest';

/** The subset of the server's DeviceRequestView the page renders. */
export type DeviceRequestView = {
  readonly status: 'pending' | 'approved' | 'denied';
  readonly origin: string;
  readonly sessionPath: string;
  readonly requestedMutations: readonly string[];
  readonly requestedFrames: readonly string[];
  readonly readOnlyDefault: boolean;
  readonly role: string;
  readonly sessionLifetimes: {
    readonly standardSeconds: number;
    readonly rememberedSeconds: number;
  };
  readonly remembered: boolean;
  readonly expiresAt: number;
  readonly expiresIn: number;
};

/** A lifetime in seconds as a short human label ("15 minutes", "7 days"). */
export function lifetimeLabel(seconds: number): string {
  if (seconds >= 86_400 && seconds % 86_400 === 0) return `${seconds / 86_400} days`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

const DEVICE_LOOKUP_PATH = '/api/shared-instance/device/lookup';
const DEVICE_DECISION_PATH = '/api/shared-instance/device/decision';

/** One readable line per stable server refusal code. */
const ERROR_TEXT: Record<string, string> = {
  SHARED_INSTANCE_DEVICE_CODE_INVALID: 'That code does not match a live request. Check it and try again.',
  SHARED_INSTANCE_DEVICE_EXPIRED: 'That request has expired. Ask the runner for a new code.',
  SHARED_INSTANCE_DEVICE_WRONG_USER: 'Another account already decided this request.',
  SHARED_INSTANCE_DEVICE_ALREADY_DECIDED: 'This request was already decided. Start a new run to get a new code.',
  SHARED_INSTANCE_DEVICE_ORIGIN_MISMATCH: 'This page cannot approve a request that was started for another origin.',
  SHARED_INSTANCE_DEVICE_RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
  SHARED_INSTANCE_UNAUTHENTICATED: 'Sign in to the shared instance first.',
  SHARED_INSTANCE_FORBIDDEN: 'Your role cannot approve this request.',
};

function refusalText(body: unknown): string {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === 'string' ? (ERROR_TEXT[code] ?? `The request failed (${code}).`) : 'The request failed.';
}

/** Calls one device endpoint; returns the request view or throws a readable Error. */
async function callDevice(
  path: string,
  csrfToken: string | null,
  body: Record<string, unknown>,
): Promise<DeviceRequestView> {
  const response = await fetchSharedInstance(path, { method: 'POST', body, csrfToken });
  const payload = await readSharedInstancePayload<{ request?: DeviceRequestView; error?: { code?: string } }>(response);
  if (!response.ok || payload?.request === undefined) throw new Error(refusalText(payload));
  return payload.request;
}

export type BrowserSessionDeviceAuthorizationProps = {
  readonly csrfToken: string | null;
  readonly initialUserCode?: string | undefined;
};

export function BrowserSessionDeviceAuthorization({ csrfToken, initialUserCode }: BrowserSessionDeviceAuthorizationProps) {
  const [code, setCode] = useState(initialUserCode ?? '');
  const [request, setRequest] = useState<DeviceRequestView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<'approved' | 'denied' | null>(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  async function load(userCode: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setRequest(await callDevice(DEVICE_LOOKUP_PATH, csrfToken, { userCode }));
    } catch (failure) {
      setRequest(null);
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision: 'approve' | 'deny'): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const body = decision === 'approve' && remember
        ? { userCode: code, decision, remember: true }
        : { userCode: code, decision };
      const decided = await callDevice(DEVICE_DECISION_PATH, csrfToken, body);
      setRequest(decided);
      setOutcome(decided.status === 'approved' ? 'approved' : 'denied');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (initialUserCode !== undefined && initialUserCode.length > 0 && !started.current) {
      started.current = true;
      void load(initialUserCode);
    }
    // The initial lookup runs once per mounted page, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUserCode]);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-6 px-5 py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold text-foreground">Authorize a headless browser</h1>
        <p className="text-sm text-muted-foreground">
          A command-line runner asked this shared instance for read-only access. Enter the code it printed and
          approve only if the details below are what you expected.
        </p>
      </header>

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void load(code);
        }}
      >
        <label className="flex-1 text-sm font-medium text-foreground" htmlFor="device-user-code">
          User code
          <input
            id="device-user-code"
            autoComplete="one-time-code"
            spellCheck={false}
            className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-lg tracking-widest text-foreground"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            placeholder="ABCD-EFGH"
          />
        </label>
        <button
          type="submit"
          disabled={busy || code.trim().length === 0}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {busy ? 'Checking…' : 'Look up'}
        </button>
      </form>

      {error !== null && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {request !== null && outcome === null && (
        <section aria-label="Request details" className="space-y-3 rounded-lg border border-border bg-card p-4">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Requesting origin</dt>
            <dd className="break-all font-mono text-foreground">{request.origin}</dd>
            <dt className="text-muted-foreground">Session</dt>
            <dd className="break-all font-mono text-foreground">{request.sessionPath}</dd>
            <dt className="text-muted-foreground">Your role</dt>
            <dd className="font-medium uppercase text-foreground">{request.role}</dd>
            <dt className="text-muted-foreground">Scope</dt>
            <dd className="text-foreground">
              {request.readOnlyDefault ? 'Read-only by default' : 'Custom'}. The user code expires in {request.expiresIn}s.
            </dd>
            <dt className="text-muted-foreground">Session lifetime</dt>
            <dd className="space-y-1 text-foreground">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={remember}
                  disabled={busy}
                  onChange={(event) => setRemember(event.target.checked)}
                />
                <span>Remember this MCP browser for {lifetimeLabel(request.sessionLifetimes.rememberedSeconds)}</span>
              </label>
              <p className="text-xs text-muted-foreground">
                {remember
                  ? `The runner receives a ${lifetimeLabel(request.sessionLifetimes.rememberedSeconds)} session; logout or a session revocation still ends it immediately.`
                  : `Leave this unchecked for a ${lifetimeLabel(request.sessionLifetimes.standardSeconds)} session.`}
              </p>
            </dd>
          </dl>
          {request.requestedMutations.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              <p className="font-medium text-foreground">This run also asks to perform:</p>
              <ul className="mt-1 list-inside list-disc font-mono text-xs text-foreground">
                {request.requestedMutations.map((entry) => <li key={entry}>{entry}</li>)}
              </ul>
            </div>
          )}
          {request.requestedFrames.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Mutating WebSocket frames requested: <span className="font-mono">{request.requestedFrames.join(', ')}</span>
            </p>
          )}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
              onClick={() => void decide('approve')}
            >
              Approve as {request.role} ·{' '}
              {lifetimeLabel(remember ? request.sessionLifetimes.rememberedSeconds : request.sessionLifetimes.standardSeconds)}
            </button>
            <button
              type="button"
              disabled={busy}
              className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground disabled:opacity-50"
              onClick={() => void decide('deny')}
            >
              Deny
            </button>
          </div>
        </section>
      )}

      {outcome !== null && request !== null && (
        <p role="status" className="rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground">
          {outcome === 'approved'
            ? `Approved for a ${lifetimeLabel(
                request.remembered
                  ? request.sessionLifetimes.rememberedSeconds
                  : request.sessionLifetimes.standardSeconds,
              )} session. Return to the runner; it will pick it up.`
            : 'Denied. The runner will not receive a session.'}
        </p>
      )}
    </main>
  );
}

/** The `/device` route: reads the code from the URL and the session from the app context. */
export function BrowserSessionDeviceAuthorizationRoute() {
  const { sharedInstance, sharedInstanceCsrfToken } = useAuth();
  const location = useLocation();
  const userCode = new URLSearchParams(location.search).get('user-code') ?? undefined;
  if (!sharedInstance) {
    return (
      <main className="mx-auto max-w-xl px-5 py-10 text-sm text-muted-foreground">
        Device authorization is only available on a shared instance.
      </main>
    );
  }
  return <BrowserSessionDeviceAuthorization csrfToken={sharedInstanceCsrfToken} initialUserCode={userCode} />;
}
