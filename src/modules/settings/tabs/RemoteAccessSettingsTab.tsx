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

export type RemoteAccessApi = {
  status(): Promise<RemoteAccessSnapshot>;
  connect(): Promise<RemoteAccessAuthorization>;
  poll(): Promise<RemoteAccessSnapshot>;
  disconnect(): Promise<RemoteAccessSnapshot>;
};

async function requestJson<T>(path: string, init?: Parameters<typeof authenticatedFetch>[1]): Promise<T> {
  // The four remote-access routes are mounted behind `authenticateToken`, so
  // this must go through the same bearer/refresh plumbing as every other API
  // call. A raw fetch here sends no Authorization header and every action
  // (including the initial status read) answers 401.
  const response = await authenticatedFetch(path, {
    credentials: 'same-origin',
    ...init,
  });
  if (!response.ok) throw new Error(`Remote access request failed (${response.status})`);
  return (await response.json()) as T;
}

const defaultRemoteAccessApi: RemoteAccessApi = {
  status: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/status'),
  connect: () => requestJson<RemoteAccessAuthorization>('/api/remote-access/connect', { method: 'POST' }),
  poll: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/poll', { method: 'POST' }),
  disconnect: () => requestJson<RemoteAccessSnapshot>('/api/remote-access/disconnect', { method: 'POST' }),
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

  useEffect(() => {
    let active = true;
    void api.status().then((next) => { if (active) setSnapshot(next); }).catch((error: unknown) => {
      if (active) setSnapshot({ status: 'disconnected', lastError: errorMessage(error) });
    });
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
              <Button
                data-testid="remote-access-reconnect"
                onClick={() => { void handleConnect(); }}
                disabled={busy}
                className="h-11 w-full sm:w-auto"
              >
                <Globe className="h-4 w-4" />
                {label('reconnect', 'Reconnect')}
              </Button>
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
