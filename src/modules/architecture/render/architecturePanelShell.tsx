/**
 * The panel SHELL: the branch screens (no session / loading / error) and the full
 * ready tree that arranges the toolbar, the readout, the canvas region, the dock
 * and the dialogs.
 *
 * Extracted from `ArchitecturePanel.tsx` unchanged (residual-oversize split,
 * `gap-routine-architecture-analysis-architecture-panel-plantuml-residual-oversize`).
 * It is the only module that knows the arrangement; every fragment it renders is
 * built by a sibling module from the same panel model, so the panel itself keeps
 * only the owner wiring.
 */










import { ArchitectureEmptyState } from '@/modules/architecture/render/ArchitectureEmptyState';
import { ArchitecturePanelReadyView } from '@/modules/architecture/render/architecturePanelReadyView';
import type { ArchitecturePanelModel } from '@/modules/architecture/render/architecturePanelModel';
import { formatRefreshElapsed } from '@/modules/architecture/render/viewport/useArchitectureRefresh';

/** The panel root: the branch screens, then the ready tree. */
export function ArchitecturePanelShell({ model }: { readonly model: ArchitecturePanelModel }) {
  if (model.branch === 'first-run') {
    const { t, standalone, fillsViewport, standaloneBackButton, cause, reason, refresh, elapsedMs, starting, requestError, start } = model;
    const running = refresh.state === 'running';
    const failedReason = refresh.state === 'failed' ? refresh.error : requestError;
    const title = cause === 'unreadable'
      ? t('architecture.firstRun.unreadableTitle', {
          defaultValue: 'This project’s ArchGuard analysis could not be read.',
        })
      : t('architecture.firstRun.title', {
          defaultValue: 'This project has no ArchGuard analysis yet.',
        });
    const body = cause === 'unreadable'
      ? t('architecture.firstRun.unreadableBody', {
          defaultValue:
            'The analysis files exist but are malformed or unreadable. Running a fresh analysis rebuilds them.',
        })
      : t('architecture.firstRun.body', {
          defaultValue:
            'Analyse the whole project to build the first graph. A selected conversation is not required.',
        });
    return (
  <div
    data-architecture-standalone={standalone ? 'true' : undefined}
    data-architecture-viewport-fill={fillsViewport ? 'true' : undefined}
    style={fillsViewport ? { position: 'fixed', inset: 0, zIndex: 60 } : undefined}
    className={fillsViewport ? 'flex flex-col overflow-hidden bg-background' : undefined}
  >
    {standaloneBackButton !== null && <div className="shrink-0 p-2">{standaloneBackButton}</div>}
    <div
      data-architecture-first-run="true"
      data-architecture-first-run-cause={cause}
      className="p-6"
    >
      <h2 className="text-base font-medium text-foreground">{title}</h2>
      <p className="mt-1 max-w-prose text-sm text-muted-foreground">{body}</p>
      {cause === 'unreadable' && reason !== null && (
        <p
          data-architecture-first-run-reason="true"
          role="alert"
          className="mt-2 max-w-prose text-xs text-destructive"
        >
          {reason}
        </p>
      )}
      {running && (
        <p
          data-architecture-first-run-running="true"
          className="mt-3 text-sm text-muted-foreground"
          role="status"
        >
          {t('architecture.firstRun.running', { defaultValue: 'Analysis running…' })}
          {' '}
          {formatRefreshElapsed(elapsedMs)}
        </p>
      )}
      {!running && failedReason !== null && (
        <p
          data-architecture-first-run-error="true"
          role="alert"
          className="mt-3 max-w-prose text-sm text-destructive"
        >
          {failedReason}
        </p>
      )}
      <button
        type="button"
        data-architecture-first-run-start="true"
        disabled={running || starting}
        onClick={start}
        className="mt-3 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {running
          ? t('architecture.firstRun.running', { defaultValue: 'Analysis running…' })
          : failedReason !== null || cause === 'unreadable'
            ? t('architecture.firstRun.retry', { defaultValue: 'Re-run analysis' })
            : t('architecture.firstRun.start', { defaultValue: 'Analyze project' })}
      </button>
    </div>
  </div>
    );
  }

  if (model.branch === 'no-session') {
    const { t } = model;
    return (
  <div data-architecture-no-session="true">
    <ArchitectureEmptyState
      message={t('architecture.noSession', {
        defaultValue: 'Select a session to see the architecture of the files it touched.',
      })}
    />
    {/* Manual curation is stored per session, so without one the feature is
        disabled — and says why instead of offering dead controls. */}
    <p
      data-architecture-curation-disabled="true"
      className="px-6 pb-6 text-xs text-muted-foreground"
    >
      {t('architecture.curation.noSession', {
        defaultValue: 'Manual adjustments need a session: they are stored per session.',
      })}
    </p>
  </div>
    );
  }

  if (model.branch === 'loading') {
    const { t, standalone, fillsViewport, standaloneBackButton } = model;
    return (
  <div
    data-architecture-standalone={standalone ? 'true' : undefined}
    data-architecture-viewport-fill={fillsViewport ? 'true' : undefined}
    style={fillsViewport ? { position: 'fixed', inset: 0, zIndex: 60 } : undefined}
    className={fillsViewport ? 'flex flex-col overflow-hidden bg-background' : undefined}
  >
    {standaloneBackButton !== null && <div className="shrink-0 p-2">{standaloneBackButton}</div>}
    <p data-architecture-loading="true" className="p-6 text-sm text-muted-foreground">
      {t('architecture.loading', { defaultValue: 'Generating the architecture graph…' })}
    </p>
  </div>
    );
  }

  if (model.branch === 'error') {
    const { t, standalone, fillsViewport, standaloneBackButton, message, reload } = model;
    return (
  <div
    data-architecture-standalone={standalone ? 'true' : undefined}
    data-architecture-viewport-fill={fillsViewport ? 'true' : undefined}
    style={fillsViewport ? { position: 'fixed', inset: 0, zIndex: 60 } : undefined}
    className={fillsViewport ? 'flex flex-col overflow-hidden bg-background' : undefined}
  >
    {standaloneBackButton !== null && <div className="shrink-0 p-2">{standaloneBackButton}</div>}
    <div className="p-6">
      <p data-architecture-error="true" role="alert" className="text-sm text-destructive">
        {message}
      </p>
      <button
        type="button"
        onClick={reload}
        className="mt-3 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
      >
        {t('architecture.retry', { defaultValue: 'Retry' })}
      </button>
    </div>
  </div>
    );
  }

  return (
    // Manual curation is stored per session. A project-level graph (no selected
    // session) is still drawn, and the note says why the curation controls are
    // disabled instead of leaving an unexplained missing feature.
    <div className="relative h-full">
      <ArchitecturePanelReadyView model={model} />
      {model.sessionId === null && (
        <p
          data-architecture-curation-disabled="true"
          className="pointer-events-none absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-md bg-background/90 px-3 py-1 text-xs text-muted-foreground shadow-sm"
        >
          {model.t('architecture.curation.noSession', {
            defaultValue: 'Manual adjustments need a session: they are stored per session.',
          })}
        </p>
      )}
    </div>
  );
}
