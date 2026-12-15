import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import SettingsSection from '@/modules/settings/ui/SettingsSection';
import { useInferenceProfiles } from '@/modules/settings/hooks/useInferenceProfiles';
import InferenceEmptyState from '@/modules/settings/tabs/inference-settings/InferenceEmptyState';
import ProfileEditor from '@/modules/settings/tabs/inference-settings/ProfileEditor';
import ProfileList from '@/modules/settings/tabs/inference-settings/ProfileList';
import TaskHistoryFeatureSection from '@/modules/settings/tabs/inference-settings/TaskHistoryFeatureSection';
import { usedByFor } from '@/modules/settings/hooks/inferenceProfileModel';

/**
 * Settings → Inference: the shared inference document every LLM-backed feature reads.
 *
 * NO RAW JSON IS THE NORMAL PATH. An absent document is an empty state with two one-click
 * creations (default + task-history, or the legacy reply-suggestions gateway) that produce an
 * editable review; the document is written only when Save is pressed, carrying the revision the
 * reading arrived with. A stale save is a readable conflict that reloads the latest reading.
 *
 * Secrets are write-only: the panel renders only `{ set, masked }`, never a value or a path
 * under the user's home. The `data-inference-*` attributes are this page's declaration of its
 * state for the browser scenario.
 */

const primaryButtonClass =
  'rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50';
const buttonClass =
  'rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50';

