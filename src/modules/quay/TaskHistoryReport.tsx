import { useCallback } from 'react';

import { usePaletteOps } from '@/modules/command-palette';
import type { TaskHistoryReportFailure, TaskHistoryReportSummary } from '@/modules/quay/taskHistoryReportModel';
import {
  summarizeTaskHistoryReport,
  taskEvidenceBoardPath,
  unavailableTaskHistoryReportSummary,
} from '@/modules/quay/taskHistoryReportModel';
import { useTaskHistoryReport } from '@/modules/quay/useTaskHistoryReport';
import { TaskHistoryReportReadingBody } from '@/modules/quay/TaskHistoryReportSections';

/**
 * The Cockpit project view's task-history report surface (THSR-004).
 *
 * It is drawn ABOVE the Quay panel: the semantic story (what changed, what is open, what needs a
 * human ruling) is the primary project view, while Quay remains the authority for live status.
 * The two are visually separate groups, not one blended list.
 *
 * READ-ONLY TOWARD QUAY. Evidence links only focus a task the board's own rail already declares,
 * or open the project board; the Refresh button re-reads. The Generate/Regenerate button (THSR-005)
 * starts a report-generation job, which reads the task store and writes only the report run store
 * — it never writes a task, a goal or a session association.
 */

/** Where the report panel asks Settings → Inference to open the `task-history` profile. */
const INFERENCE_FOCUS_STORAGE_KEY = 'cloudpit.inference.focus-profile';

const GENERATION_GUIDANCE: Record<string, string> = {
  'profile-unconfigured': 'Inference is not configured yet. Set up inference in Settings, then generate the report again.',
  'profile-not-found': 'The inference settings no longer name this profile. Set up inference in Settings, then retry.',
  'profile-invalid': 'The inference settings are invalid. Fix them in Settings → Inference, then retry.',
  'capability-missing': 'The inference profile cannot serve this report (context, output or structured-output capability). Choose a more capable profile.',
  'budget-exceeded': 'The inference budget for this run is exhausted. Raise the profile or feature budget and retry.',
};

/** True for the refusals a settings change can resolve. */
function isProfileCode(code: string | null): boolean {
  return code !== null && (code === 'profile-unconfigured' || code === 'profile-not-found' || code === 'profile-invalid');
}

/** Remembers the requested profile so the Inference tab can open it ready to create or edit. */
function rememberInferenceFocus(): void {
  try {
    window.sessionStorage.setItem(INFERENCE_FOCUS_STORAGE_KEY, 'task-history');
  } catch {
    // A browser that refuses sessionStorage still opens the tab; the profile is one click away.
  }
}

/** The one action a profile refusal offers: open the tab ready to create or edit `task-history`. */
function InferenceSetupAction({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="mt-1 rounded border border-border/60 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
      data-testid="task-history-setup-inference"
      onClick={onOpen}
    >
      Set up inference in Settings
    </button>
  );
}

/** A stable actionable sentence for a generation failure code; the code stays visible. */
function generationGuidance(code: string | null): string | null {
  if (code === null) return null;
  if (GENERATION_GUIDANCE[code] !== undefined) return GENERATION_GUIDANCE[code];
  if (code.startsWith('upstream-')) return 'The model gateway failed. Check the shared inference profile and retry.';
  return null;
}

