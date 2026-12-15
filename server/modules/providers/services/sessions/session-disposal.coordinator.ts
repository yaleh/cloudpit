/**
 * The one session-level disposal policy.
 *
 * Archive and delete used to be two implementations: the single-session path
 * moved persisted state and published `session.closed` without asking whether a
 * run or a process host was still serving the conversation, while the bulk path
 * refused both. That let one entry point strand a live host behind a deleted
 * row. This coordinator is the single decision table both entry points call;
 * they differ only in how they select sessions and report the outcome.
 *
 * It owns no state. The durable Session row, the Run registry and the process
 * host manager stay their own owners: the collaborators below are the reads and
 * writes those owners already expose, injected at the composition boundary so a
 * criterion can drive the policy without a real CLI.
 *
 * ORDERING. The steps run in a fixed order, and the order is the contract:
 *
 *   1. interruption — a run still owed refuses disposal; it is never killed
 *      from underneath by an archive or a bulk action.
 *   2. host unbind/close — release whatever process serves the session before
 *      any persisted state moves. A close that rejects leaves the session row
 *      and its identity in place so the failure can be reported or recovered.
 *   3. transcripts — a hard delete removes every file the conversation lived
 *      in (current plus superseded); archive retains them.
 *   4. database mutation — archive the row, or clear superseded mappings and
 *      delete it.
 *   5. closed event — published last, after the mutation it reports.
 */

/** The two disposal verbs the durable session exposes. */
export type SessionDisposalAction = 'archive' | 'delete';

/** The durable row facts a disposal needs; the caller resolves the row. */
export type SessionDisposalSubject = {
  sessionId: string;
  /** The transcript the row points at now, or null when it has none. */
  jsonlPath: string | null;
};

/** What releasing a live host answered. */
export type SessionHostRelease = {
  /** A live binding was found and released. */
  found: boolean;
  /** The process close (or the driver's detach) rejected; null when it settled. */
  closeError: unknown | null;
};

/**
 * The owners' reads and writes, injected rather than imported.
 *
 * `releaseHost` is the host manager's own release command: a host that serves
 * several sessions is unbound from this one, not closed out from under the
 * others. `publishClosed` is the fleet event writer; the caller resolves the
 * process's installed adapter per call.
 */
export type SessionDisposalCollaborators = {
  /** Whether a run is still owed for this session (the chat-run registry read). */
  isProcessing(sessionId: string): boolean;
  /** Release the live host serving the session, if any. */
  releaseHost(sessionId: string): Promise<SessionHostRelease>;
  /** Delete one transcript file; resolves whether a file was removed. */
  removeTranscript(filePath: string): Promise<boolean>;
  /** Every replaced transcript the row no longer points at. */
  supersededTranscripts(sessionId: string): readonly string[];
  /** Toggle the durable row's archived flag. */
  setArchived(sessionId: string, archived: boolean): void;
  /** Drop the provider-session mappings that pointed at replaced transcripts. */
  clearSuperseded(sessionId: string): void;
  /** Delete the durable row; false when it was already gone. */
  deleteRow(sessionId: string): boolean;
  /** State the fleet's `session.closed` fact. */
  publishClosed(sessionId: string, reason: 'archived' | 'deleted'): void;
};

/** One disposal command: the row facts, the verb, and whether disk is touched. */
export type SessionDisposalCommand = {
  subject: SessionDisposalSubject;
  action: SessionDisposalAction;
  /** For delete only: default true. Archive always retains transcripts. */
  deletedFromDisk?: boolean;
};

/**
 * The coordinator's answer, richer than either entry point's public result.
 *
 * `row-vanished` is the concurrent-delete race the single path already reported
 * as 404; the bulk path reports it as `session-not-found`.
 */
export type SessionDisposalOutcome =
  | { disposed: true; action: 'archived' | 'deleted'; deletedFromDisk: boolean }
  | { disposed: false; reason: 'running' | 'host-close-failed' | 'row-vanished' };

export function createSessionDisposalCoordinator(collaborators: SessionDisposalCollaborators) {
  async function dispose(command: SessionDisposalCommand): Promise<SessionDisposalOutcome> {
    const { subject, action } = command;
    const { sessionId } = subject;

    // 1. An active per-run execution owns the turn. Refusing is the only
    //    honest answer: deleting around it would strand the run.
    if (collaborators.isProcessing(sessionId)) {
      return { disposed: false, reason: 'running' };
    }

    // 2. Release the host before persisted state moves. A resident (or
    //    lingering per-run) process has no turn in flight here, so it is safe
    //    to close; a failed close is a still-live execution, and the durable
    //    row stays so that execution can be reported or recovered.
    const release = await collaborators.releaseHost(sessionId);
    if (release.closeError !== null && release.closeError !== undefined) {
      return { disposed: false, reason: 'host-close-failed' };
    }

    // 3. Transcripts: a hard delete removes every file the conversation lived
    //    in; archive always retains them.
    let deletedFromDisk = false;
    if (action === 'delete' && command.deletedFromDisk !== false) {
      const transcripts = [
        ...(subject.jsonlPath ? [subject.jsonlPath] : []),
        ...collaborators.supersededTranscripts(sessionId),
      ];
      for (const transcript of transcripts) {
        deletedFromDisk = (await collaborators.removeTranscript(transcript)) || deletedFromDisk;
      }
    }

    // 4. The durable row moves last, after the files it pointed at.
    if (action === 'archive') {
      collaborators.setArchived(sessionId, true);
    } else {
      collaborators.clearSuperseded(sessionId);
      if (!collaborators.deleteRow(sessionId)) {
        return { disposed: false, reason: 'row-vanished' };
      }
    }

    // 5. One closed event, after the mutation it reports.
    const closedReason = action === 'archive' ? 'archived' : 'deleted';
    collaborators.publishClosed(sessionId, closedReason);
    return { disposed: true, action: closedReason, deletedFromDisk };
  }

  return { dispose };
}

export type SessionDisposalCoordinator = ReturnType<typeof createSessionDisposalCoordinator>;
