import { sessionBindingService, sessionProfileBindingDb, sessionsDb } from '@/modules/database/index.js';
import {
  type AgyRowContext,
  normalizeAgyTranscriptRow,
} from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import {
  type AgyTranscriptRead,
  readAgySessionTranscript,
  readAgyTranscriptPrefixSource,
} from '@/modules/providers/list/agy/sessions/agy-transcript-reader.js';
import {
  isAgyTranscriptRow,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/agy-transcript-format.js';
import {
  agyEditForkService,
  type AgyEditForkService,
} from '@/modules/providers/list/agy/host/agy-edit-fork.service.js';
import type { IProviderSessions } from '@/shared/interfaces.js';
import { prepareTranscriptMessages } from '@/shared/message-unification.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  NormalizedMessage,
  ProviderTranscriptMessage,
  TurnInterruptedReading,
} from '@/shared/types.js';
import { AppError, readObjectRecord, sliceTailPage } from '@/shared/utils.js';

/** The provider id shape a persisted agy prompt row carries. */
const AGY_USER_ANCHOR = /^agy-user-(\d+)$/;
/** The provider fork point shape `session/fork` consumes. */
const AGY_PROVIDER_STEP = /^step-(\d+)$/;

/** Reads the step index out of `agy-user-<n>`. */
function anchorStepIndex(anchorId: string): number | null {
  const match = AGY_USER_ANCHOR.exec(anchorId.trim());
  if (!match) {
    return null;
  }
  const step = Number(match[1]);
  return Number.isSafeInteger(step) && step >= 0 ? step : null;
}

/** Injected collaborators; production uses the process-wide edit-fork service. */
export type AgySessionsProviderDeps = {
  editFork?: AgyEditForkService;
};

/**
 * agy's history reader: the `IProviderSessions` surface over the transcript row
 * vocabulary in `agy-transcript-reader.ts`.
 *
 * This file owns the provider surface — paging, tool-result attachment, and the
 * single-row `normalizeMessage` the driver calls — while how a step becomes
 * rows lives next door. The two paths therefore share one implementation
 * instead of two copies that have to be kept in step by hand.
 */
export class AgySessionsProvider implements IProviderSessions {
  /** agy's history reader parses the session row's `transcript_full.jsonl`. */
  readonly transcriptFileBacked = true;

  /** The short-lived `session/fork` behind a mid-conversation edit. */
  private readonly editFork: AgyEditForkService;

  constructor(deps: AgySessionsProviderDeps = {}) {
    this.editFork = deps.editFork ?? agyEditForkService;
  }

  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const row = readObjectRecord(rawMessage);
    if (!row || !isAgyTranscriptRow(row)) {
      return [];
    }

