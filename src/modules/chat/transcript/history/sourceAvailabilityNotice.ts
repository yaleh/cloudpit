import type { TranscriptSourceAccessReading } from '@/modules/chat-session';

/**
 * The source-availability reading the pane draws, or `null` when it has nothing
 * to say.
 *
 * Kept beside the notice hook rather than inside it because it is a pure
 * projection: `available` (including a genuinely empty transcript) and `legacy`
 * / `unknown` make no claim about the source, so no surface is drawn. Only the
 * five non-available phases a reader can act on produce a notice, and the
 * reading's own `canRetry` decides whether it offers Retry.
 */
export type SourceAvailabilityNoticeReading = {
  phase: 'loading' | 'partial' | 'missing' | 'unavailable' | 'stale';
  /** The stable error categories carried beside a non-available phase. */
  errorCategories: string[];
  /** The source can be re-read by an explicit Retry. */
  canRetry: boolean;
};

/** Used by `OlderHistoryBar` and `ChatMessagesPane` to draw the source status. */
export function selectSourceAvailabilityNotice(
  reading: TranscriptSourceAccessReading | null | undefined,
): SourceAvailabilityNoticeReading | null {
  if (!reading || reading.legacy) return null;
  switch (reading.phase) {
    case 'loading':
    case 'partial':
    case 'missing':
    case 'unavailable':
    case 'stale':
      return {
        phase: reading.phase,
        errorCategories: reading.errorCategories,
        canRetry: reading.canRetry,
      };
    default:
      return null;
  }
}
