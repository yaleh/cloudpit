import fsSync from 'node:fs';
import readline from 'node:readline';

import { sessionEditForkSourcesDb, sessionsDb } from '@/modules/database/index.js';
import {
  isAgyTranscriptRow,
  readAgyInboundMessage,
  readAgyRowTimestamp,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import {
  type AgyRowContext,
  normalizeAgyTranscriptRow,
} from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import { resolveContextWindow } from '@/modules/providers/services/runtime/launch-spec.service.js';
import type { ProviderTokenUsageReading } from '@/shared/interfaces.js';
import type { AnyRecord, NormalizedMessage } from '@/shared/types.js';
import { AppError, createNormalizedMessage } from '@/shared/utils.js';

/**
 * Walks agy's `transcript_full.jsonl` and returns the compact normalized
 * transcript the shared history layer paginates.
 *
 * The row vocabulary lives in `agy-transcript-normalize.ts`. This file adds the
 * two things a whole-file read can know and a single row cannot: the pairing
 * between a `PLANNER_RESPONSE` that acted and the `GENERIC` row holding its
 * output, and the turn each step belongs to. Pairing by the
 * immediately-preceding call is the measured cadence
 * (`docs/proposals/agy-provider-integration.md` §4) — output is written as its
 * own step right after the call that produced it. The turn is what lets a
 * history-only page carry block identities of its own, instead of waiting for a
 * live copy to name its turns.
 */

const PROVIDER = 'agy';

/**
 * The usage one `PLANNER_RESPONSE` step reported, with the model and instant
 * that decide the window and the reading's freshness.
 *
 * The three counts stay RAW: agy reports cache reads separately from the
 * uncached remainder of the prompt, so folding them into `inputTokens` is the
 * summarizer's job, not the row reader's.
 */
export type AgyStepUsage = {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  model: string | null;
  timestamp: string | null;
};

/**
 * The whole transcript's usage as one forward pass accumulates it.
 *
 * `last` is the newest step that actually reported a non-zero quantity: a
 * cancelled/error step writes an all-zero usage block, and letting it win the
 * newest-request read is what zeroes a counter a previous step had set.
 */
export type AgyUsageAggregate = {
  sessionInputTokens: number;
  sessionCacheReadTokens: number;
  sessionOutputTokens: number;
  last: AgyStepUsage | null;
};

/**
 * The context windows the agy models report, measured on agy 1.5.28
 * (`docs/proposals/agy-token-usage-surface-2026-12.md` §8.3).
 *
 * The window is a property of the model, not a constant: `v4.1flash`,
 * `v4.1flash-tc`, `v4pro` and `gpt-6-sol` answer 200,000, while the
 * `gemini-4-*` family answers 1,048,576. Writing either value as a global
 * window under-reports the other family by 5.24x.
 */
const AGY_MODEL_CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  'v4.1flash': 200_000,
  'v4.1flash-tc': 200_000,
  'v4pro': 200_000,
  'gpt-6-sol': 200_000,
  'gemini-4-hydrogen': 1_048_576,
  'gemini-4-neon': 1_048_576,
};

/**
 * The window a model id declares, or the shared fallback when this build has
 * no measured reading for it.
 *
 * The official OAuth route advertises tier-suffixed variants of the same
 * Gemini models (`gemini-4-hydrogen-high`, …); the window is a family
 * property, so a suffix does not change it. An id outside the measured table
 * falls back to `resolveContextWindow()`'s declared default (160,000) — a
 * declared default, never a claim that this model was measured.
 */
export function resolveAgyModelContextWindow(modelId: string | null | undefined): number {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  const exact = AGY_MODEL_CONTEXT_WINDOWS[id];
  if (exact !== undefined) {
    return exact;
  }
  if (id.startsWith('gemini-4-hydrogen') || id.startsWith('gemini-4-neon')) {
    return 1_048_576;
  }
  return resolveContextWindow();
}

/**
 * Reads one planner step's usage, or `null` when the row reported none.
 *
 * An all-zero usage block is the interrupted/errored shape agy writes; it is
 * dropped here so it can neither contribute to the session sum nor win the
 * newest-request slot. "Reported nothing" and "reported zero" are both
 * answered `null`: neither is a measurement of spend.
 */
