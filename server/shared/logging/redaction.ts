/**
 * The one redaction loop.
 *
 * Two surfaces keep their own rule tables — the diagnostics wire text
 * (`redactDiagnosticsText`) and the process log ring (`redactLogText`) — because
 * they guard different things and must not drift into each other's policy. The
 * LOOP that applies a table, though, has no reason to exist twice: this module
 * owns it, so `archguard`'s `detect_duplicates` sees one implementation rather
 * than two copies of the same reduce.
 *
 * Rule order is semantic: the specific assignment/header forms run before the
 * generic `key=value` rule, so a substituted `[redacted]` is not re-matched.
 *
 * Consumers: `server/shared/logging/log-ring.ts` and
 * `server/modules/diagnostics/diagnostics.service.ts` (both through
 * `server/shared/logging/index.ts`).
 */

/** One ordered `[pattern, replacement]` pair; earlier rules run first. */
export type RedactionRule = readonly [RegExp, string];

/**
 * Applies every rule in order and returns the scrubbed string. The input is
 * never mutated — each rule replaces on the previous result.
 */
export function applyRedactionRules(text: string, rules: readonly RedactionRule[]): string {
  let redacted = text;
  for (const [pattern, replacement] of rules) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}
