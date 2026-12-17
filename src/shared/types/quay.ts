/** Quay wire types: the project status snapshot, loop/panel readings and the cross-project fleet summary. */
import type { ProjectSessionMeta, ProjectTaskmasterInfo } from '@/shared/types/internals';
import type { ProjectSession } from '@/shared/types/projectsSessions';

//----------------- QUAY STATUS ------------

/**
 * Quay driver reading. `not-configured` means the project has no `.quay/config.yml`
 * at all; `unavailable` means it has one but its driver command did not answer, so
 * the state is *unknown* rather than absent — rendering the two the same would
 * claim a configured project is unconfigured.
 */
export type QuayDriverState = 'running' | 'idle' | 'stale' | 'not-configured' | 'unavailable';

/** Driver summary attached to a Tier-2 quay snapshot and rendered by the panel header. */
export type QuayDriverSummary = {
  state: QuayDriverState;
  alive: boolean;
  running: boolean;
  lastRecordAt: string | null;
};

/**
 * How the quay kernel the loop is RUNNING compares with the quay version installed on this
 * host — the client mirror of the server's `QuayLoopVersionRelation`.
 *
 * The four states are mutually exclusive readings, not a numeric scale: `current` means the
 * running kernel's version equals the installed one, `behind` means it is older, `ahead` means
 * it is newer, and `not-evaluated` means quay could not take the reading at all. `not-evaluated`
 * must never be rendered as `current`: "could not tell" is not "up to date".
 */
export type QuayLoopVersionRelation = 'current' | 'behind' | 'ahead' | 'not-evaluated';

/** The running kernel vs. installed version reading for the loop's anchor. */
export type QuayLoopKernel = {
  /** The version the running kernel reports it loaded, or `null` when unread. */
  loaded: string | null;
  /** The version installed on this host, or `null` when unread. */
  installed: string | null;
  /** The four-state comparison; `not-evaluated` is never collapsed into `current`. */
  relation: QuayLoopVersionRelation;
  /** Why `relation` is `not-evaluated`; `null` when the relation is determinate. */
  reason: string | null;
};

/**
 * quay's own reading of `<project>/.quay/plugin` against the core plugin root the running
 * kernel belongs to. `state` follows the same four-state vocabulary as the kernel relation;
 * the whole object is `null` when the driver status carried no pointer segment at all.
 */
export type QuayLoopPointer = {
  /** Four-state link-vs-core reading, never defaulting an unknown value to `current`. */
  state: QuayLoopVersionRelation;
  /** Version of the plugin pinned by `<project>/.quay/plugin`, or `null` when unread. */
  linkVersion: string | null;
  /** Version of the core plugin root the running kernel belongs to, or `null` when unread. */
  coreVersion: string | null;
};

/**
 * Whether Claude Code has marked the running kernel's version directory for deletion.
 * `not-evaluated` and `not-applicable` are never folded into `none`.
 */
export type QuayLoopOrphanState = 'none' | 'marked' | 'not-evaluated' | 'not-applicable';

/** The orphan-marker reading for the kernel directory the loop is running from. */
export type QuayLoopOrphan = {
  /** Whether the running kernel's version directory is orphan-marked. */
  state: QuayLoopOrphanState;
  /** Marker timestamp as ISO-8601, or `null` unless `state` is `marked`. */
  markedAt: string | null;
  /** `markedAt` + 14 days, or `null` unless `state` is `marked`. */
  removeAfter: string | null;
};

/**
 * Whether each quay driver kind is drained (halted) in this project. `null` means the control
 * file exists but its flag could not be read; `null` is never folded into `false`.
 */
export type QuayLoopDrain = {
  worker: boolean | null;
  promotion: boolean | null;
  quality: boolean | null;
};

/**
 * The loop's overall running-status reading, mirroring the server's `QuayLoopStatus`.
 *
 * A missing or `null` reading on `QuaySnapshot.loop` means "the loop status was not read",
 * which must never be rendered as "everything is normal": every field here has an explicit
 * unknown state (`not-evaluated` / `null`) for exactly that reason.
 */