export function readAgyStepUsage(row: AnyRecord, timestamp: string | null): AgyStepUsage | null {
  const sawInput = typeof row.input_tokens === 'number';
  const sawCacheRead = typeof row.cache_read_tokens === 'number';
  const sawOutput = typeof row.output_tokens === 'number';
  if (!sawInput && !sawCacheRead && !sawOutput) {
    return null;
  }

  const inputTokens = sawInput ? (row.input_tokens as number) : 0;
  const cacheReadTokens = sawCacheRead ? (row.cache_read_tokens as number) : 0;
  const outputTokens = sawOutput ? (row.output_tokens as number) : 0;
  if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) {
    return null;
  }

  return {
    inputTokens,
    cacheReadTokens,
    outputTokens,
    model: typeof row.model === 'string' && row.model.trim() ? row.model : null,
    timestamp,
  };
}

/** Adds one step's usage to the running session totals, newest step wins. */
export function accumulateAgyUsage(aggregate: AgyUsageAggregate, step: AgyStepUsage): void {
  aggregate.sessionInputTokens += step.inputTokens + step.cacheReadTokens;
  aggregate.sessionCacheReadTokens += step.cacheReadTokens;
  aggregate.sessionOutputTokens += step.outputTokens;
  aggregate.last = step;
}

/**
 * The first-class usage reading a transcript's usage aggregate answers, or
 * `undefined` when no step reported any usage at all.
 *
 * Two scopes are kept apart, of the same shapes every other provider reports:
 * - `sessionSpend` is the whole conversation: `inputTokens` is the whole prompt
 *   (direct input + cache reads, because cache is a subset of input) and
 *   `outputTokens` the completion half;
 * - `lastRequest` / `contextOccupancy` describe the newest step only. Summing
 *   turns for an occupancy reading would count the cached prefix once per turn.
 *
 * `contextOccupancy.used` is the measured `input + cache_read + output` (the
 * five-way reconciliation in §8.1), which is what the live `usage_update.used`
 * frame reports for the same step.
 */
export function summarizeAgyTokenUsage(
  aggregate: AgyUsageAggregate,
): ProviderTokenUsageReading | undefined {
  const last = aggregate.last;
  if (!last) {
    return undefined;
  }

  const lastInputTokens = last.inputTokens + last.cacheReadTokens;
  const lastOutputTokens = last.outputTokens;
  const contextUsed = lastInputTokens + lastOutputTokens;
  const window = resolveAgyModelContextWindow(last.model);

  const sessionSpend = {
    inputTokens: aggregate.sessionInputTokens,
    outputTokens: aggregate.sessionOutputTokens,
    cacheReadTokens: aggregate.sessionCacheReadTokens,
    totalTokens: aggregate.sessionInputTokens + aggregate.sessionOutputTokens,
  };
  const lastRequest = {
    inputTokens: lastInputTokens,
    outputTokens: lastOutputTokens,
    cacheReadTokens: last.cacheReadTokens,
    totalTokens: contextUsed,
  };

  return {
    // Legacy fields keep the newest-request meaning every context-scoped
    // reader uses; new consumers read the named fields below.
    used: contextUsed,
    total: window,
    sessionSpend,
    cumulative: sessionSpend,
    contextOccupancy: { used: contextUsed, total: window },
    inputTokens: lastInputTokens,
    outputTokens: lastOutputTokens,
    cacheReadTokens: last.cacheReadTokens,
    lastRequest,
    ...(last.timestamp ? { observedAt: last.timestamp } : {}),
    breakdown: { input: lastInputTokens, output: lastOutputTokens },
  };
}

