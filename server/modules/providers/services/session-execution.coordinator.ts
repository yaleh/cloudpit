/**
 * The one session-level execution policy.
 *
 * Architecture doc 07 (invariant 3) asks for a single session-level policy over
 * the four transitions a conversation can undergo: start, mode change,
 * interruption and disposal. Only disposal had that owner — both archive/delete
 * entry points already called `session-disposal.coordinator.ts`. Start, mode
 * change and interruption each re-implemented ordering, capability resolution
 * and failure semantics in their own caller, so the same question ("may this
 * provider do this?") was answered three different ways.
 *
 * This coordinator is that policy. It owns ORDER, CAPABILITY RESOLUTION and
 * FAILURE SEMANTICS only:
 *
 *   - `start` validates the requested mode against the provider's declaration
 *     before dispatching, and never invents a third path.
 *   - `switchMode` reads the row, refuses an undeclared mode or a busy host,
 *     closes the old host, and only then writes the preference. A refusal
 *     therefore leaves the row untouched.
 *   - `interrupt` checks the provider's runtime capability before reaching the
 *     driver, then publishes the run's terminal frame after the driver answers.
 *   - `dispose` delegates to the existing archive/delete decision table; it does
 *     not restate that table.
 *
 * It owns no state. The durable Session row, the Run registry and the process
 * host manager stay their own owners: every effect is a command supplied by the
 * caller, and no run or host record is copied here.
 *
 * WHY THIS FILE SITS AT `services/`, NOT `services/sessions/`: the start
 * transition is reached from `provider-runtime.service.ts`, and that directory
 * must not import `services/sessions/` back (the sessions subpackage already
 * imports this directory's capability service). Importing the coordinator from
 * a sibling keeps the directory graph acyclic (AC-394).
 */
import type { HostCloseReason, HostMode, LLMProvider } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * A provider's declared capabilities, as every transition asks for them.
 *
 * Injected rather than imported so this policy works for the union matrix and
 * for a runtime-registered provider (the debug agent) alike, and so a criterion
 * can drive the declaration without a real provider registry.
 */
export type SessionExecutionCapabilities = {
  /** The lifecycle modes the provider's own declaration lists. */
  resolveLifecycleModes(provider: string): readonly HostMode[];
  /** Whether the provider mounts a runtime a start or an interrupt can reach. */
  hasRuntime(provider: string): boolean;
};

/** One start: the mode the caller resolved, and the two dispatch commands. */
export type SessionStartCommand<R> = {
  provider: LLMProvider;
  /**
   * The mode `providerRuntimeService` resolved for this turn. The service keeps
   * the resident/per-run choice (it resolves which entry the provider mounts);
   * this policy validates the declaration and dispatches.
   */
  mode: HostMode;
  /** The provider's own resident dispatch, absent when it mounts no driver. */
  startResident?: () => Promise<R>;
  /** The per-run wrapper every other turn goes through. */
  trackPerRun: () => Promise<R>;
};

/** The row facts a mode change needs, read by the caller's own store. */
export type SessionModeChangeSubject = {
  /** The session's own provider (not the label the route carried). */
  provider: string;
  /** The stored preference now. */
  currentMode: HostMode;
  /** The live host serving the session, if any. */
  host: { hostId: string; state: string } | null;
};

/** One mode change: the row reads and the ordered writes. */
export type SessionModeChangeCommand = {
  /** The provider label the request carried; echoed on the result. */
  provider: LLMProvider;
  sessionId: string;
  mode: HostMode;
  /** Read the row facts; null when the id is unknown. */
  readSubject(): SessionModeChangeSubject | null;
  /** Close the host before the row moves; the reason records why. */
  closeHost(hostId: string, reason: HostCloseReason): void;
  /** Write the durable preference; false when the row vanished. */
  writeMode(): boolean;
  /** Announce the change to host-listing readers. */
  notifyChanged(): void;
};

/** What one mode change did — the stored mode plus the old host's end. */
export type SessionModeChangeResult = {
  provider: LLMProvider;
  sessionId: string;
  mode: HostMode;
  /** Whether the stored preference moved; false when it already read `mode`. */
  changed: boolean;
  /** The reason the previous host was closed with, or null when none was serving. */
  closedHostReason: HostCloseReason | null;
};

/** One interruption: the provider's stop command and the terminal frame. */
export type SessionInterruptCommand = {
  provider: LLMProvider;
  sessionId: string;
  /** The provider's own stop command; its answer is the verdict. */
  abort(): Promise<boolean>;
  /** State the aborted run's terminal `complete`, after the driver answers. */
  complete(aborted: boolean): void;
};

/**
 * What one interruption did. `unsupported-provider` is a capability refusal:
 * the driver was never reached and no terminal frame was written.
 */
export type SessionInterruptResult =
  | { interrupted: true; aborted: boolean }
  | { interrupted: false; reason: 'unsupported-provider' };

/**
 * The collaborators the factory is constructed with.
 *
 * `dispose` is optional because only the sessions facade owns the archive/delete
 * decision table; the WebSocket interrupt path and the runtime dispatch path
 * never dispose and must not import it.
 */