export type QuayLoopStatus = {
  /** PID of the anchor process the loop runs under, or `null` when not reported. */
  anchorPid: number | null;
  /** Running-kernel vs. installed-version reading. */
  kernel: QuayLoopKernel;
  /** The `.quay/plugin` pointer reading, or `null` when the CLI carried no pointer segment. */
  pointer: QuayLoopPointer | null;
  /** Per-kind drain (halt) flags. */
  drain: QuayLoopDrain;
  /** Whether the running kernel's version directory is orphan-marked for deletion. */
  orphan: QuayLoopOrphan;
  /** When this reading was taken, ISO-8601. */
  observedAt: string;
};

/** One row of the panel's per-entity detail list; only the fields the panel renders. */
export type QuayListItem = {
  id: string;
  title: string;
  status: string;
  /**
   * The row's last-updated instant as ISO-8601, or `null` when quay reported no
   * usable timestamp for it. Every one of these lists is ranked by this value, so
   * the rows render it — the ordering key would otherwise be invisible. `null`
   * renders as the em-dash placeholder, never as `never`.
   */
  updatedAt: string | null;
  /**
   * The row kind, when the source verb reports one. Only `goal list --json` does:
   * its rows are either `goal` or `criterion` (an acceptance criterion stored in the
   * same store). Criterion rows are never goals and the goal-card payload excludes
   * them, but a cached snapshot written before that filter can still carry one, so
   * the card checks this rather than trusting the list.
   */
  kind?: string;
};

/** Task counts read from `quay task list --json`; the panel shows the status breakdown. */
export type QuayTaskCounts = {
  total: number;
  byStatus: Record<string, number>;
  ready: number;
  needsHuman: number;
  done: number;
  /** Up to ten tasks, most recently updated first, rendered as the "Recent tasks" list. */
  recent: QuayListItem[];
};

/** Goal counts read from `quay goal list --json`; the panel shows the status breakdown and recent goals. */
/**
 * Goal counts read from `quay goal list --json`.
 *
 * The verb returns the goal store's rows unfiltered — goals AND the acceptance
 * criteria kept in the same store (`kind: 'criterion'`). These counts are the goal
 * reading only: the server drops criterion rows before counting, so `total`,
 * `achieved` and `breakdown` all exclude them. A row from a CLI that predates
 * `kind` is treated as a goal.
 */
export type QuayGoalCounts = {
  total: number;
  achieved: number;
  /** Per-status grouping plus the most recently updated goals, for the "Stage goals" card. */
  breakdown: QuayGoalBreakdown;
};

/**
 * Stage-goals card payload: goal counts per status, plus the recent goals as display
 * rows. Like the counts, the rows are goal-kind only — criterion rows are filtered
 * out before they reach the card.
 */
export type QuayGoalBreakdown = {
  /** Counts keyed by the CLI's own status string (`active`/`achieved`/`draft`/`superseded`/…). */
  byStatus: Record<string, number>;
  /** Up to ten goals, most recently updated first. */
  recent: QuayListItem[];
};

/** ADR counts read from `quay adr list --json`; `recent` feeds the "ADRs" list. */
export type QuayAdrCounts = {
  total: number;
  /** Up to ten ADRs, most recently updated first. Empty when quay reports none. */
  recent: QuayListItem[];
};

/** Issue counts read from `quay config validate --json`. */
export type QuayConfigIssueCounts = {
  total: number;
  errors: number;
};

/** Current full-suite reading from `.quay/full-suite-state.json`; `null` means no run state is on disk. */
export type QuaySuiteState = {
  state: string;
  runner: string | null;
  scope: string | null;
  /** ISO timestamp the run started, as the carrier file stores it. */
  startedAt: string | null;
  /** Unix epoch **seconds** the run finished, as the carrier file stores it. */
  finishedAt: number | null;
  durationMs: number | null;
  laneCount: number | null;
  commit: string | null;
  taskId: string | null;
  runId: string | null;
};

