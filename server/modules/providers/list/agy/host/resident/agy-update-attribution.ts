/**
 * Which resident session owns one inbound ACP `session/update`.
 *
 * The exact-id lookup is the normal path. It misses in one real ordering: the
 * ACP server writes `session/new`'s reply and the first
 * `available_commands_update` back-to-back, and when both lines land in ONE
 * stdout chunk, readline dispatches the frame before the reply promise's
 * continuation writes `session.sessionId`. The frame then names an id no
 * resident session matches yet and used to be dropped.
 *
 * `multiplexedHost: false`: one `agy acp` process carries exactly one
 * conversation, so on such a host the lone unadopted binding is unambiguously
 * the frame's owner. That is a property of the process model, not a bet on
 * chunk timing. Only control frames take the fallback (they describe the
 * conversation and are read before the active-turn guard); a transcript frame
 * still requires an exact match and a live turn's writer.
 */

import {
  findAgyResidentSession,
  type AgyResidentSession,
} from './agy-resident-state.js';

/** Control frames that can arrive before `session/new`'s reply is adopted. */
const PRE_ADOPT_CONTROL_UPDATES = new Set([
  'available_commands_update',
  'current_mode_update',
  'config_option_update',
]);

/**
 * The session owning an inbound update, or null when it has no unambiguous owner.
 *
 * The pre-adopt fallback requires exactly one unadopted session on the same
 * host. Zero means there is nothing to attribute; two or more would turn
 * attribution into a guess, so the frame is dropped rather than written to the
 * wrong conversation.
 */
export function resolveAgyUpdateSession(
  sessions: Iterable<AgyResidentSession>,
  providerSessionId: string | undefined,
  hostId: string,
  updateKind: string,
): AgyResidentSession | null {
  // Materialize once: the iterable may be a single-use Map iterator, and both
  // lookups below walk it.
  const all = [...sessions];
  const exact = findAgyResidentSession(all, providerSessionId);
  if (exact || !PRE_ADOPT_CONTROL_UPDATES.has(updateKind)) {
    return exact;
  }
  let candidate: AgyResidentSession | null = null;
  for (const session of all) {
    if (session.hostId !== hostId || session.sessionId !== null) {
      continue;
    }
    if (candidate) {
      return null;
    }
    candidate = session;
  }
  return candidate;
}
