import { Loader2, Plus, RefreshCw, Save, Trash2, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useCodebuddyModels } from '@/modules/settings/hooks/useCodebuddyModels';
import type { CodebuddyModelDraft } from '@/modules/settings/utils/codebuddyModelsController';
import { Button, Input } from '@/shared/ui';

/**
 * Settings → Agents → CodeBuddy → Models: the direct editor for CodeBuddy's OWN
 * user-level `models.json`.
 *
 * WHY THIS EXISTS. CodeBuddy's CLI reads `~/.codebuddy/models.json` (or
 * `<CODEBUDDY_CONFIG_DIR>/models.json`) and advertises those entries over ACP as
 * `custom-<vendor>:<id>`; the project-level file is not read over `--acp`. Before
 * this panel there was no way to manage the file Cloudpit's sessions actually use.
 *
 * THE FILE IS OS-USER-GLOBAL. Every Cloudpit account served by this OS user shares
 * this one model list and these keys. The two warnings below are part of the
 * contract (and AC10 of the document), not decoration.
 *
 * THE SECRET IS WRITE-ONLY. A stored key is shown only as "stored" (or as its
 * `${ENV}` reference); the password box starts empty and a blank save keeps the
 * stored value. Saving applies to NEW sessions / new hosts; a resident host keeps
 * the catalog it already advertised until it is restarted — the notice below says
 * so.
 */
const fieldClass = 'mt-1.5 h-9 rounded-md bg-background font-mono text-xs';

