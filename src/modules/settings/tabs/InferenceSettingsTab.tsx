import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsSection from '@/modules/settings/ui/SettingsSection';
import { useInferenceSettings } from '@/modules/settings/hooks/inference/useInferenceSettings';
import { inferenceSource } from '@/modules/settings/hooks/inference/inferenceProfileModel';
import ProviderCard from '@/modules/settings/tabs/inference-settings/ProviderCard';
import ReplySuggestionsCard from '@/modules/settings/tabs/inference-settings/ReplySuggestionsCard';
import TaskHistoryCard from '@/modules/settings/tabs/inference-settings/TaskHistoryCard';

/**
 * Settings → Inference: exactly three cards over the one v2 document every LLM-backed feature
 * reads — Provider, Reply suggestions and the Task history report.
 *
 * NO PROFILE LIST, NO CRUD, NO IMPORT, NO RAW JSON. `default` and `task-history` are the whole
 * set; each card edits its own fields and saves the same document with the revision the reading
 * arrived with. An absent document is the SAME three cards pre-filled with the shipped values:
 * typing the provider token (and any model change) and pressing Save creates it.
 *
 * Secrets are write-only: the card renders `tokenSet` as a state ("Token saved" / "Replace"),
 * never a value and never a key path. The `data-inference-*` attributes are this page's
 * declaration of its state for the browser scenario.
 */

export default function InferenceSettingsTab() {
  const { t } = useTranslation('settings');
  const { snapshot, load, updateProvider, updateProfile, save, test } = useInferenceSettings();
  const taskHistoryRef = useRef<HTMLDivElement | null>(null);
  const focusedCard = snapshot.focusedCard;

  // The report panel's deep link asks for the Task history report card; bring it into view.
  // Guarded because a server-side render / jsdom has no scrollIntoView.
  useEffect(() => {
    const node = taskHistoryRef.current;
    if (focusedCard !== 'task-history' || node === null) return;
    if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
  }, [focusedCard]);

  const reading = snapshot.reading;
  if (reading === null) {
    return (
      <SettingsSection title={t('inference.title')} description={t('inference.description')}>
        <div className="space-y-2" data-inference-settings data-inference-source="loading" data-inference-status="loading">
          {snapshot.error?.kind !== 'load' && (
            <p className="text-sm text-muted-foreground">{t('inference.loading')}</p>
          )}
          {snapshot.error?.kind === 'load' && (
            <>
              <p role="alert" className="text-sm text-destructive" data-inference-load-error>
                {t('inference.loadFailed')}: {snapshot.error.message}
              </p>
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
                data-inference-retry
                onClick={() => void load()}
              >
                {t('inference.retry')}
              </button>
            </>
          )}
        </div>
      </SettingsSection>
    );
  }

  const draft = snapshot.draft;
  if (draft === null) return null;

  const source = inferenceSource(reading);
  const status = snapshot.error?.kind === 'conflict'
    ? 'conflict'
    : source === 'none'
      ? 'unconfigured'
      : 'configured';
  const busy = snapshot.status === 'saving' || snapshot.status === 'testing';

  return (
    <SettingsSection title={t('inference.title')} description={t('inference.description')}>
      <div
        className="space-y-4"
        data-inference-settings
        data-inference-source={source}
        data-inference-status={status}
        data-inference-revision={reading.revision}
        data-inference-dirty={String(snapshot.dirty)}
        data-inference-token-set={String(reading.tokenSet)}
        data-inference-focus={focusedCard ?? ''}
        data-inference-error={snapshot.error?.kind ?? ''}
      >
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span className="rounded-full border border-border/60 px-2 py-0.5" data-inference-status-badge={status}>
            {t(`inference.status.${status}`)}
          </span>
          <span className="font-mono" data-inference-revision-badge>{reading.revision}</span>
          <span className="rounded-full border border-border/60 px-2 py-0.5" data-inference-token-badge={reading.tokenSet ? 'set' : 'missing'}>
            {reading.tokenSet ? t('inference.provider.tokenSaved') : t('inference.provider.tokenMissing')}
          </span>
          {snapshot.dirty && (
            <span className="text-amber-700 dark:text-amber-300" data-inference-dirty-badge>
              {t('inference.unsaved')}
            </span>
          )}
        </div>

        {reading.warnings.length > 0 && (
          <ul className="list-inside list-disc rounded border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300" data-inference-warnings>
            {reading.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        )}

        {snapshot.error?.kind === 'conflict' && (
          <p role="alert" className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-amber-700 dark:text-amber-300" data-inference-conflict>
            {t('inference.conflict')}
          </p>
        )}
        {snapshot.error !== null && snapshot.error.kind !== 'conflict' && snapshot.error.kind !== 'load' && (
          <p role="alert" className="text-xs text-destructive" data-inference-save-error>
            {t('inference.saveFailed')}: {snapshot.error.code ?? ''} — {snapshot.error.message}
          </p>
        )}

        <ProviderCard
          draft={draft}
          revision={reading.revision}
          tokenSet={reading.tokenSet}
          busy={busy}
          dirty={snapshot.dirty}
          focused={focusedCard === 'provider'}
          fieldErrors={snapshot.fieldErrors}
          test={snapshot.test}
          testing={snapshot.status === 'testing'}
          onChange={updateProvider}
          onSave={() => void save()}
          onTest={() => void test()}
        />

        <ReplySuggestionsCard
          draft={draft.default}
          busy={busy}
          dirty={snapshot.dirty}
          focused={focusedCard === 'reply-suggestions'}
          fieldErrors={snapshot.fieldErrors}
          onChange={(patch) => updateProfile('default', patch)}
          onSave={() => void save()}
        />

        <div ref={taskHistoryRef}>
          <TaskHistoryCard
            draft={draft['task-history']}
            busy={busy}
            dirty={snapshot.dirty}
            focused={focusedCard === 'task-history'}
            fieldErrors={snapshot.fieldErrors}
            onChange={(patch) => updateProfile('task-history', patch)}
            onSave={() => void save()}
          />
        </div>
      </div>
    </SettingsSection>
  );
}
