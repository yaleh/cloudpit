import type { ChatMessage, WorkSegment } from '@/shared/types';
import { formatToolDisplayName, getToolConfig } from '@/modules/chat-tool-configs';

/**
 * The readings the collapsed work-segment header carries, every one of them
 * derived from the segment itself: what the run is doing right now, how many
 * rows it holds, how long it has been running, and whether that last row is
 * still in flight.
 */
export type WorkSegmentTitle = {
  /** The last member's action, named the way that member's own row names it. */
  action: string;
  /** The most recent tool member's input, collapsed to one line — see `WorkSegment.preview`. */
  preview: string;
  /** How many rows the run absorbed. */
  count: number;
  /** Milliseconds from the run's first member to its last; never negative. */
  elapsedMs: number;
  /**
   * Whether the run's last member is still in flight. True while its output is
   * streaming, while a tool call has no result yet, or while a subagent reports
   * it is running. This is the one reading that tells a reader whether a long
   * collapsed run is progressing or stuck.
   */
  isRunning: boolean;
};

/** Epoch milliseconds for a `ChatMessage` timestamp; an unparseable one reads as 0. */
function toEpochMs(timestamp: ChatMessage['timestamp']): number {
  if (timestamp instanceof Date) {
    return timestamp.getTime();
  }
  if (typeof timestamp === 'number') {
    return timestamp;
  }
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Names a member's action the way the member's own row does.
 *
 * Deliberately sourced from the same place the row's renderer sources it, never
 * from the member's prose: a tool member is named by its tool config's label —
 * falling back to the friendly, MCP-aware display name, exactly as
 * `OneLineDisplay` renders it — a subagent container by the agent type its panel
 * titles itself with, and a thinking member by the action word its reasoning
 * trigger uses. `content` and `displayText` are never consulted, so the header
 * cannot guess an action from a row's text.
 *
 * Used by chat's transcript to title the collapsed work-segment record; exported
 * so the criterion can pin each member kind against its own row's convention.
 */
export function getMemberActionLabel(message: ChatMessage): string {
  if (message.isSubagentContainer) {
    return message.subagent?.type || 'Agent';
  }

  if (message.isToolUse) {
    const toolName = message.toolName || 'UnknownTool';
    return getToolConfig(toolName).input.label || formatToolDisplayName(toolName);
  }

  if (message.isThinking) {
    return 'Thinking';
  }

  return 'Work';
}

/**
 * Whether the segment's last member is still in flight.
 *
 * A run can be long enough that its collapsed header is the only thing on
 * screen; without this reading a progressing run and a hung one look identical
 * (both only grow the elapsed span). Mirrors `deriveToolStatus`: a tool call
 * with no result is running, a streaming row is running, and a subagent that
 * reports `running` is running. Nothing here reads prose.
 */
export function isSegmentRunning(segment: WorkSegment): boolean {
  const { messages } = segment;
  if (messages.length === 0) {
    return false;
  }

  const last = messages[messages.length - 1];

  if (last.isStreaming) {
    return true;
  }

  if (last.toolStatus === 'in_progress' || last.toolStatus === 'running') {
    return true;
  }

  // A provider that reports a lifecycle says when a call has ended even if the
  // result row has not been folded in yet; trust it before the result heuristic.
  if (last.toolStatus === 'completed' || last.toolStatus === 'failed') {
    return false;
  }

  if (last.isToolUse && !last.toolResult) {
    return true;
  }

  if (last.isSubagentContainer && last.subagent?.status === 'running') {
    return true;
  }

  return false;
}

/**
 * Derives the collapsed header's title from the segment, as a pure function of
 * its members: the action comes from the last member, the count from the run's
 * length, and the elapsed span from the first member's timestamp to the last
 * member's — or to `nowMs` while the run is still in flight, so a long running
 * call keeps a live total instead of freezing at the moment it started.
 *
 * `nowMs` is only consulted while {@link isSegmentRunning} is true; a settled
 * run's title stays a function of the segment alone, which is what freezes it
 * at the end. Callers that want the live reading pass a clock that ticks only
 * while the run is running (see `WorkSegmentRecord`).
 *
 * Used by chat's transcript to render the collapsed work-segment record;
 * `WorkSegmentRecord` is its only consumer.
 */
export function buildWorkSegmentTitle(segment: WorkSegment, nowMs?: number): WorkSegmentTitle {
  const { messages } = segment;

  if (messages.length === 0) {
    return { action: '', preview: '', count: 0, elapsedMs: 0, isRunning: false };
  }

  const isRunning = isSegmentRunning(segment);
  const last = messages[messages.length - 1];
  const lastActivityMs = toEpochMs(last.timestamp);
  const endMs = isRunning && typeof nowMs === 'number'
    ? Math.max(lastActivityMs, nowMs)
    : lastActivityMs;
  const elapsedMs = Math.max(0, endMs - toEpochMs(messages[0].timestamp));

  return {
    action: getMemberActionLabel(last),
    preview: segment.preview ?? '',
    count: messages.length,
    elapsedMs,
    isRunning,
  };
}

/** Compact elapsed label for the collapsed header — `0ms`, `450ms`, `1.5s`. */
export function formatElapsedMs(elapsedMs: number): string {
  if (elapsedMs < 1000) {
    return `${Math.max(0, Math.round(elapsedMs))}ms`;
  }

  return `${(elapsedMs / 1000).toFixed(1)}s`;
}
