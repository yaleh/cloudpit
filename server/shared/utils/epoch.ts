/**
 * Parses an ISO 8601 timestamp into epoch milliseconds, or `null` when it is absent or does not
 * name a parseable instant.
 *
 * This is the ONE coercion the server tree uses. `observation/producers/project-truth.ts` and
 * `quay/session-mentions.service.ts` each carried a private three-line copy, written in the same
 * null-guard shape: a timestamp either names an instant or it does not, and two spellings of that
 * reading is how two surfaces can start disagreeing about a malformed value.
 *
 * `Date.parse` reports an absent-or-blank value and an unparseable one the same way (`NaN`), so the
 * caller's empty string and its `null` both answer `null`; there is no pre-trim to remember.
 */
export function epochMsFromIso(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