export type SessionExecutionOptions<DisposeCommand, DisposeOutcome> = SessionExecutionCapabilities & {
  /** The existing archive/delete decision table this policy delegates to. */
  dispose?(command: DisposeCommand): Promise<DisposeOutcome>;
};

export function createSessionExecutionCoordinator<DisposeCommand = never, DisposeOutcome = never>(
  options: SessionExecutionOptions<DisposeCommand, DisposeOutcome>,
) {
  /**
   * Starts one turn in the mode the caller resolved.
   *
   * The declaration is re-read here even though the dispatch layer resolved it:
   * a resident command for a provider that does not declare `resident` (or that
   * mounts no driver) falls back to the per-run path rather than opening a
   * process the provider promised nothing about. A dispatch failure is NOT
   * retried through the other path — that would run the turn twice.
   */
  async function start<R>(command: SessionStartCommand<R>): Promise<R> {
    const declared = options.resolveLifecycleModes(command.provider);
    const startResident = command.startResident;
    if (command.mode === 'resident' && declared.includes('resident') && startResident) {
      return startResident();
    }
    return command.trackPerRun();
  }

  /**
   * Records a new lifecycle-mode preference and moves the old host out of the
   * way, in one fixed order:
   *
   *   1. the row exists (no preference without a subject);
   *   2. the session's OWN provider declares the mode;
   *   3. a no-op write ends here, without closing a host for nothing;
   *   4. a busy host refuses — closing it would kill a turn mid-flight;
   *   5. the old host closes (each target mode names its own close reason);
   *   6. the preference is written;
   *   7. the listing change is announced.
   *
   * Steps 1–4 are refusals: none of them writes the row or closes the host. Step
   * 6 is reached only after step 5 answered, so a failed transition cannot leave
   * a stored mode describing a session the old process is still serving.
   */
  function switchMode(command: SessionModeChangeCommand): SessionModeChangeResult {
    const subject = command.readSubject();
    if (!subject) {
      throw new AppError(`Session "${command.sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // The session's own provider decides, not the label in the path: a mode is
    // a promise about how a turn runs, and only the provider that will serve it
    // can make that promise.
    if (!options.resolveLifecycleModes(subject.provider).includes(command.mode)) {
      throw new AppError(
        `Provider "${subject.provider}" does not implement "${command.mode}" lifecycle mode.`,
        { code: 'LIFECYCLE_MODE_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    const base = { provider: command.provider, sessionId: command.sessionId, mode: command.mode };
    if (subject.currentMode === command.mode) {
      return { ...base, changed: false, closedHostReason: null };
    }
    if (subject.host?.state === 'busy') {
      throw new AppError(
        `Session "${command.sessionId}" is mid-turn; its lifecycle mode cannot change under it.`,
        { code: 'LIFECYCLE_MODE_HOST_BUSY', statusCode: 409 },
      );
    }

    let closedHostReason: HostCloseReason | null = null;
    if (subject.host) {
      closedHostReason = command.mode === 'per-run' ? 'mode-change' : 'superseded';
      command.closeHost(subject.host.hostId, closedHostReason);
    }

    if (!command.writeMode()) {
      // Unreachable while step 1 found the row — the write is addressed by the
      // same id — but a failed write must not be reported as a success.
      throw new AppError(`Session "${command.sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }
    command.notifyChanged();

    return { ...base, changed: true, closedHostReason };
  }

  /**
   * Stops the run a session currently owes.
   *
   * Order, and why: the provider's runtime capability is checked first (a
   * provider without a runtime is refused before its driver is touched), the
   * driver answers second, and the terminal `complete` is stated last — only
   * after the driver confirmed the stop. A driver that throws leaves the run's
   * terminal frame to the run's own dispatch, which is where an unconfirmed stop
   * belongs. `aborted: false` is a real answer (nothing was in flight) and still
   * ends the run's frame with the aborted shape.
   */
  async function interrupt(command: SessionInterruptCommand): Promise<SessionInterruptResult> {
    if (!options.hasRuntime(command.provider)) {
      return { interrupted: false, reason: 'unsupported-provider' };
    }
    const aborted = await command.abort();
    command.complete(aborted);
    return { interrupted: true, aborted };
  }

  /**
   * Delegates one archive/delete to the decision table that already owns it.
   *
   * The disposal arms (owed run, host release, close failure, ordering) stay in
   * `session-disposal.coordinator.ts`; this policy is the single front door, not
   * a second copy of its rules.
   */
  async function dispose(command: DisposeCommand): Promise<DisposeOutcome> {
    if (!options.dispose) {
      throw new Error('session execution coordinator: no disposal decision table is wired');
    }
    return options.dispose(command);
  }

  return { start, switchMode, interrupt, dispose };
}

export type SessionExecutionCoordinator<
  DisposeCommand = never,
  DisposeOutcome = never,
> = ReturnType<typeof createSessionExecutionCoordinator<DisposeCommand, DisposeOutcome>>;