    return normalizeAgyTranscriptRow(row, {
      sessionId,
      stepIndex: typeof row.step_index === 'number' ? row.step_index : 0,
      timestamp: readAgyRowTimestamp(row) ?? new Date().toISOString(),
    });
  }

  readTranscriptMessage(row: unknown): ProviderTranscriptMessage | null {
    return readAgyTranscriptMessage(row);
  }

  /**
   * Resolves an agy prompt row to the fork point that replaces it.
   *
   * Every typed prompt is addressable: its row id is `agy-user-<stepIndex>` and
   * survives a reload, which is exactly what an edit anchor needs. Replacing
   * the n-th prompt (n > 1) means branching the conversation at the PREVIOUS
   * turn's user step (`step-<prevStep>`): agy's `session/fork` is a
   * turn-boundary branch that keeps the whole turn containing the fork point,
   * so cutting at the previous user step keeps turns 1..n-1 and drops turn n and
   * everything after it (measured 1.5.30, `docs/proposals/agy-provider-integration.md`
   * §10.2/§10.3).
   *
   * The FIRST prompt has nothing to keep, so it answers `resumeThroughId:null`
   * and takes the detach/`session/new` path (forking at `step-0` would keep turn
   * 1, not empty the conversation — §10.4).
   *
   * VERSION GATE. A non-first anchor is only answerable when the installed build
   * advertises `sessionCapabilities.fork`. When it does not, the facet answers
   * the whole request `null`, which the gateway reports as
   * `EDIT_NOT_SUPPORTED` rather than starting a run it cannot complete (§10.7).
   *
   * A session that was already forked has a ONE-LEVEL projection: its prefix
   * lives in the parent transcript, and a second fork would have to compose two
   * parents to render. This build answers such a prompt `null` (unsupported)
   * instead of writing a projection that would silently lose the older prefix.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null> {
    const session = sessionsDb.getSessionById(sessionId);
    const jsonlPath = session?.jsonl_path;
    if (!jsonlPath || !session?.provider_session_id) {
      return { found: false, resumeThroughId: null };
    }

    const { messages } = await readAgySessionTranscript(sessionId, jsonlPath, {
      prefixSource: readAgyTranscriptPrefixSource(sessionId),
    });
    // The anchor `fetchHistory` stamps names a typed prompt. An inbound
    // SYSTEM_MESSAGE draws a user row too, so `origin` is what separates a
    // prompt this session's person typed from a message delivered into it.
    const prompts = messages.filter(
      (message) =>
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined,
    );
    const anchorIndex = prompts.findIndex((message) => message.id === anchorId);
    if (anchorIndex < 0) {
      return { found: false, resumeThroughId: null };
    }

    if (anchorIndex === 0) {
      // Nothing is kept: the replacement starts the conversation over.
      return { found: true, resumeThroughId: null };
    }

    // One-level projection: a second fork needs a composition this build does
    // not claim, and writing one row would drop the prefix it inherits.
    if (readAgyTranscriptPrefixSource(sessionId)) {
      return null;
    }

    let advertised = false;
    try {
      advertised = await this.editFork.advertisesFork();
    } catch {
      // A build we cannot even probe cannot be trusted to fork; fail closed as
      // "unsupported" rather than starting a run that will fail after truncation.
      advertised = false;
    }
    if (!advertised) {
      return null;
    }

    const previousStep = anchorStepIndex(prompts[anchorIndex - 1].id);
    if (previousStep === null) {
      return { found: false, resumeThroughId: null };
    }
    return { found: true, resumeThroughId: `step-${previousStep}` };
  }

  /**
   * Moves the session onto the branch the edit forks at.
   *
   * `keepThroughId === null` is the first-prompt path: nothing survives, so the
   * old conversation is retired and the binding cleared in one transaction and
   * the next run opens `session/new` (Phase 1).
   *
   * Otherwise `keepThroughId` is a provider step id (`step-N`, the previous
   * turn's user step). A short-lived ACP process forks the conversation there;
   * ONLY after the fork returns a new provider session id does this method call
   * `replaceBinding`, which retires the old id and writes the fork source in one
   * transaction. A fork failure (`-32602`, unknown step, profile/auth failure,
   * timeout) therefore throws before anything is written, and the old binding
   * stays exactly as it was.
   */
  async rewindSession(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session?.provider_session_id) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    if (keepThroughId === null) {
      sessionBindingService.detachForEdit(sessionId);
      return;
    }

    if (!AGY_PROVIDER_STEP.test(keepThroughId)) {
      throw new AppError(
        `agy can only fork at a provider step id (step-<n>); "${keepThroughId}" is not one.`,
        { code: 'EDIT_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    if (readAgyTranscriptPrefixSource(sessionId)) {
      throw new AppError(
        'This conversation was already forked once; a second fork would need a multi-level transcript projection this build does not implement.',
        { code: 'EDIT_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    const parentJsonlPath = session.jsonl_path;
    if (!parentJsonlPath) {
      throw new AppError('This session has no transcript to fork.', {
        code: 'EDIT_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    const oldProviderSessionId = session.provider_session_id;
    const profile = sessionProfileBindingDb.read(sessionId);
    const fork = await this.editFork.fork({
      providerSessionId: oldProviderSessionId,
      projectPath: session.project_path ?? '',
      forkMessageId: keepThroughId,
      model: session.model,
      effort: session.effort,
      serviceProfileId: profile?.service_profile_id ?? null,
    });

    // Explicit replacement, not a run observation: retire the pre-edit
    // conversation, move the id and path, and record the projection source in
    // one commit.
    sessionBindingService.replaceBinding({
      sessionId,
      providerSessionId: fork.providerSessionId,
      jsonlPath: fork.transcriptPath,
      forkSource: {
        sessionId,
        parentProviderSessionId: oldProviderSessionId,
        parentJsonlPath,
        forkMessageId: keepThroughId,
      },
    });
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;
    // A live turn has the same on-disk tail as an interrupted one — a call with
    // no output yet — so the marker is withheld while the session is running.
    const running = options.running === true;

    let result: AgyTranscriptRead;
    try {
      result = await readAgySessionTranscript(sessionId, undefined, {
        prefixSource: readAgyTranscriptPrefixSource(sessionId),
      });
    } catch (error) {
      // A broken fork projection (missing parent transcript, non-monotonic
      // steps) is a READABLE failure: showing only the child suffix would
      // present a half history as the whole conversation. Ordinary parse/watcher
      // races keep the old empty-page degradation.
      if (error instanceof AppError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[AgyProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }

    // Address every typed prompt for edit-and-resend. The row id is stable
    // across reads (`agy-user-<step>`), which is exactly what an edit anchor
    // needs to survive a reload; a synthesized id would move on every read. An
    // inbound SYSTEM_MESSAGE draws a user row too, so `origin` is what
    // distinguishes a typed prompt from a delivered message.
    for (const message of result.messages) {
      if (
        message.kind === 'text'
        && message.role === 'user'
        && message.origin === undefined
      ) {
        message.transcriptAnchorId = message.id;
      }
    }

    // Attach each result to the call it belongs to; the shared transcript pass
    // renders a result through its call and drops the standalone row, so an
    // unattached result would disappear from the transcript.
    const toolResultMap = new Map<string, NormalizedMessage>();
    for (const message of result.messages) {
      if (message.kind === 'tool_result' && message.toolId) {
        toolResultMap.set(message.toolId, message);
      }
    }
    for (const message of result.messages) {
      if (message.kind !== 'tool_use' || !message.toolId) {
        continue;
      }
      const toolResult = toolResultMap.get(message.toolId);
      if (toolResult) {
        message.toolResult = { content: toolResult.content, isError: toolResult.isError };
      }
    }

    // The turn's durable tail: calls the transcript ends on with no output
    // row. While the session is idle that is the trace of a turn that stopped
    // mid-call, so each such row is settled as an error result — the same shape
    // the live driver writes for an abort — and the page names the last one as
    // the interrupted turn. A running session keeps the rows open: its tool is
    // still working, and reporting it as interrupted would replace one wrong
    // spinner with another.
    const openToolCalls = result.openToolCalls;
    const turnInterrupted: TurnInterruptedReading | null = !running && openToolCalls.length > 0
      ? {
          toolUseId: openToolCalls[openToolCalls.length - 1].toolId,
          reason: 'transcript-ended-mid-tool-call',
        }
      : null;
    if (!running && openToolCalls.length > 0) {
      const openIds = new Set(openToolCalls.map((tool) => tool.toolId));
      for (const message of result.messages) {
        if (message.kind === 'tool_use' && message.toolId && openIds.has(message.toolId)) {
          message.toolResult = { content: 'No result recorded', isError: true };
        }
      }
    }

    const transcript = prepareTranscriptMessages(result.messages);
    const total = transcript.length;
    const normalizedOffset = Math.max(0, offset);
    const normalizedLimit = limit === null ? null : Math.max(0, limit);
    const { page, hasMore } = sliceTailPage(transcript, normalizedLimit, normalizedOffset);

    return {
      messages: page,
      total,
      hasMore,
      offset: normalizedOffset,
      limit: normalizedLimit,
      tokenUsage: result.tokenUsage,
      turnInterrupted,
    };
  }
}
