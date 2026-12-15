import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { QuayFocusableObject, QuayObjectUri } from '@/shared/types';
import { Settings } from '@/modules/settings';
import { QuayPanel, TaskHistoryReport, parseQuayUri } from '@/modules/quay';
import type { QuayPanelView } from '@/modules/quay';

/**
 * The cockpit board view: the project's task-history semantic report, its in-flight focus rail,
 * then Quay's own panel.
 *
 * WHY THIS IS ITS OWN FILE. `CockpitStage.tsx` is a pinned oversize file; the THSR-004 report
 * mount added a real surface, so the board view was extracted instead of growing that file past
 * its baseline. The stage keeps one import and one `<CockpitBoardView … />` call.
 *
 * THE REPORT IS FIRST. The semantic story (developments, open items, open human judgments) is the
 * project's primary view; Quay's live status panel stays below as the authority. The report's
 * evidence links focus a task the rail already declares, or link to this same board.
 */
export default function CockpitBoardView({
  focusables,
  focusUri,
  onFocusObject,
  boardProjectId,
  boardFleetProjectId,
  boardView,
  onRefreshBoard,
}: {
  focusables: readonly QuayFocusableObject[];
  focusUri: QuayObjectUri | null;
  onFocusObject: (uri: string) => void;
  boardProjectId: string | null;
  boardFleetProjectId: string | null;
  boardView: QuayPanelView;
  onRefreshBoard: () => void;
}) {
  const { t } = useTranslation();
  // The cockpit is a standalone route: it does not mount the project workspace's palette/settings
  // state, so the report panel's deep link gets a Settings dialog owned by this board.
  const [inferenceSettingsOpen, setInferenceSettingsOpen] = useState(false);

  // The task's human-readable title, when the snapshot's recent-tasks reading carries one. The
  // rail's title is the task id; the subtitle is this. A missing entry (the task is older than the
  // ten most recently updated) leaves the subtitle out rather than inventing one.
  const taskTitles = new Map<string, string>();
  if (boardView.status === 'loaded') {
    for (const task of boardView.snapshot.tasks?.recent ?? []) {
      taskTitles.set(task.id, task.title);
    }
  }

  const focusableUriSet = new Set(focusables.map((object) => object.uri));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="cockpit-board">
      {/* The semantic report is the project's PRIMARY story surface: recent developments, open
          items and open human judgments come BEFORE the duplicated Quay dashboard detail. Its
          mechanical block stays visibly Quay's authority, and the panel below remains the live
          status surface. */}
      {boardProjectId !== null && (
        <TaskHistoryReport
          projectId={boardProjectId}
          fleetProjectId={boardFleetProjectId}
          focusableUris={focusableUriSet}
          onFocusTask={onFocusObject}
          onOpenInferenceSettings={() => setInferenceSettingsOpen(true)}
        />
      )}
      <div className="border-b border-border/40 p-3" data-cockpit-focusables={JSON.stringify(focusables)}>
        <p className="mb-2 text-[11px] uppercase tracking-wide text-muted-foreground">
          {t('cockpit.inFlight')}
        </p>
        {focusables.length === 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="cockpit-board-rail-empty">
            {t('cockpit.inFlightEmpty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5" data-testid="cockpit-board-rail">
            {focusables.map((focusable) => {
              const isFocused = focusable.uri === focusUri;
              // An in-flight tile is named the way a person names it: the task id as the title,
              // its title as the subtitle. The raw `quay://` address belongs to the status bar.
              const parsed = parseQuayUri(focusable.uri);
              const taskId =
                parsed.ok && parsed.object.type === 'task' ? parsed.object.id : focusable.display.status;
              const taskTitle = parsed.ok && parsed.object.type === 'task'
                ? taskTitles.get(parsed.object.id)
                : undefined;

              return (
                <li key={focusable.uri} className="min-w-0">
                  {/* One chip layout for every in-flight task: fills the rail's column, wraps its
                      text, and takes the focus ring from a data-attribute variant on the shared
                      class string, so focused/unfocused cannot drift. */}
                  <button
                    type="button"
                    onClick={() => onFocusObject(focusable.uri)}
                    className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded border border-border/50 px-2 py-1 text-left text-xs text-foreground data-[focused=true]:ring-2 data-[focused=true]:ring-primary"
                    data-testid="cockpit-board-object"
                    data-quay-uri={focusable.uri}
                    data-quay-label={focusable.label}
                    data-quay-display={JSON.stringify(focusable.display)}
                    data-focused={isFocused ? 'true' : undefined}
                  >
                    <span
                      className="shrink-0 text-sm font-semibold tabular-nums text-foreground"
                      data-testid="cockpit-board-object-label"
                    >
                      {focusable.label}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col text-left">
                      <span
                        className="break-words text-xs font-semibold text-foreground"
                        title={taskId}
                        data-testid="cockpit-board-object-title"
                      >
                        {taskId}
                      </span>
                      {taskTitle !== undefined && (
                        <span
                          className="break-words text-[11px] text-muted-foreground"
                          data-testid="cockpit-board-object-subtitle"
                        >
                          {taskTitle}
                        </span>
                      )}
                    </span>
                    <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
                      {focusable.display.status}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {boardProjectId !== null && (
        <div className="min-h-0 flex-1 overflow-y-auto" data-testid="cockpit-board-panel">
          {/* QuayPanel owns the snapshot's four states — including its error branch with the
              retry button — so a failed read shows an error surface, never a blank stage. */}
          <QuayPanel
            projectId={boardProjectId}
            view={boardView}
            onRefresh={onRefreshBoard}
            onFocusTask={onFocusObject}
          />
        </div>
      )}

      {/* Opened by the report panel's profile refusal; the tab consumes the deep-link hint.
          Mounted only while open: the cockpit route is not inside the app's ThemeProvider in
          every harness, and Settings reads the theme as soon as it renders (it returns null
          before its hook would run otherwise). A closed dialog should cost nothing anyway. */}
      {inferenceSettingsOpen && (
        <Settings
          isOpen
          onClose={() => setInferenceSettingsOpen(false)}
          initialTab="inference"
          projectId={boardProjectId}
        />
      )}
    </div>
  );
}
