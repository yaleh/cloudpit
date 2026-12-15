import { useTranslation } from 'react-i18next';

import {
  useTaskHistoryFeatureSettings,
  type TaskHistoryFeatureDraft,
  type TaskHistoryFeatureSource,
} from '@/modules/settings/hooks/useTaskHistoryFeatureSettings';

/**
 * Settings → Inference: the task-history report feature block.
 *
 * The section edits the SERVER-level block the generation run reads. It names the effective
 * source and warns when an explicit environment path or a project's own `.quay` file wins — the
 * project file is only read (the backend never writes it). Save carries the revision it read, so
 * a second editor gets a readable conflict and the latest reading is reloaded.
 */

const inputClass =
  'w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground disabled:opacity-50';
const buttonClass =
  'rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50';
const primaryButtonClass =
  'rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50';

function sourceLabelKey(source: TaskHistoryFeatureSource): string {
  return `inference.taskHistory.source.${source}`;
}

export default function TaskHistoryFeatureSection({
  profileIds,
  projectId = null,
}: {
  profileIds: readonly string[];
  projectId?: string | null;
}) {
  const { t } = useTranslation('settings');
  const feature = useTaskHistoryFeatureSettings({ projectId });
  const reading = feature.reading;
  const busy = feature.status !== 'idle';
  const field = (name: keyof TaskHistoryFeatureDraft, label: string, type = 'text') => (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <input
        type={type}
        className={inputClass}
        value={feature.draft[name]}
        disabled={busy || reading === null}
        data-task-history-field={name}
        aria-invalid={feature.fieldErrors[name] !== undefined}
        onChange={(event) => feature.updateDraft({ [name]: event.target.value })}
      />
      {feature.fieldErrors[name] !== undefined && (
        <span className="text-[11px] text-destructive" data-task-history-field-error={name}>
          {t('inference.taskHistory.invalid')}
        </span>
      )}
    </label>
  );

  return (
    <div
      className="space-y-3 rounded-md border border-border/60 p-3"
      data-task-history-feature
      data-task-history-source={reading?.source ?? 'loading'}
      data-task-history-revision={reading?.revision ?? ''}
      data-task-history-status={feature.status}
      data-task-history-dirty={String(feature.dirty)}
    >
      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('inference.taskHistory.title')}
        </h3>
        <p className="mt-1 text-[11px] text-muted-foreground">{t('inference.taskHistory.description')}</p>
      </div>

      {reading === null && feature.error?.kind === 'load' && (
        <p role="alert" className="text-xs text-destructive" data-task-history-load-error>
          {t('inference.taskHistory.loadFailed')}: {feature.error.message}
        </p>
      )}

      {reading !== null && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span className="rounded-full border border-border/60 px-2 py-0.5" data-task-history-source-badge={reading.source}>
              {t(sourceLabelKey(reading.source))}
            </span>
            <span className="font-mono" data-task-history-revision-badge>{reading.revision}</span>
            {reading.source === 'defaults' && (
              <span data-task-history-defaults>{t('inference.taskHistory.defaultsInEffect')}</span>
            )}
          </div>

          {reading.problem !== null && (
            <p role="alert" className="text-[11px] text-destructive" data-task-history-problem>
              {t('inference.taskHistory.problem', { message: reading.problem })}
            </p>
          )}

          {reading.envConfigured && (
            <p className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300" data-task-history-env-warning>
              {t('inference.taskHistory.envWarning')}
            </p>
          )}

          {reading.project?.overridePresent === true && (
            <p
              className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300"
              data-task-history-project-override
              data-task-history-project-path={reading.project.projectPath}
            >
              {t('inference.taskHistory.projectOverride', { projectPath: reading.project.projectPath })}
            </p>
          )}

          {reading.project !== null && (
            <p
              className="text-[11px] text-muted-foreground"
              data-task-history-effective
              data-task-history-effective-source={reading.project.effectiveSource}
              data-task-history-effective-profile={reading.project.effective?.profileId ?? ''}
              data-task-history-effective-batch={String(reading.project.effective?.batchSize ?? '')}
            >
              {t('inference.taskHistory.effective', {
                source: t(sourceLabelKey(reading.project.effectiveSource)),
                profile: reading.project.effective?.profileId ?? '—',
                batchSize: reading.project.effective?.batchSize ?? '—',
              })}
            </p>
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{t('inference.taskHistory.profileLabel')}</span>
              <select
                className={inputClass}
                value={feature.draft.profile}
                disabled={busy}
                data-task-history-field="profile"
                onChange={(event) => feature.updateDraft({ profile: event.target.value })}
              >
                {[...new Set([...profileIds, feature.draft.profile])].filter((id) => id !== '').map((id) => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </select>
            </label>
            {field('model', t('inference.taskHistory.modelLabel'))}
            {field('batchSize', t('inference.taskHistory.batchSizeLabel'), 'number')}
            {field('maxSectionChars', t('inference.taskHistory.maxSectionCharsLabel'), 'number')}
            {field('callsPerMinute', t('inference.taskHistory.callsPerMinuteLabel'), 'number')}
            {field('callsPerDay', t('inference.taskHistory.callsPerDayLabel'), 'number')}
            {field('maxOutputTokensPerRun', t('inference.taskHistory.runTokensLabel'), 'number')}
          </div>

          {feature.error?.kind === 'conflict' && (
            <p role="alert" className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-amber-700 dark:text-amber-300" data-task-history-conflict>
              {t('inference.taskHistory.conflict')}
            </p>
          )}
          {feature.error !== null && feature.error.kind === 'save' && (
            <p role="alert" className="text-xs text-destructive" data-task-history-save-error>
              {t('inference.taskHistory.saveFailed')}: {feature.error.code ?? ''} — {feature.error.message}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primaryButtonClass} disabled={busy || !feature.dirty} data-task-history-save onClick={() => void feature.save()}>
              {feature.status === 'saving' ? t('inference.taskHistory.saving') : t('inference.taskHistory.save')}
            </button>
            <button type="button" className={buttonClass} disabled={busy} data-task-history-validate onClick={() => feature.validate()}>
              {t('inference.taskHistory.validate')}
            </button>
            <button type="button" className={buttonClass} disabled={busy} data-task-history-reload onClick={() => void feature.load()}>
              {t('inference.taskHistory.reload')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
