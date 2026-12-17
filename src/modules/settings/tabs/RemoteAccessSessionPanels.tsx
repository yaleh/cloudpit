/**
 * Settings → Remote Access: the pending and connected panels.
 *
 * Split from `RemoteAccessSettingsTab.tsx` so the tab stays under the 260-line
 * ceiling. Both panels are pure views over the whitelisted snapshot; the tab owns
 * polling, the API calls and the busy state.
 */
import { ExternalLink, Wifi, WifiOff } from 'lucide-react';

import { Button } from '@/shared/ui';

import type { RemoteAccessAuthorization, RemoteAccessSnapshot } from '@/modules/settings/tabs/remoteAccessApi';

type Label = (key: string, fallback: string) => string;

export function RemoteAccessPendingPanel({
  pending,
  openUrl,
  label,
}: {
  pending: RemoteAccessAuthorization;
  openUrl(url: string): void;
  label: Label;
}) {
  return (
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
  );
}

export function RemoteAccessConnectedPanel({
  snapshot,
  online,
  busy,
  onDisconnect,
  label,
}: {
  snapshot: RemoteAccessSnapshot;
  online: boolean;
  busy: boolean;
  onDisconnect(): void;
  label: Label;
}) {
  return (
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
        onClick={onDisconnect}
        disabled={busy}
        className="h-11 w-full sm:w-auto"
      >
        {label('disconnect', 'Disconnect')}
      </Button>
    </div>
  );
}
