import { useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { Activity, Moon, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { classifyRunningSessions, useSessionHosts } from '@/shared/hooks/useSessionHosts';
import { useBusySessionIdSet, useProcessingSessions } from '@/shared/context/SessionProtectionContext';
import { useTickingNow } from '@/modules/sidebar/hooks/useTickingNow';
import { presentSessionActivity } from '@/modules/sidebar/utils/sessionActivityPresentation';
import type { LLMProvider, Project, ProjectSession, SessionActivity } from '@/shared/types';

/**
 * The Running view: the sessions with a turn in flight, above the resident
 * sessions a process is being held open for.
 *
 * Two groups rather than one flat list because the two are different answers to
 * "is anything happening": a turn in flight is work the user is waiting on, and
 * a resident host between turns is a process that will still be there in an
 * hour. A list that mixed them would make the count at its top ambiguous, which
 * is exactly the reading the sidebar badge exists to give — and the badge counts
 * only the first group, so a view that drew them as one list would contradict
 * the number a reader just saw.
 *
 * The two groups come from the two sources each of them is actually about. Which
 * sessions are *running* is the server-authoritative activity the rest of the
 * page reads — the activity dock's own `SessionActivity` membership and the
 * composer's stop entry are the same set — so the view can never lag the dock by
 * a poll interval and say "running" about a turn the dock has already seen end.
 * Which resident sessions are merely *held open* comes from the
 * `GET /api/session-hosts` listing, which is the only face that knows a process
 * exists between turns; that listing is not consulted for busy/idle at all.
 *
 * The rows are the view's own and not `SidebarProjectList`'s, because the second
 * group's rows carry a control — closing the held process — that a project row
 * has no place for. Their links are the same kind of link the other two sidebar
 * lists draw: `href` is kept so Ctrl/Cmd/middle-click can open a new tab, while a
 * plain left-click is intercepted and handed to the selection callback so the
 * session opens inside this document instead of reloading the page.
 */
type RunningViewProps = {
  /** Every project's sessions, for the row titles; the view never groups by project. */
  projects: Project[];
  /** The search box's text. Applied to the row titles, so the box is not inert here. */
  searchQuery: string;
  /**
   * Opens one of the rows' sessions in the app.
   *
   * The row knows only a session id, so the view resolves the owning project (or
   * `null` when the session is not on a loaded project payload — resident rows
   * are often not) and the provider from the data it already holds. `null` is
   * the same "no project" case the Conversations list passes: navigate to the
   * session anyway, the deep-link resolver on the workspace side fills in the
   * rest.
   */
  onSessionSelect: (projectId: string | null, sessionId: string, provider: LLMProvider) => void;
  t: TFunction;
};

/** What a row needs to open its session, resolved from the lists this view already reads. */
type RunningSessionTarget = {
  /** The row's display name, or `''` when no loaded payload names the session. */
  label: string;
  projectId: string | null;
  provider: LLMProvider;
};

/** The app's default provider, for a row no payload has named yet. */
const DEFAULT_PROVIDER: LLMProvider = 'claude';

/** A project row's provider, read from whichever of the two spellings its payload carries. */
function sessionProvider(session: ProjectSession): LLMProvider {
  const provider = session.__provider ?? session.provider;
  return typeof provider === 'string' && provider.trim() ? provider : DEFAULT_PROVIDER;
}

/** A session's display name, falling back to its id so a row is never blank. */
function sessionLabel(projectIndex: Map<string, RunningSessionTarget>, sessionId: string, t: TFunction): string {
  return projectIndex.get(sessionId)?.label || t('sessions.unnamed', 'Unnamed');
}

/**
 * Which group's header a set of rows is drawn under.
 *
 * The `data-running-group` values are the contract a reader outside this
 * component addresses each group by; they are ASCII and stable, while the
 * headings above them are translated.
 */
const RUNNING_GROUP = 'running';
const RESIDENT_IDLE_GROUP = 'resident-idle';

export default function RunningView({ projects, searchQuery, onSessionSelect, t }: RunningViewProps) {
  const { snapshot, close } = useSessionHosts();
  // The phase words and the elapsed wording are the chat dock's own keys, so
  // this surface reads them from the chat namespace rather than growing a
  // second vocabulary the dock would not recognise.
  const { t: tChat } = useTranslation('chat');
  const [closeError, setCloseError] = useState<string | null>(null);

  // The busy side is the page's one activity reading — the same `SessionActivity`
  // membership the activity dock and the composer's stop entry draw from — and the
  // listing below it only names the resident processes held open between turns.
  // Reading busy/idle off the one-second host poll here is what let the view and
  // the dock disagree for a beat after a turn ended; see `classifyRunningSessions`.
  const busySessionIds = useBusySessionIdSet();
  // The view draws every running session, so the whole map is the right
  // reading here: each row takes its own entry from it below.
  const activities = useProcessingSessions();
  const { running: runningIds, residentIdle: residentIdleIds } = useMemo(
    () => classifyRunningSessions(busySessionIds, snapshot),
    [busySessionIds, snapshot],
  );
  // Only a running group draws elapsed time, so the one-second tick exists
  // only while there is one.
  const now = useTickingNow(runningIds.length > 0);

  // `sessionId -> what its row needs to open it`, built once per project list and
  // host snapshot. The host listing names sessions by id only — it is the host
  // layer's view, not the sessions' — so the titles and owning projects have to
  // come from the rows the sidebar already holds. The listing *is* authoritative
  // for the provider (it reads the session record), and it knows sessions the
  // paginated project payloads never loaded, which is why it is merged over them.
  const targets = useMemo(() => {
    const index = new Map<string, RunningSessionTarget>();
    for (const project of projects) {
      for (const session of project.sessions ?? []) {
        const label =
          (typeof session.summary === 'string' && session.summary) ||
          (typeof session.name === 'string' && session.name) ||
          (typeof session.title === 'string' && session.title) ||
          '';
        index.set(String(session.id), {
          label,
          projectId: project.projectId ?? null,
          provider: sessionProvider(session),
        });
      }
    }
    for (const record of snapshot?.sessions ?? []) {
      const existing = index.get(record.appSessionId);
      if (existing) {
        existing.provider = record.provider;
      } else {
        index.set(record.appSessionId, { label: '', projectId: null, provider: record.provider });
      }
    }
    return index;
  }, [projects, snapshot]);

  const query = searchQuery.trim().toLowerCase();
  const matches = (sessionId: string): boolean =>
    query.length === 0 || sessionLabel(targets, sessionId, t).toLowerCase().includes(query);

  const running = runningIds.filter(matches);
  const residentIdle = residentIdleIds.filter(matches);

  const closeHost = (sessionId: string): void => {
    setCloseError(null);
    void close(sessionId).catch((error: unknown) => {
      // The server's refusal is the useful part — "this session is not resident"
      // and "no live host is serving it" are different answers — so it is shown
      // rather than swallowed. A row that silently did nothing would leave the
      // user clicking a button that appears broken.
      setCloseError(error instanceof Error ? error.message : String(error));
    });
  };

  if (runningIds.length === 0 && residentIdleIds.length === 0) {
    return (
      <div className="px-4 py-12 text-center md:py-8" data-running-view="true" data-running-empty="true">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-border/70 bg-muted/50 md:mb-3">
          <Activity className="h-6 w-6 text-muted-foreground" />
        </div>
        <h3 className="mb-2 text-base font-medium text-foreground md:mb-1">
          {t('running.emptyTitle', 'No sessions running')}
        </h3>
        <p className="text-sm text-muted-foreground">
          {t('running.emptyDescription', 'Active work will appear here while a provider is processing.')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-running-view="true">
      <RunningGroup
        group={RUNNING_GROUP}
        icon={<Activity className="h-3.5 w-3.5" />}
        title={t('running.groupRunning', 'Running')}
        idleHint={t('running.noMatchingSessions', 'No sessions match this search.')}
        sessionIds={running}
        targets={targets}
        activities={activities}
        now={now}
        onSessionSelect={onSessionSelect}
        t={t}
        tChat={tChat}
      />
      <RunningGroup
        group={RESIDENT_IDLE_GROUP}
        icon={<Moon className="h-3.5 w-3.5" />}
        title={t('running.groupResidentIdle', 'Resident (idle)')}
        idleHint={t('running.noMatchingSessions', 'No sessions match this search.')}
        sessionIds={residentIdle}
        targets={targets}
        activities={activities}
        now={now}
        onSessionSelect={onSessionSelect}
        t={t}
        tChat={tChat}
        onClose={closeHost}
      />
      {closeError ? (
        <p data-running-close-error="true" className="px-2 text-[11px] text-red-600 dark:text-red-400">
          {closeError}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One group: a header carrying the count, then a row per session.
 *
 * `count` is published as a data attribute as well as drawn, because the two are
 * not the same reading: the text is what a reader sees, and the attribute is
 * what a reader outside the component can compare against the listing without
 * parsing a translated sentence.
 */
function RunningGroup({
  group,
  icon,
  title,
  idleHint,
  sessionIds,
  targets,
  activities,
  now,
  onSessionSelect,
  t,
  tChat,
  onClose,
}: {
  group: string;
  icon: ReactNode;
  title: string;
  idleHint: string;
  sessionIds: string[];
  targets: Map<string, RunningSessionTarget>;
  activities: ReadonlyMap<string, SessionActivity>;
  now: number;
  onSessionSelect: (projectId: string | null, sessionId: string, provider: LLMProvider) => void;
  t: TFunction;
  tChat: TFunction;
  onClose?: (sessionId: string) => void;
}) {
  // The resident group is the group with no turn: its rows say `idle` and
  // publish no phase, which is the reading that tells a reader the session is
  // held open between turns rather than working.
  const isResidentIdleGroup = group === RESIDENT_IDLE_GROUP;

  /**
   * Left-click keeps in-app navigation; Ctrl/Cmd/Shift/Alt and the middle button
   * (never reaching this handler) use the `href` to open a new tab or window.
   *
   * This is the same interception the project and conversation rows make, and it
   * is why the row is not a plain anchor: an unintercepted link on a
   * client-routed page reloads the whole document, which loses every piece of
   * in-memory state the page was holding to show a URL it could have reached by
   * routing.
   */
  const openSession = (event: MouseEvent<HTMLAnchorElement>, sessionId: string): void => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const target = targets.get(sessionId);
    onSessionSelect(target?.projectId ?? null, sessionId, target?.provider ?? DEFAULT_PROVIDER);
  };

  return (
    <section data-running-group={group} data-running-group-count={sessionIds.length} className="space-y-1">
      <div className="mx-2 flex items-center justify-between rounded-lg border border-border/60 bg-card/50 px-3 py-2 shadow-sm">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            {icon}
          </span>
          <span className="truncate text-xs font-normal text-foreground">{title}</span>
        </div>
        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-normal text-emerald-700 dark:text-emerald-300">
          {sessionIds.length}
        </span>
      </div>

      {sessionIds.length === 0 ? (
        <p className="px-4 py-2 text-[11px] text-muted-foreground">{idleHint}</p>
      ) : (
        sessionIds.map((sessionId) => {
          const activity = isResidentIdleGroup ? undefined : activities.get(sessionId);
          const presented = presentSessionActivity(activity, now, tChat);

          return (
            <div
              key={sessionId}
              data-running-session={sessionId}
              // The phase attributes are the row's contract with a reader
              // outside the component: only a session with a turn publishes
              // them, so a resident-idle row cannot be mistaken for a working
              // one by the attribute a criterion looks for.
              data-activity-phase={presented.phase ?? undefined}
              {...(presented.phase === 'tool' ? { 'data-activity-tool': presented.toolName ?? '' } : {})}
              data-activity-elapsed={presented.elapsedMs ?? undefined}
              className="mx-2 flex items-center gap-1 rounded-lg border border-border/50 bg-card/30 px-2 py-1.5"
            >
              <a
                href={`/session/${sessionId}`}
                title={sessionLabel(targets, sessionId, t)}
                onClick={(event) => openSession(event, sessionId)}
                className="min-w-0 flex-1 truncate text-xs text-foreground hover:underline"
              >
                {sessionLabel(targets, sessionId, t)}
              </a>
              {isResidentIdleGroup ? (
                <span data-running-idle="true" className="flex-shrink-0 text-[10px] text-muted-foreground">
                  {t('running.idle', 'Idle')}
                </span>
              ) : (
                <span data-activity-label="true" className="flex flex-shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
                  {presented.phaseLabel ? <span className="truncate">{presented.phaseLabel}</span> : null}
                  {presented.elapsedLabel ? (
                    <span data-activity-elapsed-label="true" className="tabular-nums">
                      {presented.elapsedLabel}
                    </span>
                  ) : null}
                </span>
              )}
              {onClose ? (
                <button
                  type="button"
                  data-running-close="true"
                  // The visible word alone ("Close") is not a name a screen reader
                  // can attribute to a row, so the accessible name states which
                  // session the button belongs to. Both are shipped strings: the
                  // label is not assembled from the title in code.
                  aria-label={t('running.closeLabel', {
                    title: sessionLabel(targets, sessionId, t),
                    defaultValue: 'Close resident session {{title}}',
                  })}
                  onClick={() => onClose(sessionId)}
                  className="flex h-5 flex-shrink-0 items-center gap-0.5 rounded-md px-1 text-[10px] text-muted-foreground hover:bg-accent/80 hover:text-foreground"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  {t('running.close', 'Close')}
                </button>
              ) : null}
            </div>
          );
        })
      )}
    </section>
  );
}
