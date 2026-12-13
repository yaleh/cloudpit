import { Loader2, Save } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAgyCustomEndpoint } from '@/modules/settings/hooks/useAgyCustomEndpoint';
import { Button, Input } from '@/shared/ui';

/**
 * Settings → Agents → agy → Models: the Gemini-compatible custom endpoint.
 *
 * The panel edits a Cloudpit-owned document that MIRRORS agy's own vocabulary
 * (`modelProvider`, `customModelsConfig.customModels` in object form, `modelName`)
 * plus the base URL agy receives through `GOOGLE_GEMINI_BASE_URL`. Saving projects
 * the agy-facing fields into agy's `settings.json`; the resident launch reads the
 * secret file at spawn time.
 *
 * CUSTOM MODELS ARE NOT EDITED HERE (A decision, 2026-12-08). agy's resident ACP
 * server advertises built-in models and refuses every custom id, so the endpoint
 * configures a ROUTE for a built-in model (modelProvider + baseUrl + secret +
 * built-in modelName) and the picker never offers a custom row. Any legacy
 * `customModels` object is read back and written through unchanged — it is not a
 * selection surface, and deleting it would silently rewrite an operator's file.
 *
 * The secret field is WRITE-ONLY: the reading says only whether one is stored,
 * and a blank field keeps it. `data-agy-endpoint-*` attributes are this panel's
 * declaration of state for the UI scenario and the criterion.
 */
const fieldClass = 'h-9 rounded-lg bg-background font-mono text-xs';

