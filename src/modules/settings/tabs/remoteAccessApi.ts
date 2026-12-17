/**
 * The `/api/remote-access/*` transport and view-model types for the Settings tab
 * (split out of `RemoteAccessSettingsTab.tsx` to keep each file under the
 * 260-line new-file ceiling).
 *
 * Every call goes through `authenticatedFetch`: the routes are mounted behind
 * `authenticateToken`, so a raw `fetch` sends no Authorization header and the
 * initial status read alone would answer 401.
 */
import { authenticatedFetch } from '@/shared/api';

export type RemoteAccessStatus = 'disconnected' | 'pending' | 'connected' | 'revoked';

/** The safe view model the tab renders. Secrets are never part of this shape. */
export type RemoteAccessSnapshot = {
  status: RemoteAccessStatus;
  publicUrl?: string | null;
  qrCodeDataUrl?: string | null;
  cloudflaredState?: string | null;
  cloudflaredVersion?: string | null;
  lastError?: string | null;
};

export type RemoteAccessAuthorization = {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  intervalSeconds?: number;
  expiresInSeconds?: number;
};

/** Where the effective hub address came from (`env` is the operator lock). */
export type RemoteAccessHubSource = 'env' | 'setting' | 'default';

/** The safe hub-config view model; `problems` deliberately stays server-side. */
export type RemoteAccessHubConfig = {
  hubUrl: string;
  hubOrigin: string;
  source: RemoteAccessHubSource;
  editable: boolean;
  defaultHubUrl: string;
  savedHubUrl: string | null;
};

export type RemoteAccessHubProbe = {
  hubUrl: string;
  hubOrigin: string;
  reachable: boolean;
};

export type RemoteAccessApi = {
  status(): Promise<RemoteAccessSnapshot>;
  connect(): Promise<RemoteAccessAuthorization>;
  poll(): Promise<RemoteAccessSnapshot>;
  disconnect(): Promise<RemoteAccessSnapshot>;
  config(): Promise<RemoteAccessHubConfig>;
  saveConfig(input: { hubUrl: string; force?: boolean }): Promise<RemoteAccessHubConfig>;
  testConfig(hubUrl: string): Promise<RemoteAccessHubProbe>;
};

export async function requestJson<T>(
  path: string,
  init?: Parameters<typeof authenticatedFetch>[1],
): Promise<T> {
  const response = await authenticatedFetch(path, {
    credentials: 'same-origin',
    ...init,
  });
  if (!response.ok) {
    let message = `Remote access request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: { message?: unknown } };
      if (typeof payload?.error?.message === 'string') message = payload.error.message;
    } catch {
      // A non-JSON error body keeps the status-line message.
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export const defaultRemoteAccessApi: RemoteAccessApi = {
  status: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/status'),
  connect: () => requestJson<RemoteAccessAuthorization>('/api/remote-access/connect', { method: 'POST' }),
  poll: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/poll', { method: 'POST' }),
  disconnect: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/disconnect', { method: 'POST' }),
  config: () => requestJson<RemoteAccessHubConfig>('/api/remote-access/config'),
  saveConfig: (input) => requestJson<RemoteAccessHubConfig>('/api/remote-access/config', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }),
  testConfig: (hubUrl) => requestJson<RemoteAccessHubProbe>('/api/remote-access/config/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hubUrl }),
  }),
};
