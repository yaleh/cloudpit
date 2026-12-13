import type { ChatMessage } from '@/shared/types';

/**
 * The history read's machine-readable marker for a turn cut off before it
 * finished.
 *
 * Two shapes, because two transcripts carry two different traces of the same
 * fact: a turn abandoned mid-tool-call leaves an unpaired `tool_use` (named by
 * `toolUseId`), while a plain-text abort leaves a persisted
 * `status:"incomplete"` assistant row with no tool call at all (named by the
 * `editAnchorId` of the prompt an edit replaces). The provider computes the
 * reading from the full transcript and withholds it while the session is
 * running, so a live turn is never painted as interrupted. The frontend copies
 * the contract structurally rather than importing the server type: the two
 * compilers only share the repository-root `shared/` tree, everything else is
 * duplicated by design.
 */
export type TurnInterruptedReading =
  | {
      /** The `tool_use` id whose result never arrived. */
      readonly toolUseId: string;
      /** Why the turn reads as interrupted; a closed vocabulary. */
      readonly reason: 'transcript-ended-mid-tool-call';
    }
  | {
      /** The user prompt an explicit edit replaces. */
      readonly editAnchorId: string | null;
      /** Why the turn reads as interrupted; a closed vocabulary. */
      readonly reason: 'turn-ended-incomplete';
    };

/** The result body the interrupted row carries — the absence, named. */
export const INTERRUPTED_TOOL_RESULT_CONTENT =
  'Turn interrupted before this tool returned a result.';

/**
 * Marks the one tool row a history read says never returned.
 *
 * Applied AFTER `normalizedToChatMessages`, because that projection is keyed
 * by the normalized records alone and the marker is a property of the read, not
 * of any one row. The row is given a failed result — which is what stops both
 * the Running badge and the work segment's elapsed timer — and a provider that
 * reported no lifecycle of its own is labelled `interrupted` so the renderer
 * says why. A row that already has a result is left alone: the transcript's own
 * evidence always wins over the read-level marker.
 */
export function applyTurnInterruptedToTranscript(
  rows: ChatMessage[],
  reading: TurnInterruptedReading | null | undefined,
): ChatMessage[] {
  if (!reading) {
    return rows;
  }
  // The incomplete-turn reading names a user prompt, not a tool row: the
  // interrupted assistant row already carries its own `interrupted`/`editAnchorId`
  // marker from normalization, so there is no row for this read to annotate.
  if (reading.reason !== 'transcript-ended-mid-tool-call') {
    return rows;
  }
  let changed = false;
  const next = rows.map((row) => {
    if (!row.isToolUse || row.toolId !== reading.toolUseId || row.toolResult) {
      return row;
    }
    changed = true;
    return {
      ...row,
      toolResult: { content: INTERRUPTED_TOOL_RESULT_CONTENT, isError: true },
      toolStatus: row.toolStatus ?? 'interrupted',
    };
  });
  return changed ? next : rows;
}