/** One history round from `.quay/verification-round.jsonl`; the heavy per-file detail is dropped. */
export type QuayTestRoundSummary = {
  round: number;
  startedAt: string | null;
  durationMs: number | null;
  pass: number | null;
  fail: number | null;
  tests: number | null;
  state: string;
};

/** Tests card payload: the current run (if any) plus the most recent history rounds. */
export type QuayTestsSummary = {
  current: QuaySuiteState | null;
  recentRounds: QuayTestRoundSummary[];
};

/** One fan-in attempt from `.quay/worker-outcome.jsonl`. */
export type QuayFanInAttemptSummary = {
  task: string;
  outcome: string;
  /** Lock acquisition as Unix epoch **seconds** (quay's own unit); the panel converts to ms. */
  lockAcquireEpoch: number | null;
  /** Lock release as Unix epoch **seconds**; `null` when the attempt never released the lock. */
  lockReleaseEpoch: number | null;
};

/** Fan-in card payload: the most recent mechanical fan-in attempts across all tasks. */
export type QuayFanInSummary = {
  recent: QuayFanInAttemptSummary[];
};

/**
 * How one Tests / Fan-in reading was obtained, reported beside the reading itself.
 *
 * The four carrier states are quay's own (`quay suite` / `quay driver log` publish them), passed
 * through untouched. The last two are this side's: `verb-unavailable` is the honest reading of an
 * older pinned CLI that does not have the verb at all, and `failed` is a body that came back but
 * could not be read as the documented document. Neither is ever drawn as "no records" — a failed
 * read is not an empty history.
 */
export type QuayCarrierReading = {
  state: 'ok' | 'absent' | 'unreadable' | 'empty-writer-zero-records' | 'verb-unavailable' | 'failed';
  /** Why the reading is what it is, or `null` when the state needs no explanation. */
  reason: string | null;
};

/**
 * One live obstruction as the pulse strip's blocked row draws it, read from the task store.
 *
 * The group is keyed by the NORMALISED failure signature (digits replaced with `#`), never by
 * task id: two tasks red at the same step are one obstruction with `occurrences` entries. `since`
 * is the earliest occurrence, so retrying a task extends the segment instead of resetting the
 * clock. `dependents` is the impact reading — the unfinished tasks whose `depends_on` names a
 * member of the group — which is what the `⛔ N` end label counts.
 */
export type QuayBlockerSummary = {
  /** Representative task id (the earliest occurrence), used by the tooltip and the focus action. */
  taskId: string;
  /** When the obstruction began, ISO-8601. */
  since: string;
  /** The normalised failure signature the group is keyed by. */
  signature: string;
  /** How many tasks currently carry this signature. */
  occurrences: number;
  /** Unfinished tasks waiting on a member of the group, sorted and unique. */
  dependents: string[];
};

/**
 * The compact per-project reading behind one `PulseStrip`.
 *
 * Assembled server-side from the SAME sources the Quay panel's cards read (the `lanes` document
 * for in-flight state, the `.quay/` carriers for fan-in/test history, the task store for
 * blockers), so the strip's counts and the cards cannot disagree. It is deliberately a separate
 * bundle from `QuaySnapshot`: the cockpit draws one strip per fleet tile and must not pay for the
 * goals, ADRs, config and dashboard reads a full snapshot performs.
 *
 * `inFlight: null` / `blockers: null` mean the source could not be read, never "nothing there".
 * A read source that is merely quiet yields `[]`.
 */
export type QuayPulseSummary = {
  /** The instant this reading was taken, ISO-8601 — the strip's `now`. */
  generatedAt: string;
  inFlight: QuayInFlightTask[] | null;
  /** In-flight lane reading; only its live intervals are plotted, so a null is tolerable. */
  gantt: QuayGanttLanes | null;
  tests: QuayTestsSummary;
  fanIn: QuayFanInSummary;
  blockers: QuayBlockerSummary[] | null;
};

/**
 * One of quay's published in-flight phases — the values its `dashboard-kernel` marks a live
 * interval with. Re-declared (not imported from the plugin) for the same reason as the Loops
 * pulse types below: the plugin is an external, per-project artifact resolved at runtime, so
 * this set is the contract.
 */