export default function CodebuddyModelsContent() {
  const { t } = useTranslation('settings');
  const { snapshot, load, addDraft, updateDraft, removeDraft, save, testModel } = useCodebuddyModels();
  const { reading, drafts, status, error } = snapshot;
  const busy = status !== 'ready';

  const field = (
    draft: CodebuddyModelDraft,
    index: number,
    key: keyof CodebuddyModelDraft,
    label: string,
    options: { type?: string; placeholder?: string; testId?: string } = {},
  ) => (
    <label className="block text-xs font-medium text-foreground">
      {label}
      <Input
        className={fieldClass}
        data-codebuddy-model-field={key}
        data-testid={options.testId}
        type={options.type}
        value={String(draft[key] ?? '')}
        placeholder={options.placeholder}
        disabled={busy}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => updateDraft(index, { [key]: event.target.value } as Partial<CodebuddyModelDraft>)}
      />
    </label>
  );

  const toggle = (
    draft: CodebuddyModelDraft,
    index: number,
    key: 'supportsToolCall' | 'supportsImages' | 'supportsReasoning',
    label: string,
  ) => (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input
        type="checkbox"
        data-codebuddy-model-field={key}
        checked={draft[key]}
        disabled={busy}
        onChange={(event) => updateDraft(index, { [key]: event.target.checked })}
      />
      {label}
    </label>
  );

  return (
    <section
      className="space-y-4 border-b border-border/70 pb-5"
      data-testid="codebuddy-models-panel"
      data-codebuddy-models-status={reading === null && error ? 'error' : status}
      data-codebuddy-models-path={reading?.path ?? ''}
    >
      <div>
        <h3 className="text-sm font-semibold text-foreground">{t('codebuddyModels.title')}</h3>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
          {t('codebuddyModels.description')}
        </p>
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300" data-testid="codebuddy-models-single-operator">
          {t('codebuddyModels.singleOperatorWarning')}
        </p>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300" data-testid="codebuddy-models-shared">
          {t('codebuddyModels.sharedWarning')}
        </p>
        <p className="mt-1 text-xs text-muted-foreground" data-testid="codebuddy-models-next-session">
          {t('codebuddyModels.nextSessionNotice')}
        </p>
      </div>

      {status === 'loading' && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />{t('codebuddyModels.loading')}
        </p>
      )}

      {error !== null && (
        <div
          role="alert"
          data-testid={error.kind === 'conflict' ? 'codebuddy-models-conflict' : 'codebuddy-models-error'}
          className="border-l-2 border-destructive px-3 py-2 text-xs text-destructive"
        >
          <p>
            {error.kind === 'conflict'
              ? t('codebuddyModels.conflict', { message: error.message })
              : t('codebuddyModels.error', { message: error.message })}
          </p>
          <Button type="button" variant="ghost" size="sm" className="mt-1 h-7" onClick={() => void load()}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" />{t('codebuddyModels.reload')}
          </Button>
        </div>
      )}

      {reading !== null && (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>
              {t('codebuddyModels.pathLabel')}{' '}
              <span data-testid="codebuddy-models-path" className="break-all font-mono text-foreground">{reading.path}</span>
            </span>
            <span>
              {t('codebuddyModels.modeLabel')}{' '}
              <span data-testid="codebuddy-models-mode" className="font-mono text-foreground">{reading.mode ?? '—'}</span>
            </span>
            <span>
              {t('codebuddyModels.versionLabel')}{' '}
              <span data-testid="codebuddy-models-version" className="font-mono text-foreground">{reading.version}</span>
            </span>
            {!reading.exists && (
              <span data-testid="codebuddy-models-missing" className="text-muted-foreground">
                {t('codebuddyModels.fileMissing')}
              </span>
            )}
          </div>

          {reading.warnings.map((warning) => (
            <p key={warning} role="status" className="text-xs text-amber-700 dark:text-amber-300">
              {warning}
            </p>
          ))}

          {drafts.map((draft, index) => (
            <div
              key={`${draft.id}-${index}`}
              data-testid="codebuddy-model-row"
              data-codebuddy-model-id={draft.id}
              className="space-y-3 rounded-md border border-border/70 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-foreground">
                  {draft.id === '' ? t('codebuddyModels.newModel') : draft.id}
                </span>
                <div className="flex items-center gap-2">
                  <span
                    data-testid="codebuddy-model-key-state"
                    className="text-xs text-muted-foreground"
                  >
                    {draft.apiKeySet ? t('codebuddyModels.keyStored') : t('codebuddyModels.keyMissing')}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7"
                    data-testid="codebuddy-model-test"
                    disabled={busy || draft.id.trim() === '' || !draft.apiKeySet}
                    onClick={() => void testModel(draft.id)}
                  >
                    <Zap className="mr-1 h-3.5 w-3.5" />{t('codebuddyModels.test')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-destructive"
                    data-testid="codebuddy-model-remove"
                    disabled={busy}
                    onClick={() => removeDraft(index)}
                  >
                    <Trash2 className="mr-1 h-3.5 w-3.5" />{t('codebuddyModels.remove')}
                  </Button>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {field(draft, index, 'id', t('codebuddyModels.modelId'), { testId: 'codebuddy-model-id' })}
                {field(draft, index, 'name', t('codebuddyModels.name'), { testId: 'codebuddy-model-name' })}
                {field(draft, index, 'vendor', t('codebuddyModels.vendor'), { testId: 'codebuddy-model-vendor' })}
                {field(draft, index, 'url', t('codebuddyModels.url'), {
                  testId: 'codebuddy-model-url',
                  placeholder: 'http://127.0.0.1:26510/v1/chat/completions',
                })}
                <label className="block text-xs font-medium text-foreground">
                  {t('codebuddyModels.apiKey')}
                  <Input
                    className={fieldClass}
                    data-codebuddy-model-field="apiKey"
                    data-testid="codebuddy-model-api-key"
                    type="password"
                    value={draft.apiKey}
                    placeholder={draft.apiKeyRef ?? (draft.apiKeySet ? t('codebuddyModels.keyStoredPlaceholder') : '')}
                    disabled={busy}
                    autoComplete="new-password"
                    spellCheck={false}
                    onChange={(event) => updateDraft(index, { apiKey: event.target.value })}
                  />
                </label>
                {field(draft, index, 'maxInputTokens', t('codebuddyModels.maxInputTokens'), {
                  testId: 'codebuddy-model-max-input',
                })}
                {field(draft, index, 'maxOutputTokens', t('codebuddyModels.maxOutputTokens'), {
                  testId: 'codebuddy-model-max-output',
                })}
                {field(draft, index, 'temperature', t('codebuddyModels.temperature'), {
                  testId: 'codebuddy-model-temperature',
                })}
              </div>

              <div className="flex flex-wrap gap-4">
                {toggle(draft, index, 'supportsToolCall', t('codebuddyModels.supportsToolCall'))}
                {toggle(draft, index, 'supportsImages', t('codebuddyModels.supportsImages'))}
                {toggle(draft, index, 'supportsReasoning', t('codebuddyModels.supportsReasoning'))}
              </div>

              {snapshot.test !== null && snapshot.test.modelId === draft.id && (
                <p
                  data-testid="codebuddy-models-probe"
                  className="text-xs text-muted-foreground"
                >
                  {snapshot.test.probe.billingNote} {snapshot.test.probe.detail}
                </p>
              )}
              {snapshot.testError !== null && (
                <p data-testid="codebuddy-models-probe-error" className="text-xs text-destructive">
                  {snapshot.testError}
                </p>
              )}
            </div>
          ))}

          {drafts.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('codebuddyModels.noModels')}</p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" data-testid="codebuddy-models-add" disabled={busy} onClick={addDraft}>
              <Plus className="mr-2 h-4 w-4" />{t('codebuddyModels.add')}
            </Button>
            <Button type="button" size="sm" data-testid="codebuddy-models-save" disabled={busy} onClick={() => void save()}>
              {status === 'saving'
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : <Save className="mr-2 h-4 w-4" />}
              {t('codebuddyModels.save')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
