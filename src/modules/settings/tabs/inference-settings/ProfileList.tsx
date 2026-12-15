import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { InferenceProfileDraft } from '@/modules/settings/hooks/useInferenceProfiles';
import { validateDrafts } from '@/modules/settings/hooks/useInferenceProfiles';
import { usedByFor } from '@/modules/settings/hooks/inferenceProfileModel';

const badgeClass = 'rounded-full border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground';

export type ProfileListProps = {
  drafts: InferenceProfileDraft[];
  editingId: string | null;
  pendingDeleteId: string | null;
  busy: boolean;
  editorFor: (draft: InferenceProfileDraft) => ReactNode;
  onEdit: (id: string) => void;
  onTest: (id: string) => void;
  onDeleteRequest: (id: string) => void;
  onDeleteConfirm: (id: string) => void;
  onDeleteCancel: () => void;
};

export default function ProfileList({
  drafts,
  editingId,
  pendingDeleteId,
  busy,
  editorFor,
  onEdit,
  onTest,
  onDeleteRequest,
  onDeleteConfirm,
  onDeleteCancel,
}: ProfileListProps) {
  const { t } = useTranslation('settings');
  const problems = validateDrafts(drafts);

  return (
    <ul className="space-y-2" data-inference-profile-list>
      {drafts.map((draft) => {
        const usedBy = usedByFor(draft.id);
        const invalid = Object.keys(problems).some((key) => key.startsWith(`${draft.id}.`));
        const status = invalid ? 'invalid' : draft.credential.set ? 'ready' : 'missing-key';
        const editing = editingId === draft.id;
        return (
          <li
            key={draft.id}
            className="rounded-md border border-border"
            data-inference-profile={draft.id}
            data-profile-id={draft.id}
            data-profile-status={status}
            data-profile-used-by={usedBy.join(',')}
            data-profile-protocol={draft.protocol}
            data-profile-model={draft.model}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2 p-2">
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-semibold text-foreground">
                  {draft.id || t('inference.list.unnamed')}
                  <span className="ml-2 font-mono text-[11px] font-normal text-muted-foreground">{draft.model}</span>
                </p>
                <p className="break-words text-[11px] text-muted-foreground">
                  {draft.protocol} · {draft.baseUrl}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <span className={badgeClass} data-profile-status-badge={status}>
                    {t(`inference.status.${status === 'missing-key' ? 'missingKey' : status}`)}
                  </span>
                  <span className={badgeClass}>{draft.capabilities.structuredOutput}</span>
                  <span className={badgeClass}>
                    {t('inference.list.budget', {
                      perMinute: draft.budget.callsPerMinute,
                      perDay: draft.budget.callsPerDay,
                      runTokens: draft.budget.maxOutputTokensPerRun,
                    })}
                  </span>
                  <span className={badgeClass} data-inference-used-by>
                    {usedBy.length === 0
                      ? t('inference.list.unused')
                      : t('inference.list.usedBy', {
                        features: usedBy.map((feature) => t(`inference.features.${feature}`)).join(', '),
                      })}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="rounded border border-border px-2 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                  disabled={busy}
                  data-inference-edit={draft.id}
                  onClick={() => onEdit(draft.id)}
                >
                  {editing ? t('inference.list.close') : t('inference.list.edit')}
                </button>
                <button
                  type="button"
                  className="rounded border border-border px-2 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50"
                  disabled={busy}
                  data-inference-row-test={draft.id}
                  onClick={() => onTest(draft.id)}
                >
                  {t('inference.list.test')}
                </button>
                <button
                  type="button"
                  className="rounded border border-destructive/40 px-2 py-1 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  disabled={busy}
                  data-inference-delete={draft.id}
                  onClick={() => onDeleteRequest(draft.id)}
                >
                  {t('inference.list.delete')}
                </button>
              </div>
            </div>

            {pendingDeleteId === draft.id && (
              <div className="border-t border-destructive/30 bg-destructive/5 p-2 text-[11px] text-destructive" data-inference-delete-confirm={draft.id}>
                <p>
                  {usedBy.length > 0
                    ? t('inference.list.deleteUsedWarning', {
                      features: usedBy.map((feature) => t(`inference.features.${feature}`)).join(', '),
                    })
                    : t('inference.list.deleteWarning')}
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="rounded border border-destructive/50 px-2 py-1 font-medium hover:bg-destructive/10"
                    data-inference-delete-confirm-button={draft.id}
                    onClick={() => onDeleteConfirm(draft.id)}
                  >
                    {t('inference.list.deleteConfirm')}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-border px-2 py-1 text-foreground hover:bg-muted"
                    data-inference-delete-cancel
                    onClick={onDeleteCancel}
                  >
                    {t('inference.list.cancel')}
                  </button>
                </div>
              </div>
            )}

            {editing && <div className="border-t border-border/60 p-2">{editorFor(draft)}</div>}
          </li>
        );
      })}
    </ul>
  );
}