export type QuayInFlightPhase = 'implementing' | 'fan-in' | 'awaiting-land' | 'landed';

/**
 * One task a project's quay worker reports as being in flight right now, as the Loop
 * pulse gantt plots it. Projected by the backend
 * (`server/modules/quay/quay.service.ts`) and already present in the
 * `GET /:projectId/snapshot` response body; `QuayPanel`'s "In flight" card is the
 * consumer. Field names and units mirror the backend `QuayInFlightTask` verbatim.
 *
 * The task set and each row's `phase` come from the SAME `lanes` reading the Loop
 * pulse gantt is built from — quay's `readLive`, which drops already-landed tasks — so
 * the card can never disagree with the gantt about which tasks are running. The round
 * carrier only supplies the supplementary fields (`startedAt`, `lastHeartbeat`,
 * `workerPid`).
 */
export type QuayInFlightTask = {
  taskId: string;
  /** quay's published in-flight phase for the task's interval. */
  phase: QuayInFlightPhase;
  /** The task's dispatch instant (ISO), or `null` when the round record carries none. */
  startedAt: string | null;
  /** The instant the reading was written (ISO) — the round heartbeat, or the lane clock's read instant. */
  lastHeartbeat: string;
  /** The worker-driver loop's process id, or `null` when the record carries none. */
  workerPid: number | null;
};

/**
 * One merged in-flight-or-historical run interval for the Loop pulse gantt.
 *
 * Field-for-field the shape quay's own `quay/dashboard-kernel` publishes as
 * `LiveGanttInterval`, as relayed inside the `quay lanes --json` document — the packed
 * lanes below are computed by quay (never re-derived here), so this type is a *contract*
 * with that kernel rather than a local model.
 * `phase` (an in-flight run) and `finalState`/`fanInOutcome` (a finished one) are
 * mutually exclusive: exactly one side is non-null.
 */
export type QuayGanttInterval = {
  taskId: string;
  runId: string;
  /** Interval start, Unix epoch **milliseconds**. */
  startMs: number;
  /** Interval end, Unix epoch milliseconds; `now` for a run still in flight. */
  endMs: number;
  /** One of quay's published in-flight phases, or `null` for a historical interval. */
  phase: string | null;
  /** One of quay's published terminal states, or `null` for an in-flight interval. */
  finalState: string | null;
  /** The mechanical fan-in outcome, when the historical record carried one. */
  fanInOutcome: string | null;
};

/**
 * Loop pulse card payload: the document `quay lanes --json` prints for one time window
 * (quay's own `packLanes` output, plus the window and clock it was read at).
 *
 * `lanes` is indexed by lane (at most `FIXED_GANTT_LANES` = 5 of them) and each lane
 * holds its intervals in start order. `overflow` is the count of intervals that had no
 * free lane — quay deliberately does not drop them, so `lanes` alone does NOT account
 * for every interval whenever `overflow > 0`; a renderer must surface that count or it
 * silently loses data.
 */
export type QuayGanttLanes = {
  /** The window the intervals were filtered to, in hours (quay's own closed set, 1 … 720). */
  windowHours: number;
  /** The `now` instant the intervals were merged against, Unix epoch milliseconds. */
  nowMs: number;
  lanes: QuayGanttInterval[][];
  overflow: number;
};

/**
 * Why a Loop pulse lane reading is missing, when it is.
 *
 * The card must not collapse every missing reading into one sentence: "the installed plugin has
 * no `lanes` verb" is the normal state of an un-upgraded project, "the verb silently clamped a
 * 7d/30d request back to its default" is a normal state of a plugin that predates wide windows,
 * and "the verb ran and its document could not be read" is a read failure. Those are different
 * facts and the reader acts differently on each — two call for an upgrade, one for a retry.
 */
export type QuayGanttUnavailableReason = 'plugin-lacks-lanes-verb' | 'plugin-lacks-wide-window' | 'lanes-read-failed';

