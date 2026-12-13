import { isRecord } from '@/shared/utils.js';

/**
 * Shared reading of an ACP control-plane frame's live mode.
 *
 * Both measured ACP dialects (agy 1.5.25 and CodeBuddy 2.190.0) report the live
 * permission mode through the same two frames:
 *
 *   · `current_mode_update` names the new mode directly (`{currentModeId}`);
 *   · `config_option_update` repeats the `session/new` `configOptions` array,
 *     whose mode option carries the current value.
 *
 * `session/set_mode` itself is answered without a mode, so these frames — not
 * the verb's reply — are the authority on which mode the session really holds.
 * The frame shape is shared; only the provider's mode vocabulary differs, so
 * the reader lives here once.
 */

/** One `session/update` body as the ACP dialects send it. */
export type AcpControlUpdate = {
  sessionUpdate?: string;
  [key: string]: unknown;
};

/** Reads a non-empty string property without widening the value to `any`. */
function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value ? value : null;
}

/**
 * Reads the live mode a control-plane update reports.
 *
 * `null` means "this is not a mode frame" (or it carried no usable value), so
 * a driver can call this for every update without branching on the kind first.
 */
export function readAcpCurrentMode(update: AcpControlUpdate): string | null {
  if (update.sessionUpdate === 'current_mode_update') {
    return readString(update, 'currentModeId');
  }
  if (update.sessionUpdate !== 'config_option_update') {
    return null;
  }
  const options = Array.isArray(update.configOptions) ? update.configOptions : [];
  for (const entry of options) {
    if (!isRecord(entry)) continue;
    if (entry.id !== 'mode' && entry.category !== 'mode') continue;
    const current = readString(entry, 'currentValue');
    if (current) {
      return current;
    }
  }
  return null;
}