function StateBadge({ state }: { state: TaskHistoryReportSummary['state'] }) {
  const label: Record<TaskHistoryReportSummary['state'], string> = {
    loading: 'Loading',
    fresh: 'Fresh',
    stale: 'Stale',
    failed: 'Refresh failed',
    none: 'No report',
    error: 'Read failed',
  };
  const tone = state === 'fresh'
    ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
    : state === 'stale'
      ? 'border-amber-500/40 text-amber-700 dark:text-amber-300'
      : state === 'failed' || state === 'error'
        ? 'border-destructive/40 text-destructive'
        : 'border-border/60 text-muted-foreground';
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${tone}`} data-testid="task-history-state">
      {label[state]}
    </span>
  );
}

function FailureBanner({
  failure,
  projectId,
  onOpenInference,
}: {
  failure: TaskHistoryReportFailure;
  projectId: string;
  onOpenInference: () => void;
}) {
  const guidance = generationGuidance(failure.code);
  return (
    <div className="rounded border border-destructive/40 bg-destructive/5 p-2 text-[11px] text-destructive" data-testid="task-history-failure">
      <p className="font-semibold">The latest generation failed — showing the last successful report.</p>
      <p className="mt-0.5 font-mono text-[10px]">{failure.code}{failure.at === null ? '' : ` · ${failure.at}`}</p>
      {guidance !== null && <p className="mt-0.5" data-testid="task-history-failure-guidance">{guidance}</p>}
      {isProfileCode(failure.code) && <InferenceSetupAction onOpen={onOpenInference} />}
      <p className="mt-0.5">{failure.message}</p>
      <a className="mt-1 inline-block underline" href={taskEvidenceBoardPath(projectId)}>
        Live status is authoritative on the Quay board
      </a>
    </div>
  );
}

export type TaskHistoryReportProps = {
  projectId: string;
  fleetProjectId: string | null;
  focusableUris?: ReadonlySet<string>;
  onFocusTask?: (uri: string) => void;
  /** Overrides the palette's `openSettings` (used by a host that already owns the callback). */
  onOpenInferenceSettings?: () => void;
};

/** The surface `CockpitStage`'s board view mounts above `QuayPanel`. */
export default function TaskHistoryReport({
  projectId,
  fleetProjectId,
  focusableUris,
  onFocusTask,
  onOpenInferenceSettings,
}: TaskHistoryReportProps) {
  const { status, reading, reason, reload, generate, generation } = useTaskHistoryReport(projectId);
  const paletteOps = usePaletteOps();
  const openInference = useCallback(() => {
    rememberInferenceFocus();
    if (onOpenInferenceSettings !== undefined) {
      onOpenInferenceSettings();
      return;
    }
    paletteOps.openSettings('inference');
  }, [onOpenInferenceSettings, paletteOps]);
  const link = { fleetProjectId, projectId, focusableUris, onFocusTask };
  const noSuccessfulRun = reading !== null && !reading.ok && reading.reason.startsWith('no-successful-run:');
  const summary = reading === null
    ? unavailableTaskHistoryReportSummary(projectId, status === 'error' ? 'error' : status === 'loading' ? 'loading' : 'none', reason)
    : reading.ok
      ? summarizeTaskHistoryReport(reading)
      : {
        ...unavailableTaskHistoryReportSummary(projectId, noSuccessfulRun ? 'none' : reading.state, reading.reason),
        reason: reading.reason,
      };
  const hasReport = reading !== null && reading.ok;
  const running = generation.status === 'running';

  return (
    <section
      className="border-b border-border/40 p-3"
      data-testid="cockpit-task-history-report"
      data-report-state={summary.state}
      data-generation-state={generation.status}
      data-cockpit-task-history-report={JSON.stringify({ ...summary, generation })}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground">Task history report</h3>
        <StateBadge state={summary.state} />
        {reading !== null && reading.ok && (
          <span className="text-[10px] text-muted-foreground" data-testid="task-history-generated-at">
            generated {reading.generatedAt} · run <span className="font-mono">{reading.runId}</span>
          </span>
        )}
        <button
          type="button"
          onClick={generate}
          disabled={running}
          className="ml-auto rounded border border-border/60 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
          data-testid="task-history-generate"
          data-generation-state={generation.status}
        >
          {running ? 'Generating…' : hasReport ? 'Regenerate' : 'Generate report'}
        </button>
        <button
          type="button"
          onClick={reload}
          className="rounded border border-border/60 px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
          data-testid="task-history-reload"
        >
          Refresh
        </button>
      </div>

      {generation.status === 'failed' && (
        <div className="mt-2 rounded border border-destructive/40 bg-destructive/5 p-2 text-[11px] text-destructive" data-testid="task-history-generation-failure">
          <p>
            Generation failed: <span className="font-mono">{generation.code ?? 'generation-failed'}</span>
            {generation.message === null ? '' : ` — ${generation.message}`}
          </p>
          {generationGuidance(generation.code) !== null && (
            <p className="mt-0.5" data-testid="task-history-generation-guidance">{generationGuidance(generation.code)}</p>
          )}
          {isProfileCode(generation.code) && <InferenceSetupAction onOpen={openInference} />}
        </div>
      )}

      {reading !== null && reading.ok && reading.failure !== null && (
        <div className="mt-2">
          <FailureBanner failure={reading.failure} projectId={projectId} onOpenInference={openInference} />
        </div>
      )}
      {reading !== null && reading.ok && reading.state === 'stale' && (
        <p className="mt-2 rounded border border-amber-500/40 bg-amber-500/5 p-2 text-[11px] text-amber-700 dark:text-amber-300" data-testid="task-history-stale">
          Stale report: {Math.round(reading.freshness.ageMs / 3_600_000)}h old, older than the{' '}
          {Math.round(reading.freshness.maxAgeMs / 3_600_000)}h freshness ceiling.
        </p>
      )}
      {reading === null ? (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="task-history-placeholder">
          {status === 'loading'
            ? 'Reading the task-history report…'
            : reason === null
              ? 'No report run for this project yet.'
              : `Report unavailable: ${reason}`}
        </p>
      ) : reading.ok ? (
        <div className="mt-2">
          <TaskHistoryReportReadingBody reading={reading} {...link} />
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="task-history-unavailable">
          {reading.state === 'none'
            ? 'No report run for this project yet.'
            : noSuccessfulRun
              ? `No successful report yet; latest run failed (${reading.reason.slice('no-successful-run:'.length)}).`
              : `Report store unavailable: ${reading.reason}`}
        </p>
      )}
    </section>
  );
}