/**
 * The lanes-only reading the title bar's mini gantt polls
 * (`GET /api/quay/:projectId/lanes`), mirroring the backend's `QuayLanesReading` verbatim.
 *
 * It is deliberately narrower than `QuaySnapshot`: the title bar needs only the packed lanes,
 * so polling the snapshot every 30 seconds would spawn the task/goal/ADR/driver reads for a
 * chart that draws none of them. `gantt: null` is "no lane reading", never "nothing ran" —
 * `ganttUnavailable` says why in that case.
 */
export type QuayLanesReading = {
  ok: true;
  gantt: QuayGanttLanes | null;
  ganttUnavailable: QuayGanttUnavailableReason | null;
  /** When the reading was assembled, ISO-8601. */
  generatedAt: string;
};

/** One task the session's message text names, joined against the task store. */
export type QuaySessionMentionTask = {
  taskId: string;
  title: string;
  /** The task's stored status (`ready`, `needs-human`, `done`, `superseded`, …). */
  status: string;
  /** The task's in-flight lane phase, or `null` when it is not in flight. */
  phase: string | null;
  /** The goal the task belongs to, or `null` when it carries none. */
  goalId: string | null;
  /** How many times the id appeared across the session's message bodies. */
  mentionCount: number;
  /** The instant of the most recent mention (ISO-8601), or `null`. */
  lastMentionAt: string | null;
};

/** One goal the session's reading names — directly in the text, through a task, or both. */
export type QuaySessionMentionGoal = {
  goalId: string;
  title: string;
  status: string;
  /** How many of the listed tasks point at this goal. */
  viaTaskCount: number;
  /** Whether the goal's own id appeared in the message text. */
  mentionedDirectly: boolean;
  /**
   * How many criteria linked to this goal the store reports (a superseded/retired criterion is
   * not counted). `null` when the goal list could not be read, so the UI can tell "no criteria"
   * apart from "the vocabulary was unreadable".
   */
  criteriaTotal: number | null;
  /** How many of {@link criteriaTotal} are achieved; `null` on the same unreadable-read arm. */
  criteriaAchieved: number | null;
};

/**
 * The session's mention reading (`GET /api/quay/:projectId/session-mentions`): every task and
 * goal the conversation's own prose names. Read once when the title bar's popover opens, never
 * polled — the transcript behind it only grows on the user's own turns.
 */
export type QuaySessionMentionsReading = {
  ok: true;
  sessionId: string;
  projectId: string;
  tasks: QuaySessionMentionTask[];
  goals: QuaySessionMentionGoal[];
  /**
   * Whether the session's transcript could be read. `unreadable` is reported alongside empty
   * `tasks`/`goals`, so the popover can say "could not read the conversation" instead of
   * "the conversation mentioned nothing".
   */
  transcript: 'ok' | 'unreadable';
  /** When this reading was assembled, ISO-8601. */
  generatedAt: string;
};

/**
 * The stage one task sits at in its session's task chain — the server's own stage vocabulary
 * (`session-task-chain.service.ts`), mirrored here so the UI never invents a stage.
 */
export type SessionTaskChainStage =
  | 'filed'
  | 'ready'
  | 'in-progress'
  | 'landed'
  | 'built'
  | 'running'
  | 'blocked'
  | 'needs-human'
  | 'superseded'
  | 'unknown';

/** One task this session created or edited, as `GET /session-task-chain` reports it. */
export type SessionTaskChainEntry = {
  taskId: string;
  title: string;
  status: string;
  stage: SessionTaskChainStage;
  origin: 'created' | 'edited';
  landCommit: string | null;
  blockedReason: string | null;
};

/** Every stage's count, plus the total; the compact chat bar renders a subset. */
export type SessionTaskChainCounts = {
  total: number;
  filed: number;
  ready: number;
  inProgress: number;
  landed: number;
  built: number;
  running: number;
  blocked: number;
  needsHuman: number;
  superseded: number;
  unknown: number;
};

/** One session's whole task-chain reading. */
export type SessionTaskChainReading = {
  sessionId: string;
  projectId: string;
  created: string[];
  edited: string[];
  counts: SessionTaskChainCounts;
  tasks: SessionTaskChainEntry[];
  checkedAt: string;
};