/** The transcript a history read produces, plus its aggregated token usage. */
export type AgyTranscriptRead = {
  messages: NormalizedMessage[];
  /**
   * The same first-class reading `/token-usage` answers with, built from this
   * one forward pass. Absent when no step reported usage — an unsupported
   * reading, not a fabricated zero-spend one.
   */
  tokenUsage?: ProviderTokenUsageReading;
  /**
   * Calls the transcript ends on, with no `GENERIC` output row after them.
   *
   * A live turn has the same shape on disk while its tool is still running, so
   * the history reader withholds the meaning while the session is running. Once
   * it is idle, a trailing call with no output can only mean the turn stopped
   * there — the durable trace of a crash, abort or timeout.
   */
  openToolCalls: AgyPendingTool[];
};

/** A `tool_use` whose `tool_result` has not been read yet. */
type AgyPendingTool = {
  toolId: string;
  toolName: string;
};

/**
 * The measured outputs that mean the tool did not complete successfully.
 *
 * `exited with code <non-zero>` is the ordinary command failure. The two other
 * phrases are the cancellation readings agy writes when a turn is aborted or
 * its tool is killed: the step is recorded as `Step was canceled`, and the
 * command's own row says it was terminated by signal. Neither is a successful
 * result, so the refreshed page must draw the row as an error rather than a
 * completed call.
 */
const AGY_TOOL_ERROR_OUTPUT = /exited with code [1-9]|terminated by signal|step was canceled|permission check failed|encountered error in step execution/i;

/** The `tool_use` rows of a normalized step, so the next `GENERIC` can close them. */
const pendingToolsOf = (messages: NormalizedMessage[]): AgyPendingTool[] =>
  messages.flatMap((message) =>
    message.kind === 'tool_use' && message.toolId
      ? [{ toolId: message.toolId, toolName: message.toolName ?? '' }]
      : [],
  );

/**
 * The turn a persisted row belongs to, named exactly as the live driver names
 * it: `agy-<session>-<turn>`.
 *
 * The driver mints `agy-${appSessionId}-${++turnSerial}` at the start of every
 * turn and appends the segment (`…-<segment>`), so `turnIdentityOfBlock` reads
 * the same turn half from a live row and from a row this reader stamps. Without
 * that shared half a page read only from history carries no turn identity at
 * all, and `turnEchoMembership` can only fall back to counting user rows — a
 * premise host-opened turns (background-task receipts, cross-session messages)
 * break.
 *
 * `<turn>` is the transcript's own ordinal: the n-th turn-opening row. The
 * driver's serial is the session's own count of dispatched turns, so the two
 * agree for a conversation the driver has served from its first turn. A
 * conversation resumed into a *fresh* driver process numbers its new turns from
 * one again, while this reader keeps counting the transcript's turns from the
 * top — the earlier turns then keep the identities their own process gave them,
 * and a live turn whose serial collides with an earlier ordinal is the one case
 * this alignment cannot see.
 */
const turnIdentityOf = (sessionId: string, turn: number): string =>
  `agy-${sessionId}-${turn}`;

/**
 * Whether this row starts a turn: it delivers a person's words.
 *
 * A typed prompt does. So does a message delivered INTO the session — a
 * background-task receipt or another session's `send_message` — because the
 * reader draws that row as a `user` row of its own. Host status broadcasts
 * carry no such message and start nothing. This is the same row vocabulary the
 * normalizer applies, read here so the whole-file reader can divide steps into
 * turns; the live driver opens a turn per prompt it dispatches, including the
 * host-opened ones.
 */
const opensAgyTurn = (row: AnyRecord): boolean => {
  if (row.type === 'USER_INPUT') {
    return readAgyTranscriptMessage(row) !== null;
  }
  if (row.type === 'SYSTEM_MESSAGE') {
    return readAgyInboundMessage(row) !== null;
  }
  return false;
};

/**
 * Reads the whole transcript file for `sessionId`.
 *
 * `transcriptPath` is the reader's file seam: the default resolves the session's
 * `jsonl_path` from the store, and an explicit path lets a criterion read a
 * measured-shaped file without a database row.
 *
 * FORK PROJECTION. An edit mid-conversation is a provider `session/fork`, and
 * the forked `transcript_full.jsonl` contains only the step AFTER the retained
 * prefix (measured 1.5.30: fork at `step-2` keeps steps 0..3 in its own store but
 * its transcript starts at step 4). The `session_edit_fork_sources` row names the
 * parent file and the fork point; when it exists, the retained parent rows and
 * the child rows are fed into ONE normalization pass so turn serials, block
 * keys, tool-call/output pairing and usage aggregation all see a single
 * conversation. A missing parent or a non-monotonic step sequence is a readable
 * failure, never a half history presented as a whole one.
 */

