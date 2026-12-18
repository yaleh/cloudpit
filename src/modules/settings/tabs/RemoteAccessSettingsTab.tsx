import { useEffect, useState } from 'react';
import { Globe, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import SettingsCard from '@/modules/settings/ui/SettingsCard';
import SettingsRow from '@/modules/settings/ui/SettingsRow';
import SettingsSection from '@/modules/settings/ui/SettingsSection';
import { errorMessage } from '@/shared/utils';
import { Button } from '@/shared/ui';

import {
  defaultRemoteAccessApi,
  type RemoteAccessApi,
  type RemoteAccessAuthorization,
  type RemoteAccessHubConfig,
  type RemoteAccessSnapshot,
  type RemoteAccessStatus,
} from '@/modules/settings/tabs/remoteAccessApi';
import RemoteAccessHubField from '@/modules/settings/tabs/RemoteAccessHubField';
import { RemoteAccessConnectedPanel, RemoteAccessPendingPanel } from '@/modules/settings/tabs/RemoteAccessSessionPanels';

export type {
  RemoteAccessApi,
  RemoteAccessAuthorization,
  RemoteAccessHubConfig,
  RemoteAccessHubProbe,
  RemoteAccessHubSource,
  RemoteAccessSnapshot,
  RemoteAccessStatus,
} from '@/modules/settings/tabs/remoteAccessApi';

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
          <RemoteAccessHubField
            config={hubConfig}
            draft={hubDraft}
            onChange={setHubDraft}
            status={status}
            busy={hubBusy}
            notice={hubNotice}
            onTest={() => { void handleTestHub(); }}
            onSave={() => { void handleSaveHub(); }}
            label={label}
          />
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
            <RemoteAccessPendingPanel pending={pending} openUrl={openUrl} label={label} />
          )}
          {connected && (
            <RemoteAccessConnectedPanel
              snapshot={snapshot}
              online={online}
              busy={busy}
              onDisconnect={() => { void handleDisconnect(); }}
              label={label}
            />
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