/**
 * The one time window the Quay tab's three charts share, in Unix epoch milliseconds.
 *
 * Derived once by `QuayPanel` from the Loop pulse reading (`QuayGanttLanes.windowHours` and
 * `nowMs`) and handed to the gantt, the Tests bar and the Fan-in bar, so no chart adapts a
 * window to whatever records it happens to hold. `endMs` is the `now` instant the charts mark:
 * the window is always `[now - windowHours, now]`. Both consumers (`QuayPanel` passes it,
 * `TimelineBar` maps time through it) read the same declaration, so they cannot disagree about
 * what "the window" is.
 */
export type QuayTimelineWindow = {
  /** Left edge of the window, Unix epoch milliseconds. */
  startMs: number;
  /** Right edge of the window — the `now` instant the charts mark, Unix epoch milliseconds. */
  endMs: number;
};

/** Tier-2 read-only snapshot of one project's quay state, rendered by `QuayPanel`. */
export type QuaySnapshot = {
  projectId: string;
  projectPath: string;
  /**
   * The project's quay-fleet registry id, read from the fleet registry by matching the project
   * root. It is the ONLY project segment a `quay://` reference may carry, because the fleet
   * dereferences references by its own registry id and a Cloudpit UUID reads `unknown-project`
   * there. `null` means the root is not registered with quay-fleet: the panel then declares no
   * addressable objects and says so, rather than minting a UUID reference. Absent is the same
   * reading as `null` (a snapshot from an older backend).
   */
  fleetProjectId?: string | null;
  generatedAt: string;
  /** True when the snapshot was served from the backend's TTL cache rather than a fresh CLI pass. */
  cached: boolean;
  driver: QuayDriverSummary | null;
  /**
   * The loop's overall running-status reading (kernel version, `.quay/plugin` pointer, drain
   * flags, orphan countdown). OPTIONAL and nullable so a snapshot cached before this field
   * existed — or a request whose `driver status` read failed — reads as "not reported", never
   * as "the loop is healthy". Absent and `null` are equivalent.
   */
  loop?: QuayLoopStatus | null;
  tasks: QuayTaskCounts | null;
  goals: QuayGoalCounts | null;
  adrs: QuayAdrCounts | null;
  configIssues: QuayConfigIssueCounts | null;
  /** Tests card: the current suite run plus recent history rounds, read from `.quay/` carrier files. */
  tests: QuayTestsSummary;
  /** Fan-in card: recent mechanical fan-in attempts, read from `.quay/worker-outcome.jsonl`. */
  fanIn: QuayFanInSummary;
  /**
   * How the two readings above were obtained. OPTIONAL and nullable so an older cached snapshot
   * reads as "not reported": absent is never "ok", because a snapshot written before this field
   * carried no carrier reading to report.
   */
  carrierReadings?: {
    suite: QuayCarrierReading;
    fanIn: QuayCarrierReading;
  };
  /**
   * Pulse strip's blocked row: the live obstructions in this project's task store, merged by
   * failure signature (see `QuayBlockerSummary`). OPTIONAL and nullable so an older backend /
   * cached snapshot reads as "not reported": absent or `null` is an unread store, `[]` is a read
   * store with nothing blocked — the two must never be collapsed.
   */
  blockers?: QuayBlockerSummary[] | null;
  /**
   * In-flight card: the tasks the worker currently has in flight, taken from the SAME
   * `lanes` reading the Loop pulse gantt is built from (`gantt` below) — so the card and
   * the gantt name the same set, and a landed task (which quay's `readLive` drops) never
   * appears here. `null` means there was no lane reading at all (no authoritative set to
   * name), `[]` means the reading was taken and nothing is running — the two must never
   * be collapsed into one another.
   */
  inFlight: QuayInFlightTask[] | null;
  /**
   * Loop pulse card: quay's own packed gantt lanes over one time window.
   *
   * Optional because the backend does not produce this reading yet — it requires a
   * published quay build that can supply packed lanes, which does not exist at the time
   * of writing. Present-and-`null` and absent are therefore the same to a caller:
   * "not reported". A reader must not treat either as "no intervals" — an unread lane
   * set and a genuinely idle window are different readings, and only the second means
   * nothing ran.
   */
  gantt?: QuayGanttLanes | null;
  /**
   * Why `gantt` is missing, when it is: the installed plugin has no `lanes` verb, or the verb
   * ran and its document was unreadable. `null` when `gantt` is present. Kept beside `gantt`
   * rather than folded into it so the card can state the *actual* reason instead of one
   * generic sentence — an un-upgraded plugin and a failed read are different facts.
   */
  ganttUnavailable?: QuayGanttUnavailableReason | null;
  /**
   * Link to quay's own `quay serve` dashboard when a live web service is
   * reported; `null` when no dashboard is running (a normal state, not an error).
   */
  dashboardUrl: string | null;
  /** Non-fatal per-command failures; the panel surfaces them instead of hiding a partial read. */
  warnings: string[];
  /**
   * The server's fleet CLI reading for this snapshot. Optional because an older backend does
   * not send it (and the cached Tier-2 path may predate the field); absent is "not reported",
   * never "the CLI is missing". The panel uses it to state ONE cause (missing / incompatible /
   * no-handshake) instead of repeating 「未登记」 per card.
   */
  fleet?: QuayFleetCliReading;
};