/** The parent transcript a forked session inherited its prefix from. */
export type AgyTranscriptPrefixSource = {
  /** The pre-fork transcript; the retained rows are read from it. */
  parentTranscriptPath: string;
  /** The provider step id the fork cut at, e.g. `step-2`. */
  forkMessageId: string;
};

export type AgyTranscriptReadOptions = {
  /**
   * Projection source. Omitted means "no projection": a caller that has a
   * session id and wants the stored source asks for it explicitly with
   * {@link readAgyTranscriptPrefixSource}. That keeps a bare fixture read (the
   * reader's file seam) from opening a database it never needed.
   */
  prefixSource?: AgyTranscriptPrefixSource | null;
};

/** The measured provider step id shape a fork point uses. */
const AGY_FORK_STEP_ID = /^step-(\d+)$/;

/** Reads `step-N` into N; null for anything agy would also reject. */
function parseAgyForkStep(messageId: string): number | null {
  const match = AGY_FORK_STEP_ID.exec(messageId.trim());
  if (!match) {
    return null;
  }
  const step = Number(match[1]);
  return Number.isSafeInteger(step) && step >= 0 ? step : null;
}

/** The readable failure a broken projection produces. */
function agyProjectionError(code: string, message: string): AppError {
  return new AppError(message, { code, statusCode: 502 });
}

/**
 * Parses one JSONL file into transcript rows.
 *
 * `missing` separates the two file roles: the child transcript may legitimately
 * not exist yet (a fork creates it when the replacement turn first writes), so
 * a missing child is an empty suffix; a missing PARENT means the retained prefix
 * is gone, which must fail closed rather than silently render a truncated
 * conversation.
 */
async function readAgyJsonlRows(
  filePath: string,
  missing: 'empty' | 'error',
): Promise<AnyRecord[]> {
  const rows: AnyRecord[] = [];
  const stream = fsSync.createReadStream(filePath);
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) {
        continue;
      }
      try {
        const row = JSON.parse(line) as AnyRecord;
        if (row && typeof row === 'object') {
          rows.push(row);
        }
      } catch {
        // A malformed line is skipped, exactly as the row-by-row reader did.
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      if (missing === 'empty') {
        return rows;
      }
      throw agyProjectionError(
        'AGY_PROJECTION_PARENT_MISSING',
        `The transcript this session was forked from (${filePath}) is missing; refusing to show a partial history as the whole conversation.`,
      );
    }
    throw error;
  }
  return rows;
}

/** The retained prefix + child suffix, plus how each half maps to step indices. */
type AgyProjectedRows = {
  rows: AnyRecord[];
  /** Number of leading rows that came from the parent prefix. */
  prefixCount: number;
  /** Added to child step indices that restarted at 0. */
  childOffset: number;
};

/**
 * Builds the single row sequence the reader normalizes.
 *
 * The retained prefix is every parent row up to the END of the turn containing
 * the fork point — the provider's own "turn-boundary fork" semantics
 * (`step-2` keeps steps 0..3). The child transcript is the suffix. Step
 * numbering is asserted, not assumed: the measured child continues at the
 * retained count, and a child that restarts at 0 is remapped onto the prefix's
 * next step. Any overlap is a failure.
 */
