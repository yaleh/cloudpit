import {
  isAgyTranscriptRow,
  readAgyInboundMessage,
  readAgyTranscriptMessage,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.js';
import type { AnyRecord, NormalizedMessage } from '@/shared/types.js';

/**
 * The fork anchor vocabulary for agy transcripts.
 *
 * A branch cuts at the END of a turn, so the addressable point is the turn's
 * final assistant *text* row. agy names that row `agy-assistant-<step>` (the
 * same id the reader mints), which survives a reload; `agy-user-<step>` names
 * the typed prompt that opened the turn and is what the private-store fork
 * takes as its `steps.idx` boundary (AC-505).
 *
 * Kept as its own leaf: the history reader (which stamps the ids) and the fork
 * provider (which maps an assistant id back to its opening prompt) both read
 * this vocabulary, and neither should pull in the other's heavy dependencies.
 */

/** `agy-assistant-<step>` / `agy-user-<step>`, or the private-store `step-<n>`. */
const ANCHOR_STEP = /^(?:agy-assistant|agy-user|step)-(\d+)$/;

/** The step an anchor id names, or null when it is not one this reader minted. */
export function parseAgyForkAnchorStep(anchorId: string): number | null {
  const match = ANCHOR_STEP.exec(anchorId.trim());
  if (!match) {
    return null;
  }
  const step = Number(match[1]);
  return Number.isSafeInteger(step) && step >= 0 ? step : null;
}

type AgyTurn = {
  /** The turn's newest assistant text row id, when it has one. */
  anchorId: string | null;
  /** A tool call in this turn is still waiting for its result. */
  hasOpenTool: boolean;
};

/**
 * The row ids that may be forked from, one per settled turn.
 *
 * A turn opens on a user-bearing row (a typed prompt or a message delivered
 * INTO the session) and its branch point is the LAST assistant text row before
 * the next such row. Three turns are deliberately withheld:
 *  - the final turn while the session is `running` (its answer is still being
 *    written, and a copy cut there would carry a half turn);
 *  - any turn whose tool call has no result row (an aborted turn is not an
 *    answer to branch from);
 *  - a turn with no assistant prose at all (a call-only turn has no forkable
 *    answer row).
 *
 * Reasoning/thinking and tool rows never carry an anchor: they are not the
 * answer the person pressed "fork" on.
 */
export function collectAgyForkAnchorIds(
  messages: readonly NormalizedMessage[],
  running: boolean,
): Set<string> {
  const turns: AgyTurn[] = [];
  let current: AgyTurn | null = null;

  const closeTurn = (): void => {
    if (current) {
      turns.push(current);
      current = null;
    }
  };

  for (const message of messages) {
    if (message.kind === 'text' && message.role === 'user') {
      closeTurn();
      current = { anchorId: null, hasOpenTool: false };
      continue;
    }
    if (!current) {
      continue;
    }
    if (message.kind === 'tool_use' && !message.toolResult) {
      current.hasOpenTool = true;
      continue;
    }
    if (
      message.kind === 'text'
      && message.role === 'assistant'
      && parseAgyForkAnchorStep(message.id) !== null
      && message.id.startsWith('agy-assistant-')
    ) {
      current.anchorId = message.id;
    }
  }
  closeTurn();

  const anchors = new Set<string>();
  const lastTurnIndex = turns.length - 1;
  turns.forEach((turn, index) => {
    if (!turn.anchorId || turn.hasOpenTool || (running && index === lastTurnIndex)) {
      return;
    }
    anchors.add(turn.anchorId);
  });
  return anchors;
}

/** Whether a transcript row opens a turn: a typed prompt or an inbound message. */
function opensAgyTurn(row: AnyRecord): boolean {
  if (row.type === 'USER_INPUT') {
    return readAgyTranscriptMessage(row) !== null;
  }
  if (row.type === 'SYSTEM_MESSAGE') {
    return readAgyInboundMessage(row) !== null;
  }
  return false;
}

/**
 * Maps a fork anchor back to the typed `USER_INPUT` step that opened its turn.
 *
 * `upToAnchorId` is the assistant row the person forked from; the private-store
 * fork takes the opening prompt's `steps.idx` and keeps that whole turn. An
 * anchor that names a typed prompt maps to itself. Omitting the anchor means
 * "branch the whole conversation", which keeps the final typed prompt's turn.
 *
 * Null is a refusal, never a guess: an unknown id shape, an inbound-only turn
 * (no typed prompt to name), or a prompt the transcript does not contain all
 * answer null so the caller refuses before allocating a target.
 */
export function resolveAgyForkAnchorUserStep(
  rows: readonly AnyRecord[],
  upToAnchorId?: string,
): number | null {
  const requested = upToAnchorId === undefined ? null : parseAgyForkAnchorStep(upToAnchorId);
  if (upToAnchorId !== undefined && requested === null) {
    return null;
  }

  let currentUserStep: number | null = null;
  let lastUserStep: number | null = null;
  for (const row of rows) {
    if (!isAgyTranscriptRow(row) || typeof row.step_index !== 'number') {
      continue;
    }
    const typedPrompt = row.type === 'USER_INPUT' && readAgyTranscriptMessage(row) !== null;
    if (typedPrompt || opensAgyTurn(row)) {
      currentUserStep = typedPrompt ? row.step_index : null;
      if (typedPrompt) {
        lastUserStep = row.step_index;
      }
    }
    if (requested !== null && row.step_index === requested) {
      return currentUserStep;
    }
  }

  return requested === null ? lastUserStep : null;
}