export default function AgyCustomEndpointContent() {
  const { t } = useTranslation('settings');
  const {
    reading,
    draft,
    status,
    error,
    connection,
    connectionError,
    load,
    updateDraft,
    save,
    testConnection,
  } = useAgyCustomEndpoint();
  const busy = status !== 'idle';

  return (
    <div
      className="space-y-6"
      data-agy-endpoint={status}
      data-agy-endpoint-error={error?.kind ?? ''}
      data-agy-endpoint-secret-set={String(reading?.secret.set ?? false)}
    >
      <section className="rounded-2xl border border-border/70 bg-muted/20 p-4 shadow-sm">
        <p className="text-sm font-semibold text-foreground">{t('agyCustomEndpoint.title')}</p>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
          {t('agyCustomEndpoint.description')}
        </p>
        {reading !== null && (
          <p className="mt-2 break-all text-[11px] text-muted-foreground" data-testid="agy-endpoint-path">
            {reading.path}
          </p>
        )}
        {status === 'loading' && (
          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('agyCustomEndpoint.loading')}
          </p>
        )}
        {error?.kind === 'load' && (
          <div role="alert" className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {t('agyCustomEndpoint.loadError', { message: error.message })}
            <Button type="button" variant="ghost" size="sm" className="ml-2 h-7 rounded-lg" onClick={() => void load()}>
              {t('agyCustomEndpoint.retry')}
            </Button>
          </div>
        )}
        {(reading?.warnings.length ?? 0) > 0 && (
          <ul className="mt-3 space-y-1">
            {reading?.warnings.map((warning) => (
              <li key={warning} className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                {warning}
              </li>
            ))}
          </ul>
        )}
      </section>

      {draft !== null && (
        <section className="space-y-3 rounded-2xl border border-border/70 bg-background/70 p-4">
          <label className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <input
              type="checkbox"
              data-agy-endpoint-field="enabled"
              checked={draft.enabled}
              disabled={busy}
              onChange={(event) => updateDraft({ enabled: event.target.checked })}
            />
            {t('agyCustomEndpoint.enabled')}
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-foreground">
              {t('agyCustomEndpoint.endpointId')}
              <Input
                value={draft.id}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="id"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="gemini"
                onChange={(event) => updateDraft({ id: event.target.value })}
              />
            </label>
            <label className="block text-xs font-semibold text-foreground">
              {t('agyCustomEndpoint.modelProvider')}
              <Input
                value={draft.modelProvider}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="modelProvider"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="gemini"
                onChange={(event) => updateDraft({ modelProvider: event.target.value })}
              />
            </label>
            <label className="block text-xs font-semibold text-foreground sm:col-span-2">
              {t('agyCustomEndpoint.baseUrl')}
              <Input
                value={draft.baseUrl}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="baseUrl"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="http://127.0.0.1:4000"
                onChange={(event) => updateDraft({ baseUrl: event.target.value })}
              />
              <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
                {t('agyCustomEndpoint.baseUrlHint')}
              </span>
            </label>
            <label className="block text-xs font-semibold text-foreground">
              {t('agyCustomEndpoint.modelName')}
              <Input
                value={draft.modelName}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="modelName"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="gemini-4-hydrogen-high"
                onChange={(event) => updateDraft({ modelName: event.target.value })}
              />
              <span className="mt-1 block text-[11px] font-normal text-muted-foreground">
                {t('agyCustomEndpoint.modelNameHint')}
              </span>
            </label>
            <label className="block text-xs font-semibold text-foreground">
              {t('agyCustomEndpoint.secretFile')}
              <Input
                value={draft.secretFile}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="secretFile"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('agyCustomEndpoint.secretFilePlaceholder')}
                onChange={(event) => updateDraft({ secretFile: event.target.value })}
              />
            </label>
            <label className="block text-xs font-semibold text-foreground sm:col-span-2">
              {t('agyCustomEndpoint.secret')}
              <Input
                type="password"
                value={draft.secret}
                className={`${fieldClass} mt-1.5`}
                data-agy-endpoint-field="secret"
                data-testid="agy-endpoint-secret"
                disabled={busy}
                autoComplete="new-password"
                placeholder={reading?.secret.set
                  ? t('agyCustomEndpoint.secretStoredPlaceholder')
                  : t('agyCustomEndpoint.secretMissingPlaceholder')}
                onChange={(event) => updateDraft({ secret: event.target.value })}
              />
              <span className="mt-1 block text-[11px] font-normal text-muted-foreground" data-testid="agy-endpoint-secret-set">
                {reading?.secret.set
                  ? t('agyCustomEndpoint.secretStored')
                  : t('agyCustomEndpoint.secretMissing')}
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              className="rounded-xl"
              data-agy-endpoint-save
              disabled={busy}
              onClick={() => void save()}
            >
              {status === 'saving'
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <Save className="h-4 w-4" />}
              {t('agyCustomEndpoint.save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="rounded-xl"
              data-agy-endpoint-reload
              disabled={busy}
              onClick={() => void load()}
            >
              {t('agyCustomEndpoint.reload')}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="rounded-xl"
              data-agy-endpoint-test
              disabled={busy || reading === null || !reading.secret.set}
              onClick={() => void testConnection()}
            >
              {status === 'testing'
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : null}
              {t('agyCustomEndpoint.testConnection')}
            </Button>
          </div>

          {error?.kind === 'conflict' && (
            <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {t('agyCustomEndpoint.conflict')}
            </p>
          )}
          {error?.kind === 'save' && (
            <p role="alert" data-testid="agy-endpoint-save-error" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {t('agyCustomEndpoint.saveError', { message: error.message })}
            </p>
          )}
          {connectionError !== null && (
            <p role="alert" data-testid="agy-endpoint-connection-error" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {t('agyCustomEndpoint.connectionError', { message: connectionError })}
            </p>
          )}
          {connection !== null && (
            <div
              data-testid="agy-endpoint-probe"
              data-agy-endpoint-probe={connection.ok ? 'ok' : 'failed'}
              className={`rounded-xl border px-3 py-2 text-xs ${
                connection.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
              }`}
            >
              <p className="font-semibold">
                {connection.ok
                  ? t('agyCustomEndpoint.probeOk')
                  : t('agyCustomEndpoint.probeFailed')}
                {' · '}
                {connection.latencyMs}ms
              </p>
              <p className="mt-1 break-all font-mono text-[11px]">{connection.requestPath}</p>
              {connection.model !== '' && (
                <p className="mt-1 text-[11px]">{t('agyCustomEndpoint.probeModel', { model: connection.model })}</p>
              )}
              {connection.responseText !== null && (
                <p className="mt-1 break-all text-[11px]">{t('agyCustomEndpoint.probeResponse', { text: connection.responseText })}</p>
              )}
              {connection.error !== null && (
                <p className="mt-1 break-all text-[11px]">{connection.error}</p>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