async function readAgyProjectedRows(
  sessionFilePath: string,
  prefixSource: AgyTranscriptPrefixSource | null,
): Promise<AgyProjectedRows> {
  const childRows = await readAgyJsonlRows(sessionFilePath, 'empty');
  if (!prefixSource) {
    return { rows: childRows, prefixCount: 0, childOffset: 0 };
  }

  const forkStep = parseAgyForkStep(prefixSource.forkMessageId);
  if (forkStep === null) {
    throw agyProjectionError(
      'AGY_PROJECTION_INVALID_SOURCE',
      `The recorded fork point "${prefixSource.forkMessageId}" is not a provider step id; refusing to project this session.`,
    );
  }

  const parentRows = await readAgyJsonlRows(prefixSource.parentTranscriptPath, 'error');
  const forkRowIndex = parentRows.findIndex(
    (row) => isAgyTranscriptRow(row) && row.step_index === forkStep,
  );
  if (forkRowIndex < 0) {
    throw agyProjectionError(
      'AGY_PROJECTION_INVALID_SOURCE',
      `The transcript this session was forked from does not contain ${prefixSource.forkMessageId}; refusing to project this session.`,
    );
  }

  let endExclusive = parentRows.length;
  for (let index = forkRowIndex + 1; index < parentRows.length; index += 1) {
    const row = parentRows[index];
    if (isAgyTranscriptRow(row) && opensAgyTurn(row)) {
      endExclusive = index;
      break;
    }
  }
  const prefixRows = parentRows.slice(0, endExclusive);

  const prefixMax = prefixRows.reduce<number | null>((max, row) => {
    if (typeof row.step_index !== 'number') {
      return max;
    }
    return max === null ? row.step_index : Math.max(max, row.step_index);
  }, null);

  const childFirst = childRows.find((row) => typeof row.step_index === 'number')?.step_index;
  let childOffset = 0;
  if (childRows.length > 0 && typeof childFirst === 'number' && prefixMax !== null) {
    if (childFirst === 0) {
      // A child that renumbers from zero is the case the contract warns about;
      // remap it onto the prefix's next step rather than renaming the prefix.
      childOffset = prefixMax + 1;
    } else if (childFirst <= prefixMax) {
      throw agyProjectionError(
        'AGY_PROJECTION_NON_MONOTONIC',
        `The forked transcript restarts at step ${childFirst}, which the retained prefix already covers (through step ${prefixMax}); refusing to merge overlapping histories.`,
      );
    }
  }

  return { rows: [...prefixRows, ...childRows], prefixCount: prefixRows.length, childOffset };
}

/** The stored fork source for a session, or null when it was not created by a fork. */
export function readAgyTranscriptPrefixSource(sessionId: string): AgyTranscriptPrefixSource | null {
  const row = sessionEditForkSourcesDb.read(sessionId);
  return row
    ? {
        parentTranscriptPath: row.parent_jsonl_path,
        forkMessageId: row.fork_message_id,
      }
    : null;
}

