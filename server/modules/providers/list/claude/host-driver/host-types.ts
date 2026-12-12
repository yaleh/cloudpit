import type { AnyRecord } from '@/shared/types.js';
import type { ClaudeBackgroundWorkEvent } from './claude-per-run-host-driver.provider.js';

import type {
  ClaudeResidentHostPort,
  ClaudeResidentProcessFactory,
  ClaudeResidentQuery,
  ClaudeResidentReconcileMode,
  ClaudeResidentRunStoppedEvent,
} from '../lifecycle/resident-process.types.js';
import type { ClaudeResidentRunRegistryPort } from '../lifecycle/resident-ledger-runtime.js';
import type { ClaudeUnattendedWorkEvent } from '../lifecycle/resident-turn.types.js';
import type { ClaudeResidentOutcomeRegistry } from '../lifecycle/claude-resident-outcome-registry.js';
import type { ClaudeResidentLifecycleOutcomeRegistry } from '../lifecycle/claude-resident-lifecycle-outcome-registry.js';

export const HELD_WORK_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set([
  'init',
  'task_started',
  'task_notification',
  'background_tasks_changed',
]);

/**
 * The file this driver was defined in.
 *
 * The mirror of `HANDLERS_SOURCE` in `claude-resident-outcome-handlers.ts`: a
 * criterion compares a registered handler's `source` with this value to show the
 * handler came from outside the driver rather than from here. Read off the
 * module's own URL so both sides survive the compiled layout (where each ends in
 * `.js`) without either hard-coding a checkout location.
 */

