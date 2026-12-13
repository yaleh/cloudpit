import type { CommandLifecycleState } from '@/shared/types.js';

export const PROVIDER = 'claude';

/**
 * The command lifecycle states this build has a word for.
 *
 * A closed set rather than a cast: the row is an artifact an older or newer
 * build may have written, and a state this build cannot name would reach a
 * client as a queue entry it has no branch for — the same failure as an
 * unknown message kind, one layer earlier where dropping it is still cheap.
 */
const COMMAND_LIFECYCLE_STATES: readonly CommandLifecycleState[] = [
  'queued',
  'started',
  'cancelled',
  'completed',
];

/** The state a lifecycle row names, or null when it names one this build does not know. */
export function readCommandLifecycleState(value: unknown): CommandLifecycleState | null {
  return typeof value === 'string' && (COMMAND_LIFECYCLE_STATES as readonly string[]).includes(value)
    ? (value as CommandLifecycleState)
    : null;
}

/** Tokens the way the CLI writes them: 725k rather than 724,871. */
export const formatTokenCount = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  return tokens >= 1_000 ? `${Math.round(tokens / 1_000)}k` : `${tokens}`;
};

/** A duration the way the CLI writes one: `2m 22s`. */
export const formatDuration = (milliseconds: number): string => {
  const seconds = Math.round(milliseconds / 1_000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

/**
 * Upper bound on how much of a subagent's timeline is sent to the client. A
 * long-running agent can record hundreds of tool calls, and the transcript only
 * ever shows them behind a collapsed header, so shipping the whole history on
 * every load costs far more than it shows.
 */
export const MAX_TRANSMITTED_SUBAGENT_ACTIVITIES = 200;
