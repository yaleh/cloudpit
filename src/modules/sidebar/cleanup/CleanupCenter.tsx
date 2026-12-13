import { Loader2, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { TFunction } from 'i18next';

import { Button } from '@/shared/ui';
import { useCleanupCandidates } from '@/modules/sidebar/cleanup/useCleanupCandidates';

type RuleId = 'missing-dir' | 'ephemeral-path' | 'empty-project' | 'untitled-over-30d' | 'archived-over-30d';

const RULES: Array<{ id: RuleId; label: string; checkedByDefault: boolean }> = [
  { id: 'missing-dir', label: 'Project directory no longer exists', checkedByDefault: true },
  { id: 'ephemeral-path', label: 'Temporary path (/tmp, /var/tmp, .baseline-*)', checkedByDefault: true },
  { id: 'empty-project', label: 'Project with no sessions', checkedByDefault: true },
  { id: 'untitled-over-30d', label: 'Untitled sessions older than 30 days', checkedByDefault: false },
  { id: 'archived-over-30d', label: 'Archived conversations older than 30 days', checkedByDefault: false },
];

type CleanupCenterProps = {
  onClose: () => void;
  t: TFunction;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The rule-driven cleanup panel opened by the sidebar broom.
 *
 * Permanent delete is deliberately not reachable before a preview: the delete
 * button does not exist until `runPreview` has produced a deduped candidate set
 * with its counts, and it then asks for one more confirmation. Hide is the
 * primary action; it only writes the manual-hide flag and keeps every transcript.
 */
export default function CleanupCenter({ onClose, t }: CleanupCenterProps) {
  const { summary, preview, job, busy, error, runPreview, runJob } = useCleanupCandidates();
  const [rules, setRules] = useState<RuleId[]>(RULES.filter((rule) => rule.checkedByDefault).map((rule) => rule.id));
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleRule = (rule: RuleId) => {
    setRules((current) => current.includes(rule) ? current.filter((entry) => entry !== rule) : [...current, rule]);
    setConfirmDelete(false);
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" data-testid="cleanup-center">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold text-foreground">
            {t('cleanup.title', 'Cleanup center')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('buttons.close', { ns: 'common', defaultValue: 'Close' })}
            data-testid="cleanup-center-close"
            className="rounded p-1 text-muted-foreground hover:bg-accent"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {summary ? (
            <p className="text-xs text-muted-foreground" data-testid="cleanup-summary">
              {t('cleanup.summary', {
                n: summary.totalProjects,
                temporary: summary.temporaryProjects,
                missing: summary.missingOnDisk,
                defaultValue: '{{n}} projects · {{temporary}} temporary · {{missing}} missing on disk',
              })}
            </p>
          ) : null}

          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-xs font-medium text-foreground">
              {t('cleanup.rules', 'What to find')}
            </legend>
            {RULES.map((rule) => (
              <label key={rule.id} className="flex items-start gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={rules.includes(rule.id)}
                  onChange={() => toggleRule(rule.id)}
                  data-testid={`cleanup-rule-${rule.id}`}
                />
                <span>{t(`cleanup.rule.${rule.id}`, rule.label)}</span>
              </label>
            ))}
          </fieldset>

          <Button
            size="sm"
            variant="secondary"
            disabled={busy || rules.length === 0}
            onClick={() => { setConfirmDelete(false); void runPreview(rules); }}
            data-testid="cleanup-preview"
          >
            {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
            {t('cleanup.preview', 'Preview')}
          </Button>

          {error ? <p className="text-xs text-destructive">{error}</p> : null}

          {preview ? (
            <div className="space-y-2" data-testid="cleanup-preview-result">
              <p className="text-xs text-foreground">
                {t('cleanup.previewTotals', {
                  projects: preview.totals.projects,
                  sessions: preview.totals.sessions,
                  files: preview.totals.transcripts,
                  bytes: formatBytes(preview.totals.bytes),
                  defaultValue: '{{projects}} projects · {{sessions}} sessions · {{files}} transcripts ({{bytes}})',
                })}
              </p>
              {preview.skipped.length > 0 ? (
                <p className="text-[11px] text-muted-foreground" data-testid="cleanup-preview-skipped">
                  {t('cleanup.skipped', { n: preview.skipped.length, defaultValue: '{{n}} skipped (starred or running)' })}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={busy || preview.totals.projects + preview.totals.sessions === 0}
                  onClick={() => void runJob('hide')}
                  data-testid="cleanup-hide"
                >
                  {t('cleanup.hide', 'Hide (keep transcripts)')}
                </Button>
                {confirmDelete ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void runJob('delete')}
                    data-testid="cleanup-delete-confirm"
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    {t('cleanup.deleteConfirm', 'Yes, delete permanently')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                    data-testid="cleanup-delete"
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    {t('cleanup.delete', 'Delete permanently…')}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground" data-testid="cleanup-requires-preview">
              {t('cleanup.requiresPreview', 'Preview first; permanent delete is never offered without one.')}
            </p>
          )}

          {job ? (
            <div className="rounded-lg border border-border/60 px-2 py-1.5 text-[11px]" data-testid="cleanup-job">
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">
                  {t('cleanup.jobStatus', { status: job.status, done: job.completed, total: job.total, defaultValue: '{{status}} {{done}}/{{total}}' })}
                </span>
                {job.status === 'running' && <Loader2 className="h-3 w-3 animate-spin" />}
              </div>
              <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto text-muted-foreground">
                {job.items.map((item, index) => (
                  <li key={`${item.kind}-${item.id}-${index}`}>
                    {item.kind} {item.action}{item.reason ? ` — ${item.reason}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