/** Tier-1 reading returned by `GET /api/quay/:projectId/status`. */
export type QuayProjectStatus = {
  projectId: string;
  projectPath: string;
  hasQuayConfig: boolean;
};

//----------------- QUAY FLEET SUMMARY ------------

/**
 * One project's task status counts from `GET /api/quay/fleet-summary`; the sidebar's
 * project row renders the todo / ready / needs-human numbers as its task badge.
 */
export type QuayFleetTaskCounts = {
  /** Every task the store reports, including statuses the badge has no bucket for. */
  total: number;
  todo: number;
  ready: number;
  needsHuman: number;
  done: number;
};

/** One quay project's entry in the eager cross-project fleet summary. */
export type QuayFleetProjectSummary = {
  projectId: string;
  projectPath: string;
  /**
   * The project's quay-fleet registry id — the `quay://` project segment. `null` (or absent)
   * means its root is not registered with quay-fleet, so the project declares no addressable
   * objects. Never fall back to `projectId`: a Cloudpit UUID is not a fleet handle.
   */
  fleetProjectId?: string | null;
  /** The worker driver reading; `unavailable` means the status command did not answer. */
  driver: { state: QuayDriverState };
  tasks: QuayFleetTaskCounts;
  /**
   * The compact pulse reading behind this tile's `PulseStrip`. OPTIONAL: an older server does
   * not send it, and the tile then says "not reported" rather than drawing an empty (idle) row.
   */
  pulse?: QuayPulseSummary | null;
  /** Whether this entry was served from the backend's per-project TTL cache. */
  cached: boolean;
  /** The backend's reason when this project's reading failed; `null` on success. */
  error: string | null;
};

/**
 * The contracts a `quay-fleet --version --json` handshake declares. The cockpit and the panel
 * compare them with what the server build supports; `version` below is informational only.
 */
export type QuayFleetContracts = {
  wallUri: string;
  registry: number;
  interfaceSession: string;
};

/**
 * How the server's CLI locator reads this host.
 *
 * `missing` and `incompatible` are hard failures (no handle may be minted); `no-handshake`
 * stays usable during the transition (an older fleet that does not answer `--version`).
 */
export type QuayFleetCliState = 'ok' | 'missing' | 'incompatible' | 'no-handshake';

/** The locator's complete reading, as `GET /api/quay/fleet-summary` and the snapshot carry it. */
export type QuayFleetCliReading = {
  available: boolean;
  state: QuayFleetCliState;
  /** The selected binary, or `null` when none of the three lookups found one. */
  binPath: string | null;
  /** The CLI's self-reported version, for display/logging only. */
  version: string | null;
  /** The contracts it declared, or `null` for `no-handshake`/`missing`. */
  contracts: QuayFleetContracts | null;
  /** One sentence naming the failure, `null` exactly when the state is `ok`. */
  reason: string | null;
};

