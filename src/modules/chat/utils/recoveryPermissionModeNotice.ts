/**
 * The restore-time permission-mode warning rule, kept React-free.
 *
 * A session can reopen with a recorded mode it never chose: a resident launch
 * wrote the posture (`inherited`), or the row predates provenance tracking
 * (`legacy`). When that recorded mode asks before every tool call, the composer
 * must say so and offer the provider's permissive default — without rewriting
 * the recorded value, because an `explicit` Always Ask choice is still valid.
 */
import type { ComposerRecoveryPermissionModeNoticeData } from '@/modules/chat-composer';

/**
 * The recorded modes whose runtime behaviour is "ask before each tool call".
 *
 * `default` is the ACP Always Ask mode every shipped provider vocabulary
 * carries. Kept as data rather than a provider-id branch, so a provider whose
 * motto differs is a row here, not a new condition in the component.
 */
const ASKING_PERMISSION_MODES: readonly string[] = ['default'];

/**
 * Answers which restore warning the composer should show, or null.
 *
 * Only a non-explicit provenance triggers it: an `explicit` asking mode is the
 * user's stated choice and must neither be warned about nor changed. A missing
 * or unknown provenance is null ("nothing stated"), which keeps the pre-column
 * behaviour — no notice, no rewrite.
 */
export function readRecoveryPermissionModeNotice(input: {
  /** The mode the composer currently shows (read back from the session row). */
  displayedMode: string;
  /** Where that mode came from, as the active-model answer stated it. */
  modeSource: string | null;
  /** The provider capability default the one-click action selects. */
  defaultMode: string;
}): ComposerRecoveryPermissionModeNoticeData | null {
  if (!ASKING_PERMISSION_MODES.includes(input.displayedMode)) {
    return null;
  }
  if (input.modeSource !== 'inherited' && input.modeSource !== 'legacy') {
    return null;
  }
  return {
    displayedMode: input.displayedMode,
    modeSource: input.modeSource,
    defaultMode: input.defaultMode,
  };
}