export default function InferenceSettingsTab({ projectId = null }: { projectId?: string | null } = {}) {
  const { t } = useTranslation('settings');
  const inference = useInferenceProfiles();
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const reading = inference.reading;
  const busy = inference.status !== 'idle';
  const reviewMode = reading !== null && reading.source !== 'file';
  const status = inference.error?.kind === 'conflict'
    ? 'conflict'
    : reading === null
      ? 'loading'
      : reading.source === 'none'
        ? 'unconfigured'
        : reading.source === 'legacy'
          ? 'legacy'
          : 'configured';

  const deleteRequest = (id: string): void => {
    // A profile a visible feature reads is deleted only after an explicit confirmation; an
    // unused profile still asks, because removal changes what the shared document contains.
    if (usedByFor(id).length > 0) setPendingDeleteId(id);
    else inference.removeDraft(id);
  };
  const deleteConfirm = (id: string): void => {
    inference.removeDraft(id);
    setPendingDeleteId(null);
  };
  const runTest = (id: string): void => {
    inference.setEditing(id);
    void inference.testProfile(id);
  };

  if (reading === null) {
    return (
      <SettingsSection title={t('inference.title')} description={t('inference.description')}>
        <div className="space-y-2" data-inference-settings data-inference-source="loading" data-inference-status="loading">
          {inference.status === 'loading' && (
            <p className="text-sm text-muted-foreground">{t('inference.loading')}</p>
          )}
          {inference.error?.kind === 'load' && (
            <>
              <p role="alert" className="text-sm text-destructive">
                {t('inference.loadFailed')}: {inference.error.message}
              </p>
              <button type="button" className={buttonClass} onClick={() => void inference.load()}>
                {t('inference.retry')}
              </button>
            </>
          )}
        </div>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title={t('inference.title')} description={t('inference.description')}>
      <div
        className="space-y-4"
        data-inference-settings
        data-inference-source={reading.source}
        data-inference-revision={reading.revision}
        data-inference-status={status}
        data-inference-dirty={String(inference.dirty)}
        data-inference-profile-count={inference.drafts.length}
        data-inference-error={inference.error?.kind ?? ''}
        data-inference-editing={inference.editingId ?? ''}
      >
        {/* The header is always drawn: source, revision and status exist even with no document. */}
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span className="rounded-full border border-border/60 px-2 py-0.5" data-inference-source-badge={reading.source}>
            {t('inference.sourceLabel', { source: t(`inference.source.${reading.source}`) })}
          </span>
          <span className="font-mono" data-inference-revision-badge>{reading.revision}</span>
          <span className="rounded-full border border-border/60 px-2 py-0.5" data-inference-status-badge={status}>
            {t(`inference.status.${status}`)}
          </span>
          {inference.dirty && (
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

        {(reading.source === 'none' || reading.source === 'legacy') && inference.drafts.length === 0 ? (
          <InferenceEmptyState
            reading={reading}
            busy={busy}
            onDefaults={() => void inference.startDraft('defaults')}
            onLegacy={() => void inference.startDraft('legacy')}
          />
        ) : null}

        {inference.error?.kind === 'draft' && (
          <p role="alert" className="text-sm text-destructive" data-inference-draft-error>
            {t('inference.draftFailed')}: {inference.error.message}
          </p>
        )}

        {inference.error?.kind === 'conflict' && (
          <p role="alert" className="rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-amber-700 dark:text-amber-300" data-inference-conflict>
            {t('inference.conflict')}
          </p>
        )}
        {inference.error !== null && inference.error.kind !== 'conflict' && inference.error.kind !== 'draft' && (
          <p role="alert" className="text-xs text-destructive" data-inference-save-error>
            {t('inference.saveFailed')}: {inference.error.code ?? ''} — {inference.error.message}
          </p>
        )}

        {reviewMode && inference.drafts.length > 0 && (
          <div className="space-y-3" data-inference-review>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t('inference.reviewTitle')}
            </h3>
            {inference.drafts.map((draft) => (
              <ProfileEditor
                key={draft.id}
                draft={draft}
                fieldErrors={inference.fieldErrors}
                busy={busy}
                testing={inference.status === 'testing' && inference.editingId === draft.id}
                testResult={inference.editingId === draft.id ? inference.testResult : null}
                onChange={(patch) => inference.updateDraft(draft.id, patch)}
                onValidate={() => inference.validate(draft.id)}
                onTest={() => runTest(draft.id)}
              />
            ))}
          </div>
        )}

        {!reviewMode && inference.drafts.length > 0 && (
          <div className="space-y-2" data-inference-list-section>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('inference.profilesTitle')}
              </h3>
              <button type="button" className={buttonClass} disabled={busy} data-inference-add onClick={inference.addProfile}>
                {t('inference.addProfile')}
              </button>
            </div>
            <ProfileList
              drafts={inference.drafts}
              editingId={inference.editingId}
              pendingDeleteId={pendingDeleteId}
              busy={busy}
              editorFor={(draft) => (
                <ProfileEditor
                  draft={draft}
                  fieldErrors={inference.fieldErrors}
                  busy={busy}
                  testing={inference.status === 'testing' && inference.editingId === draft.id}
                  testResult={inference.editingId === draft.id ? inference.testResult : null}
                  onChange={(patch) => inference.updateDraft(draft.id, patch)}
                  onValidate={() => inference.validate(draft.id)}
                  onTest={() => runTest(draft.id)}
                />
              )}
              onEdit={(id) => inference.setEditing(inference.editingId === id ? null : id)}
              onTest={runTest}
              onDeleteRequest={deleteRequest}
              onDeleteConfirm={deleteConfirm}
              onDeleteCancel={() => setPendingDeleteId(null)}
            />
          </div>
        )}

        {!reviewMode && inference.drafts.length === 0 && (
          <div className="space-y-2 rounded-md border border-dashed border-border p-3" data-inference-empty-document>
            <p className="text-xs text-muted-foreground">{t('inference.noProfiles')}</p>
            <button type="button" className={buttonClass} disabled={busy} data-inference-add onClick={inference.addProfile}>
              {t('inference.addProfile')}
            </button>
          </div>
        )}

        <TaskHistoryFeatureSection
          profileIds={reading.profiles.map((profile) => profile.id)}
          projectId={projectId}
        />

        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy || !inference.dirty}
            data-inference-save
            onClick={() => void inference.save()}
          >
            {inference.status === 'saving' ? t('inference.saving') : t('inference.save')}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={busy || !inference.dirty}
            data-inference-discard
            onClick={() => void inference.load()}
          >
            {t('inference.discard')}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            data-inference-reload
            onClick={() => void inference.load()}
          >
            {t('inference.reload')}
          </button>
        </div>
      </div>
    </SettingsSection>
  );
}