export async function readAgySessionTranscript(
  sessionId: string,
  transcriptPath?: string,
  options: AgyTranscriptReadOptions = {},
): Promise<AgyTranscriptRead> {
  const sessionFilePath = transcriptPath ?? sessionsDb.getSessionById(sessionId)?.jsonl_path;
  if (!sessionFilePath) {
    return { messages: [], openToolCalls: [] };
  }

  // A caller that wants the stored fork source asks for it explicitly (the
  // provider's history/token/editing paths do); a bare file read projects
  // nothing.
  const prefixSource = options.prefixSource ?? null;
  const projected = await readAgyProjectedRows(sessionFilePath, prefixSource);

  const messages: NormalizedMessage[] = [];
  let pendingTools: AgyPendingTool[] = [];
  // One forward pass yields both the rendered history and the whole session's
  // usage, the same way the Claude reader answers history and `/token-usage`
  // from one parse. For a forked session this pass spans BOTH files, so the
  // turn/block cursors and the usage totals cannot disagree about the boundary.
  const usageAggregate: AgyUsageAggregate = {
    sessionInputTokens: 0,
    sessionCacheReadTokens: 0,
    sessionOutputTokens: 0,
    last: null,
  };
  // The transcript's turn/segment cursors. Segment 1 is the turn's first
  // planner step, mirroring the live driver's first block key; a step that only
  // acted advances it exactly as the live tool frame does.
  let turnSerial = 0;
  let segmentSerial = 0;
  // Strictly increasing provider steps across the merged sequence. Enforced
  // only when two files are being merged: a single file is whatever agy wrote,
  // and the projection is the place a non-monotonic sequence would mean the
  // retained prefix and the child overlap.
  let lastStep = Number.NEGATIVE_INFINITY;
  const enforceMonotonic = prefixSource !== null;

  for (const [rowIndex, row] of projected.rows.entries()) {
    if (!isAgyTranscriptRow(row)) {
      continue;
    }

    // Only the child half may be re-numbered; the prefix keeps its original
    // indices, which is what keeps inherited row ids/anchors stable.
    const offset = rowIndex >= projected.prefixCount ? projected.childOffset : 0;
    const numericStep = typeof row.step_index === 'number'
      ? row.step_index + offset
      : null;
    if (numericStep !== null && enforceMonotonic) {
      if (numericStep <= lastStep) {
        throw agyProjectionError(
          'AGY_PROJECTION_NON_MONOTONIC',
          `The transcript's step indices are not strictly increasing (${numericStep} after ${lastStep}); refusing to render a possibly duplicated or reordered history.`,
        );
      }
      lastStep = numericStep;
    }

    if (opensAgyTurn(row)) {
      turnSerial += 1;
      segmentSerial = 0;
      // A new turn's prompt is the last row of any earlier turn. Calls the
      // earlier turn left open did not end this transcript; they were simply
      // not followed by output before the person spoke again.
      pendingTools = [];
    }

    const timestamp = readAgyRowTimestamp(row) ?? new Date().toISOString();
    // The step index names rows (`agy-assistant-<step>`), so a row without one
    // falls back to its position rather than colliding with step 0.
    const stepIndex = numericStep ?? messages.length + offset;

    // `SYSTEM_MESSAGE` is routed through the same vocabulary as a prompt: an
    // inbound message is a message THIS conversation received, and the row
    // reader decides which `SYSTEM_MESSAGE` rows are real deliveries.
    if (
      row.type === 'USER_INPUT'
      || row.type === 'PLANNER_RESPONSE'
      || row.type === 'SYSTEM_MESSAGE'
    ) {
      if (row.type === 'PLANNER_RESPONSE') {
        segmentSerial += 1;
      }
      const context: AgyRowContext = {
        sessionId,
        stepIndex,
        timestamp,
        ...(row.type === 'PLANNER_RESPONSE'
          ? { blockKey: `${turnIdentityOf(sessionId, turnSerial)}-${segmentSerial}` }
          : {}),
      };
      const normalized = normalizeAgyTranscriptRow(row, context);
      messages.push(...normalized);

      if (row.type === 'PLANNER_RESPONSE') {
        const calls = pendingToolsOf(normalized);
        // The step's own calls are the open set: a step that acted opens them,
        // a step that only spoke leaves nothing open. This also means a step
        // that follows an unpaired call (the transcript continued past it)
        // retires that call rather than reporting it as the turn's last one.
        pendingTools = calls;
        const stepUsage = readAgyStepUsage(row, timestamp);
        if (stepUsage) {
          accumulateAgyUsage(usageAggregate, stepUsage);
        }
      }
      continue;
    }

    // GENERIC: a tool's output. It closes the step that produced it.
    if (typeof row.content === 'string' && row.content.trim()) {
      const output = row.content;
      if (pendingTools.length > 0) {
        for (const tool of pendingTools) {
          messages.push(createNormalizedMessage({
            id: `${tool.toolId}-result`,
            sessionId,
            timestamp,
            provider: PROVIDER,
            kind: 'tool_result',
            toolId: tool.toolId,
            content: output,
            isError: AGY_TOOL_ERROR_OUTPUT.test(output),
          }));
        }
        pendingTools = [];
      } else {
        // A GENERIC step with no preceding call is still real output; keep it
        // addressable rather than dropping what the transcript recorded.
        const toolId = `agy-generic-${stepIndex}`;
        messages.push(createNormalizedMessage({
          id: `${toolId}-result`,
          sessionId,
          timestamp,
          provider: PROVIDER,
          kind: 'tool_result',
          toolId,
          content: output,
          isError: false,
        }));
      }
    }
  }

  return {
    messages,
    tokenUsage: summarizeAgyTokenUsage(usageAggregate),
    openToolCalls: pendingTools,
  };
}
