/**
 * Settings → Remote Access: the Pitlane hub-address field.
 *
 * Split from `RemoteAccessSettingsTab.tsx` so both files stay under the 260-line
 * ceiling. The field is a pure view: the tab owns the config reading, the draft,
 * the busy/notice state and the API calls; this component only renders the
 * source badge, the address input, the env-lock explanation and the
 * Test/Save/Disconnect-first states.
 */
import SettingsRow from '@/modules/settings/ui/SettingsRow';
import { Button } from '@/shared/ui';

import type { RemoteAccessHubConfig, RemoteAccessStatus } from '@/modules/settings/tabs/remoteAccessApi';

export type RemoteAccessHubFieldProps = {
  config: RemoteAccessHubConfig | null;
  draft: string;
  onChange(value: string): void;
  status: RemoteAccessStatus;
  busy: boolean;
  notice: string | null;
  onTest(): void;
  onSave(): void;
  label(key: string, fallback: string): string;
};

export default function RemoteAccessHubField({
  config,
  draft,
  onChange,
  status,
  busy,
  notice,
  onTest,
  onSave,
  label,
}: RemoteAccessHubFieldProps) {
  const editable = config?.editable !== false;
  const source = config?.source ?? 'default';

  return (
    <SettingsRow
      label={label('hub.label', 'Pitlane Hub')}
      description={label('hub.description', 'The Pitlane control plane this instance connects to. Enter an origin or the full /api/connector URL.')}
    >
      <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
        <span
          data-testid="remote-access-hub-source"
          data-source={source}
          className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs font-medium"
        >
          {label(`hub.source.${source}`, source === 'env' ? 'Environment' : source === 'setting' ? 'Saved' : 'Default')}
        </span>
        <input
          data-testid="remote-access-hub-url"
          aria-label={label('hub.label', 'Pitlane Hub')}
          value={draft}
          readOnly={!editable}
          onChange={(event) => onChange(event.target.value)}
          placeholder={config?.defaultHubUrl ?? 'https://hub.cloudpit.dev/api/connector'}
          className="h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-sm disabled:opacity-70 sm:w-96"
          disabled={!editable}
        />
        {!editable && (
          <p data-testid="remote-access-hub-locked" className="max-w-96 text-xs text-muted-foreground">
            {label('hub.locked', 'Managed by PITLANE_BASE_URL on this deployment. Remove the environment override to edit it here.')}
          </p>
        )}
        {editable && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              data-testid="remote-access-hub-test"
              onClick={onTest}
              disabled={busy || draft.trim() === ''}
              className="h-10"
            >
              {label('hub.test', 'Test')}
            </Button>
            <Button
              data-testid="remote-access-hub-save"
              onClick={onSave}
              disabled={busy || status !== 'disconnected' || draft.trim() === ''}
              className="h-10"
            >
              {label('hub.save', 'Save')}
            </Button>
          </div>
        )}
        {editable && status !== 'disconnected' && (
          <p data-testid="remote-access-hub-disconnect-first" className="max-w-96 text-xs text-muted-foreground">
            {label('hub.disconnectFirst', 'Disconnect first to switch hubs.')}
          </p>
        )}
        {notice && (
          <p data-testid="remote-access-hub-notice" className="max-w-96 text-xs text-muted-foreground">{notice}</p>
        )}
      </div>
    </SettingsRow>
  );
}