/**
 * The eager cross-project reading behind the project-row task badges. It carries driver
 * state and task counts only: goals, in-flight tasks and the gantt stay on the lazy
 * Tier-2 snapshot that is read when a project is opened.
 */
export type QuayFleetSummary = {
  projects: QuayFleetProjectSummary[];
  /**
   * Whether the server could ask `quay-fleet` at all. `available: false` means the CLI was
   * missing or speaks an incompatible contract, so EVERY project's `fleetProjectId` is null
   * for one reason the cockpit must state once ("set QUAY_FLEET_BIN") rather than per tile.
   * Absent when talking to a server that predates the reading; treat that as available.
   *
   * The locator fields are OPTIONAL for that same backward compatibility: an older server
   * sends only `{available, reason}`, and a reader must not infer a state it was not given.
   */
  fleet?: {
    available: boolean;
    reason: string | null;
    state?: QuayFleetCliState;
    binPath?: string | null;
    version?: string | null;
    contracts?: QuayFleetContracts | null;
  };
  generatedAt: string;
  ttlPerProjectMs: number;
  /** `true` only when every project in the response came from the TTL cache. */
  cached: boolean;
};

// ---------------------------

// After the projectName → projectId migration the backend no longer returns a
// folder-derived `name` string. Projects are now addressed everywhere by the
// DB-assigned `projectId` (primary key in the `projects` table), and the UI
// uses the same identifier for routing, state keys and API calls.
/** A workspace project as the UI knows it: identity, path, star state and its loaded sessions. */
export type Project = {
  projectId: string;
  displayName: string;
  fullPath: string;
  path?: string;
  isStarred?: boolean;
  sessions?: ProjectSession[];
  sessionMeta?: ProjectSessionMeta;
  /** Per-project rules (regex sources, case-insensitive, unanchored) that hide sessions by name; null/absent means none. */
  sessionFilter?: { hide: string[] } | null;
  taskmaster?: ProjectTaskmasterInfo;
  /** Tier-1 quay reading attached by the projects listing; drives the sidebar badge and the Quay tab. */
  hasQuayConfig?: boolean;
  /**
   * Tier-1 architecture reading attached by the projects listing (ADR-005
   * decision 1): whether the project carries `.archguard/query/manifest.json`.
   * It gates the architecture tab; absent on realtime snapshots that predate it,
   * exactly like {@link hasQuayConfig}.
   */
  hasArchguardCache?: boolean;
  [key: string]: unknown;
};

/**
 * A project's session-name filter, as a value: true when a session must stay out
 * of the project's visible list, false when it belongs there.
 *
 * It is declared here, in shared, rather than beside its implementation in
 * `project-workspace` because its second consumer is `sidebar`, which may not
 * import project-workspace: project-workspace already imports the sidebar's
 * stored-preference helpers, so the reverse import would close a cycle the
 * module-boundaries lint rejects. Instead `useProjectsState` (which owns the
 * rule runtime) passes the predicate down through the sidebar's props, and the
 * sidebar applies it to its own state — same rules, one implementation, no edge
 * between the two modules beyond the one that already exists.
 *
 * `keepSessionIds` and `isShowingHidden` are the two exemptions the Projects
 * list applies. The Conversations feed passes an empty set and `false`: the
 * reload it has to match (`GET /api/providers/sessions/recent`) applies no
 * exemption at all, and a live view that kept a row the reload drops is exactly
 * the bug this predicate is threaded for.
 */
export type SessionHiddenByProjectFilter = (
  project: Project,
  session: ProjectSession,
  keepSessionIds: ReadonlySet<string>,
  isShowingHidden: boolean,
) => boolean;

/** Progress payload streamed while the backend enumerates projects, used to drive the sidebar loading bar. */
export type LoadingProgress = {
  kind?: 'loading_progress';
  phase?: string;
  current: number;
  total: number;
  currentProject?: string;
  [key: string]: unknown;
};
