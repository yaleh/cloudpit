import { Loader2, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useDshProfileSettings } from '@/modules/settings/hooks/useDshProfileSettings';
import { Button, Input } from '@/shared/ui';

const fieldClass = 'mt-1.5 h-9 rounded-md bg-background font-mono text-xs';

export default function DshProfileSettingsContent() {
  const { t } = useTranslation('settings');
  const { reading, kind, baseURL, model, apiKey, status, error, update, load, save } = useDshProfileSettings();
  const busy = status !== 'ready';

  return (
    <section
      className="space-y-4 border-b border-border/70 pb-5"
      data-dsh-profile-status={reading === null && error ? 'error' : status}
      data-dsh-profile-path={reading?.path ?? ''}
    >
      <div>
        <h3 className="text-sm font-semibold text-foreground">{t('dshProfile.title')}</h3>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">{t('dshProfile.description')}</p>
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{t('dshProfile.serviceScopeWarning')}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t('dshProfile.nextHostNotice')}</p>
      </div>

      {status === 'loading' && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />{t('dshProfile.loading')}
        </p>
      )}
      {error !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-l-2 border-destructive px-3 py-2 text-xs text-destructive">
          <span>{t('dshProfile.error', { message: error })}</span>
          <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => void load()}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" />{t('dshProfile.reload')}
          </Button>
        </div>
      )}
      {reading !== null && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-foreground">
              {t('dshProfile.endpointMode')}
              <select
                className={`${fieldClass} block w-full rounded-md border border-input px-3`}
                data-dsh-profile-field="kind"
                value={kind}
                disabled={busy}
                onChange={(event) => update({ kind: event.target.value as 'official' | 'litellm' })}
              >
                <option value="official">{t('dshProfile.official')}</option>
                <option value="litellm">{t('dshProfile.litellm')}</option>
              </select>
            </label>
            {kind === 'litellm' ? (
              <label className="block text-xs font-medium text-foreground">
                {t('dshProfile.baseURL')}
                <Input
                  className={fieldClass}
                  data-dsh-profile-field="baseURL"
                  value={baseURL}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://litellm.example/v1"
                  onChange={(event) => update({ baseURL: event.target.value })}
                />
              </label>
            ) : (
              <div className="text-xs font-medium text-foreground">
                {t('dshProfile.baseURL')}
                <p className="mt-2 break-all font-mono text-xs text-muted-foreground">https://api.deepseek.com/anthropic</p>
              </div>
            )}
            <label className="block text-xs font-medium text-foreground">
              {t('dshProfile.model')}
              <Input
                className={fieldClass}
                data-dsh-profile-field="model"
                value={model}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => update({ model: event.target.value })}
              />
            </label>
            <label className="block text-xs font-medium text-foreground">
              {t('dshProfile.apiKey')}
              <Input
                className={fieldClass}
                data-dsh-profile-field="apiKey"
                type="password"
                value={apiKey}
                disabled={busy}
                autoComplete="new-password"
                spellCheck={false}
                onChange={(event) => update({ apiKey: event.target.value })}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span data-dsh-profile-credential={reading.credential.set ? 'set' : 'missing'} className="text-muted-foreground">
              {reading.credential.set ? t('dshProfile.credentialStored') : t('dshProfile.credentialMissing')}
            </span>
            {reading.warnings.map((warning) => <span key={warning} role="status" className="text-amber-700 dark:text-amber-300">{warning}</span>)}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>
              {status === 'saving' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              {t('dshProfile.save')}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || !reading.credential.set} onClick={() => void save(true)}>
              <Trash2 className="mr-2 h-4 w-4" />{t('dshProfile.removeKey')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
