import { Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAgyCustomEndpoint } from '@/modules/settings/hooks/useAgyCustomEndpoint';
import { Button, Input } from '@/shared/ui';

/**
 * Settings → Agents → agy → Models: the Gemini-compatible custom endpoint.
 *
 * The panel edits a Cloudpit-owned document that MIRRORS agy's own vocabulary
 * (`modelProvider`, `customModelsConfig.customModels` in object form, `modelName`) plus the
 * base URL agy receives through `GOOGLE_GEMINI_BASE_URL`. Saving projects the agy-facing
 * fields into agy's `settings.json`; the resident launch reads the secret file at spawn time.
 *
 * The secret field is WRITE-ONLY: the reading says only whether one is stored, and a blank
 * field keeps it. `data-agy-endpoint-*` attributes are this panel's declaration of state for
 * the UI scenario and the criterion.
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
    updateCustomModel,
    addCustomModel,
    removeCustomModel,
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
      data-agy-endpoint-models={String(draft?.customModels.length ?? 0)}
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
                placeholder="v41"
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

          <div className="rounded-xl border border-border/70 bg-muted/10 p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-foreground">{t('agyCustomEndpoint.customModels')}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {t('agyCustomEndpoint.customModelsHint')}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-xl"
                data-agy-endpoint-add-model
                disabled={busy}
                onClick={addCustomModel}
              >
                <Plus className="h-3.5 w-3.5" />
                {t('agyCustomEndpoint.addModel')}
              </Button>
            </div>

            {draft.customModels.length === 0 && (
              <p className="mt-3 text-[11px] text-muted-foreground">{t('agyCustomEndpoint.noModels')}</p>
            )}
            <div className="mt-3 space-y-3">
              {draft.customModels.map((row, index) => (
                <div
                  key={`${index}:${row.key}`}
                  className="grid gap-2 rounded-lg border border-border/60 bg-background/70 p-3 sm:grid-cols-5"
                  data-agy-endpoint-model-index={index}
                >
                  <label className="block text-[11px] font-semibold text-foreground">
                    {t('agyCustomEndpoint.modelId')}
                    <Input
                      value={row.key}
                      className={`${fieldClass} mt-1`}
                      data-agy-endpoint-model-field="key"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="v41"
                      onChange={(event) => updateCustomModel(index, { key: event.target.value })}
                    />
                  </label>
                  <label className="block text-[11px] font-semibold text-foreground">
                    {t('agyCustomEndpoint.modelLabel')}
                    <Input
                      value={row.label}
                      className={`${fieldClass} mt-1`}
                      data-agy-endpoint-model-field="label"
                      disabled={busy}
                      autoComplete="off"
                      placeholder="V4.1 Flash"
                      onChange={(event) => updateCustomModel(index, { label: event.target.value })}
                    />
                  </label>
                  <label className="block text-[11px] font-semibold text-foreground sm:col-span-2">
                    {t('agyCustomEndpoint.modelUrl')}
                    <Input
                      value={row.modelName}
                      className={`${fieldClass} mt-1`}
                      data-agy-endpoint-model-field="modelName"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="gemini-api://v4.1flash"
                      onChange={(event) => updateCustomModel(index, { modelName: event.target.value })}
                    />
                  </label>
                  <div className="flex items-end gap-1">
                    <label className="block flex-1 text-[11px] font-semibold text-foreground">
                      {t('agyCustomEndpoint.thinkingLevel')}
                      <Input
                        value={row.thinkingLevel}
                        className={`${fieldClass} mt-1`}
                        data-agy-endpoint-model-field="thinkingLevel"
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="high"
                        onChange={(event) => updateCustomModel(index, { thinkingLevel: event.target.value })}
                      />
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      aria-label={t('agyCustomEndpoint.removeModel', { index: index + 1 })}
                      data-agy-endpoint-remove-model={index}
                      disabled={busy}
                      onClick={() => removeCustomModel(index)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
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
          {error?.kind === 'draft' && (
            <p role="alert" data-testid="agy-endpoint-draft-error" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error.message}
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
