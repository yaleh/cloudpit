import { useEffect, useState } from 'react';
import { ExternalLink, Globe, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/ui/SettingsCard';
import SettingsRow from '@/modules/settings/ui/SettingsRow';
import SettingsSection from '@/modules/settings/ui/SettingsSection';
import { authenticatedFetch } from '@/shared/api';
import { errorMessage } from '@/shared/utils';
import { Button } from '@/shared/ui';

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

async function requestJson<T>(path: string, init?: Parameters<typeof authenticatedFetch>[1]): Promise<T> {
  // The remote-access routes are mounted behind `authenticateToken`, so this
  // must go through the same bearer/refresh plumbing as every other API call. A
  // raw fetch here sends no Authorization header and every action (including the
  // initial status read) answers 401.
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

const defaultRemoteAccessApi: RemoteAccessApi = {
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

type RemoteAccessSettingsTabProps = {
  /** Test seam: defaults to the /api/remote-access endpoints. */
  api?: RemoteAccessApi;
  /** Test seam: defaults to window.open(..., '_blank'). */
  openBrowser?: (url: string) => void;
};

/**
 * Settings → Remote Access: connect this instance to Cloudpit Hub over Device Flow,
 * show the signed-in URL/QR and tunnel health, and disconnect. The tab renders a
 * whitelisted view model only, so tunnelToken/instanceSecret can never reach the DOM.
 */
export default function RemoteAccessSettingsTab({
  api = defaultRemoteAccessApi,
  openBrowser,
}: RemoteAccessSettingsTabProps) {
  const { t } = useTranslation('settings');
  const openUrl = openBrowser ?? ((url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  });
  const [snapshot, setSnapshot] = useState<RemoteAccessSnapshot>({ status: 'disconnected' });
  const [pending, setPending] = useState<RemoteAccessAuthorization | null>(null);
  const [busy, setBusy] = useState(false);
  const [hubConfig, setHubConfig] = useState<RemoteAccessHubConfig | null>(null);
  const [hubDraft, setHubDraft] = useState('');
  const [hubBusy, setHubBusy] = useState(false);
  const [hubNotice, setHubNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.status().then((next) => { if (active) setSnapshot(next); }).catch((error: unknown) => {
      if (active) setSnapshot({ status: 'disconnected', lastError: errorMessage(error) });
    });
    // The hub address is a separate reading: a server that predates it (or a
    // transient failure) must not stop the status surface from rendering.
    void api.config().then((next) => {
      if (!active) return;
      setHubConfig(next);
      setHubDraft((current) => (current === '' ? next.hubUrl : current));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [api]);

  useEffect(() => {
    if (!pending) return undefined;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const delayMs = Math.max(1, pending.intervalSeconds ?? 5) * 1000;
    const pollOnce = async () => {
      try {
        const next = await api.poll();
        if (!active) return;
        if (next.status === 'pending') {
          timer = setTimeout(() => { void pollOnce(); }, delayMs);
          return;
        }
        setPending(null);
        setSnapshot(next);
      } catch (error) {
        if (!active) return;
        setPending(null);
        setSnapshot({ status: 'disconnected', lastError: errorMessage(error) });
      }
    };
    timer = setTimeout(() => { void pollOnce(); }, delayMs);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [pending, api]);

  const handleConnect = async () => {
    setBusy(true);
    setSnapshot((prev) => ({ ...prev, lastError: null }));
    try {
      const authorization = await api.connect();
      setPending(authorization);
      const target = authorization.verificationUriComplete || authorization.verificationUri;
      if (target) openUrl(target);
    } catch (error) {
      setSnapshot({ status: 'disconnected', lastError: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const next = await api.disconnect();
      setPending(null);
      setSnapshot(next);
    } catch (error) {
      setSnapshot((prev) => ({ ...prev, lastError: errorMessage(error) }));
    } finally {
      setBusy(false);
    }
  };

  const hubEditable = hubConfig?.editable !== false;

  const handleTestHub = async () => {
    setHubBusy(true);
    setHubNotice(null);
    try {
      const probe = await api.testConfig(hubDraft.trim());
      setHubNotice(probe.reachable
        ? label('hub.reachable', 'Hub reachable')
        : label('hub.unreachable', 'Hub unreachable'));
    } catch (error) {
      setHubNotice(errorMessage(error));
    } finally {
      setHubBusy(false);
    }
  };

  const handleSaveHub = async () => {
    setHubBusy(true);
    setHubNotice(null);
    try {
      const next = await api.saveConfig({ hubUrl: hubDraft.trim() });
      setHubConfig(next);
      setHubDraft(next.hubUrl);
      setPending(null);
      setSnapshot({ status: 'disconnected' });
      setHubNotice(label('hub.saved', 'Hub URL saved. Connect to enroll on this hub.'));
    } catch (error) {
      setHubNotice(errorMessage(error));
    } finally {
      setHubBusy(false);
    }
  };

  const status: RemoteAccessStatus = pending ? 'pending' : snapshot.status;
  const label = (key: string, fallback: string, options?: Record<string, string>) => (
    t(`remoteAccess.${key}`, { defaultValue: fallback, ...options })
  );
  const connected = status === 'connected';
  const online = snapshot.cloudflaredState === 'online';
  const statusLabel = label(`status.${status}`, status === 'connected' ? 'Connected' : status === 'pending' ? 'Waiting for approval' : status === 'revoked' ? 'Revoked' : 'Not connected');

  return (
    <div className="space-y-6" data-testid="remote-access-settings" data-remote-status={status}>
      <SettingsSection
        title={label('title', 'Remote access')}
        description={label('description', 'Reach this Cloudpit instance from the internet through a Cloudflare Tunnel managed by Cloudpit Hub.')}
      >
        <SettingsCard divided>
          <SettingsRow label={label('statusLabel', 'Status')}>
            <span data-testid="remote-access-status" data-status={status} className="inline-flex items-center gap-2 rounded-full border border-border px-3 py-1 text-xs font-medium">
              {status === 'connected' ? <Wifi className="h-3.5 w-3.5" /> : status === 'revoked' ? <ShieldAlert className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {statusLabel}
            </span>
          </SettingsRow>
          <SettingsRow
            label={label('hub.label', 'Pitlane Hub')}
            description={label('hub.description', 'The Pitlane control plane this instance connects to. Enter an origin or the full /api/connector URL.')}
          >
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
              <span
                data-testid="remote-access-hub-source"
                data-source={hubConfig?.source ?? 'default'}
                className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs font-medium"
              >
                {label(`hub.source.${hubConfig?.source ?? 'default'}`, hubConfig?.source === 'env' ? 'Environment' : hubConfig?.source === 'setting' ? 'Saved' : 'Default')}
              </span>
              <input
                data-testid="remote-access-hub-url"
                aria-label={label('hub.label', 'Pitlane Hub')}
                value={hubDraft}
                readOnly={!hubEditable}
                onChange={(event) => setHubDraft(event.target.value)}
                placeholder={hubConfig?.defaultHubUrl ?? 'https://hub.cloudpit.dev/api/connector'}
                className="h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-sm disabled:opacity-70 sm:w-96"
                disabled={!hubEditable}
              />
              {!hubEditable && (
                <p data-testid="remote-access-hub-locked" className="max-w-96 text-xs text-muted-foreground">
                  {label('hub.locked', 'Managed by PITLANE_BASE_URL on this deployment. Remove the environment override to edit it here.')}
                </p>
              )}
              {hubEditable && (
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    data-testid="remote-access-hub-test"
                    onClick={() => { void handleTestHub(); }}
                    disabled={hubBusy || hubDraft.trim() === ''}
                    className="h-10"
                  >
                    {label('hub.test', 'Test')}
                  </Button>
                  <Button
                    data-testid="remote-access-hub-save"
                    onClick={() => { void handleSaveHub(); }}
                    disabled={hubBusy || status !== 'disconnected' || hubDraft.trim() === ''}
                    className="h-10"
                  >
                    {label('hub.save', 'Save')}
                  </Button>
                </div>
              )}
              {hubEditable && status !== 'disconnected' && (
                <p data-testid="remote-access-hub-disconnect-first" className="max-w-96 text-xs text-muted-foreground">
                  {label('hub.disconnectFirst', 'Disconnect first to switch hubs.')}
                </p>
              )}
              {hubNotice && (
                <p data-testid="remote-access-hub-notice" className="max-w-96 text-xs text-muted-foreground">{hubNotice}</p>
              )}
            </div>
          </SettingsRow>
          {status === 'disconnected' && (
            <SettingsRow
              label={label('connectLabel', 'Enable remote access')}
              description={label('connectHint', 'Sign in on Cloudpit Hub to authorize this instance.')}
            >
              <Button
                data-testid="remote-access-connect"
                onClick={() => { void handleConnect(); }}
                disabled={busy}
                className="h-11 w-full sm:w-auto"
              >
                <Globe className="h-4 w-4" />
                {label('connect', 'Connect')}
              </Button>
            </SettingsRow>
          )}
          {pending && (
            <div className="space-y-3 px-4 py-4" data-testid="remote-access-pending">
              <div className="text-sm font-medium text-foreground">{label('pendingTitle', 'Enter this code on Cloudpit Hub')}</div>
              <code data-testid="remote-access-user-code" className="inline-block rounded-lg border border-border bg-muted px-3 py-2 font-mono text-lg tracking-widest">
                {pending.userCode}
              </code>
              <div className="break-all text-sm text-muted-foreground" data-testid="remote-access-verification-url">{pending.verificationUri}</div>
              <Button
                variant="outline"
                data-testid="remote-access-open-browser"
                onClick={() => openUrl(pending.verificationUriComplete || pending.verificationUri)}
                className="h-11 w-full sm:w-auto"
              >
                <ExternalLink className="h-4 w-4" />
                {label('openBrowser', 'Open browser')}
              </Button>
            </div>
          )}
          {connected && (
            <div className="space-y-4 px-4 py-4" data-testid="remote-access-connected">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="text-sm font-medium text-foreground">{label('publicUrlLabel', 'Public URL')}</div>
                  <code data-testid="remote-access-public-url" className="block break-all rounded-lg border border-border bg-muted px-3 py-2 font-mono text-sm">
                    {snapshot.publicUrl}
                  </code>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span
                      data-testid="remote-access-connection-state"
                      data-connection-state={online ? 'online' : 'offline'}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs font-medium"
                    >
                      {online ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
                      {online ? label('online', 'Online') : label('offline', 'Offline')}
                    </span>
                    <span data-testid="remote-access-cloudflared-version" className="text-muted-foreground">
                      {label('cloudflaredVersion', 'cloudflared')}: {snapshot.cloudflaredVersion || label('unknown', 'unknown')}
                    </span>
                  </div>
                </div>
                {snapshot.qrCodeDataUrl && (
                  <img
                    data-testid="remote-access-qr"
                    src={snapshot.qrCodeDataUrl}
                    alt={label('qrAlt', `QR code for ${snapshot.publicUrl ?? ''}`)}
                    className="h-40 w-40 max-w-full self-center rounded-lg border border-border bg-white p-2 sm:self-start"
                  />
                )}
              </div>
              <Button
                variant="outline"
                data-testid="remote-access-disconnect"
                onClick={() => { void handleDisconnect(); }}
                disabled={busy}
                className="h-11 w-full sm:w-auto"
              >
                {label('disconnect', 'Disconnect')}
              </Button>
            </div>
          )}
          {status === 'revoked' && (
            <div data-testid="remote-access-revoked" className="space-y-3 px-4 py-4 text-sm">
              <div className="font-medium text-destructive">{label('revokedTitle', 'Remote access was revoked')}</div>
              <p className="text-muted-foreground">{label('revokedNotice', 'The control plane revoked this instance. Local credentials are no longer used; re-enroll to restore remote access.')}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  data-testid="remote-access-reconnect"
                  onClick={() => { void handleConnect(); }}
                  disabled={busy}
                  className="h-11 w-full sm:w-auto"
                >
                  <Globe className="h-4 w-4" />
                  {label('reconnect', 'Reconnect')}
                </Button>
                <Button
                  variant="outline"
                  data-testid="remote-access-disconnect"
                  onClick={() => { void handleDisconnect(); }}
                  disabled={busy}
                  className="h-11 w-full sm:w-auto"
                >
                  {label('disconnect', 'Disconnect')}
                </Button>
              </div>
            </div>
          )}
          {snapshot.lastError && (
            <div data-testid="remote-access-last-error" className="px-4 py-3 text-sm text-destructive">
              {snapshot.lastError}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}