export type ClaudeResidentHostDriverOptions = {
  host: ClaudeResidentHostPort;
  /** Background-work completion, forwarded to the per-run driver this one composes. */
  notifyBackgroundWork: (event: ClaudeBackgroundWorkEvent) => void;
  /**
   * Background work reported by a turn the process opened by itself.
   *
   * A separate verb from `notifyBackgroundWork` because the two carry different
   * facts, not because they are different notifications: the per-run report has
   * no trigger to give (its turn arrived as a request, so there is nothing to
   * reconcile) and this one always does. Both reach the same notification in
   * production; a host that composes this driver names where each goes.
   */
  notifyUnattendedWork: (event: ClaudeUnattendedWorkEvent) => void;
  /** Called once per completed round, mirroring the runtime's own stop notification. */
  notifyRunStopped: (event: ClaudeResidentRunStoppedEvent) => void;
  /** Process seam; defaults to the real SDK with the pid capture installed. */
  createProcess?: ClaudeResidentProcessFactory;
  /**
   * How many browsers are connected right now; defaults to none.
   *
   * Taken as a port rather than imported because the connection registry lives in
   * the websocket module, which imports this one, so an edge from here would
   * close a cycle — the gap the file header states and the structural reading in
   * `claude-resident-unattended-turn.test.ts` holds this file to (zero imports of
   * `modules/websocket`). The composition root, the one place both modules are in
   * scope, installs it over the registry's own set.
   *
   * The default is `() => 0` — nobody — because that is the answer that refuses:
   * a host that cannot reach the registry must not conclude that a person is
   * watching. It is also why the other half of the same test has to stand on its
   * own; see {@link ClaudeResidentHostDriver.isUnattended}.
   */
  connectedClientCount?: () => number;
  /**
   * Delivers one permission notification to the session's user.
   *
   * The same delivery the per-run path uses (`notifyUserIfEnabled`, through the
   * notifications barrel), taken as a seam because a resident host's notification
   * has no connection to be addressed through: the event is the notification
   * layer's own record and the user is the one the last round carried. A
   * criterion substitutes its own to read *that* a notification was made, which
   * is otherwise only observable as a channel side effect.
   */
  notifyUser?: (delivery: { userId: string | number | null; event: AnyRecord }) => void;
  /**
   * The instant a held-work reason is dated from, defaults to the wall clock.
   *
   * The only thing this driver puts a *date* on is a cron's `expiresAt` (the
   * CLI names no instant; see {@link CRON_MAX_AGE_MS}), and that date decides
   * when the manager stops deferring the idle close. Taking it as an option is
   * what lets a criterion reach the seven-day expiry without waiting it out —
   * and it is injected alongside the manager's own `now` so both layers read one
   * clock rather than two.
   */
  now?: () => number;
  /**
   * How long an interrupt request waits for the CLI's own `RESULT` before the
   * host records `interrupt-no-result`; defaults to
   * {@link CLAUDE_RESIDENT_INTERRUPT_RESULT_TIMEOUT_MS}.
   *
   * A seam for the same reason the other waits here are: a criterion has to
   * reach the deadline without spending five seconds of wall clock on it, and
   * the reading it takes is the anomaly line rather than the wait.
   */
  interruptResultTimeoutMs?: number;
  /**
   * Which arm of §10.1 this host runs; defaults to
   * {@link CLAUDE_RESIDENT_RECONCILE_MODE} (`log`, the shipped one).
   *
   * A seam rather than a module-level switch because the two arms have to be
   * comparable inside one run: the criterion drives the same injected divergence
   * through a `log` host and an `enforce` host and reads that the first changed
   * nothing and the second closed the run.
   */
  reconcileMode?: ClaudeResidentReconcileMode;
  /**
   * How long the ledger may stand still before a registry run reads as phantom;
   * defaults to {@link CLAUDE_RESIDENT_QUIESCE_MS}.
   *
   * A seam for the reason every wait here is one: a criterion has to reach `T_q`
   * without spending ten seconds of wall clock on it, and what it reads across
   * the deadline is the anomaly line rather than the wait.
   */
  quiesceMs?: number;
  /**
   * How often this driver's own per-host reconcile beat runs; defaults to
   * {@link CLAUDE_RESIDENT_RECONCILE_BEAT_MS} (5 s).
   *
   * A seam for the same reason the other waits here are: a criterion has to
   * watch several beats inside a test budget, and what it reads across them is
   * the `[reconcile]` line or the close rather than the wait.
   *
   * `0` (or any non-positive value) arms no beat, which is the disabled arm a
   * criterion uses as the false form for "the beat exists". Production never
   * passes it — a host that cannot beat is exactly the defect this option's
   * default closes.
   */
  reconcileBeatMs?: number;
  /**
   * The run registry, as read and acted on; see
   * {@link ClaudeResidentRunRegistryPort}.
   *
   * Defaults to {@link NO_RESIDENT_RUN_REGISTRY} — "nothing is running" — which
   * is the answer that refuses to act, for the same reason
   * `connectedClientCount`'s default refuses to conclude somebody is watching.
   */
  runRegistry?: ClaudeResidentRunRegistryPort;
  /**
   * Where §10.2's `[ledger]` / `[turn]` lines go; defaults to nothing.
   *
   * A SINK, not `console.log`, because these lines are per-turn traffic: a host
   * that printed them itself would put a line on stdout for every delivery
   * state, in every resident session, forever. The reconcile lines keep their
   * own stdout channel (§10.2 is the operator's reading of an anomaly, and the
   * existing AC-380 criterion reads them there) — this sink is an *additional*
   * channel for them, which is how a criterion observes all three line families
   * without capturing the global console.
   */
  logSink?: (line: string) => void;
  /**
   * The user-level settings file the Remote Control gate reads, when it is not
   * the one the process will run under.
   *
   * Defaults to `<CLAUDE_CONFIG_DIR>/settings.json` resolved *at launch time*,
   * which is the only file whose answer decides what the child is launched with
   * — so production never sets this. It is a seam for the same reason the
   * filesystem is normally reached through one: a criterion has to be able to
   * drive the gate against a temp directory, and to express the mutant where the
   * gate reads something other than the settings the process runs under (see the
   * Remote Control section above).
   */
  userSettingsPath?: string;
  /**
   * The reading registry this driver dispatches through.
   *
   * Defaults to {@link createDefaultClaudeResidentOutcomeRegistry} — the shipped
   * handlers beside this file, which is the production set. It is a seam because
   * the criterion has to register a probe handler from its own file and observe
   * the driver call it (handler source path ≠ this file), and because replacing
   * the registry must not require touching the driver.
   *
   * Optional, like every other seam here: a caller that does not name one gets
   * the shipped registry, so existing constructor call sites are unchanged.
   */
  outcomes?: ClaudeResidentOutcomeRegistry;
  /**
   * The lifecycle-outcome registry this driver dispatches through.
   *
   * The second extension point: run/turn endings, the reconcile reaction,
   * held-work reconciliation, the `[ledger]` writers and the title mirror are
   * handlers beside this file (see
   * {@link createDefaultClaudeResidentLifecycleOutcomeRegistry}), and this
   * option is how a criterion registers a probe from its own path and observes
   * the driver dispatch to it. Optional, like every other seam: omitting it
   * gives the shipped registry, so existing constructor call sites are
   * unchanged.
   */
  lifecycleOutcomes?: ClaudeResidentLifecycleOutcomeRegistry;
};

/**
 * The SDK entry point one resident launch goes through.
 *
 * `query` is a module-level function — the per-run driver's `ClaudeHostQueryFactory`
 * states the same problem for the same reason — so there is no seam to stub and
 * no module-mocking precedent in this repository. A caller that wants to *read*
 * the options a launch is built with hands in its own, and that is the only way
 * the reading can come from the production path rather than from a second copy
 * of it: the option bag is built by {@link buildResidentSdkOptions}, handed
 * straight to this, and the default is the SDK.
 */
export type ClaudeResidentQueryFactory = (input: {
  prompt: AsyncIterable<AnyRecord>;
  options: AnyRecord;
}) => ClaudeResidentQuery;
