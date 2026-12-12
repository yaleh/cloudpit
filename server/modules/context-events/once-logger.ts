/**
 * The "log each rejection reason once" closure, shared by the three context-event writers.
 *
 * WHY A SEPARATE LEAF. The session-ask adapter (`context-event-writer.ts`), the session-lifecycle
 * adapter (`session-run-events.ts`) and the blocked-session adapter (`session-blocked-events.ts`)
 * each carried an identical `loggedReasons` Set + early-return + `log(`[<label>] <reason>:
 * <detail>`)` closure; only the label literal differed. The architecture routine filed that as
 * `dup-context-events-log-once`, and it is exactly the small-helper-copy shape the ratchet keeps
 * an eye on. A ZERO-IMPORT leaf keeps the dedupe in one place: the two lifecycle adapters must not
 * drag in the heavy composition module (`context-events.module.ts`) just to share four lines, and
 * `context-event-writer.ts` is pinned at its oversize baseline so it cannot grow a helper.
 *
 * The sink is a parameter, not `console.debug` read here: every caller already resolves
 * `options.log ?? console.debug` and passes its own recording sink in criteria.
 */

/** Where a once-only line goes: the writers pass their resolved `log` sink. */
export type OnceLogSink = (line: string) => void;

/**
 * Returns a `(reason, detail)` logger that emits only the FIRST line per reason.
 *
 * The line shape is `[<label>] <reason>: <detail>` — the label names the adapter, the reason is
 * the machine-readable rejection key (`invalid-kind`, `write-failed`, …) the caller also counts,
 * and the detail is the human-readable explanation. A repeat of the same reason is swallowed; the
 * caller's own counters are what keep counting, so nothing is lost by staying quiet.
 */
export function onceLogger(label: string, sink: OnceLogSink): (reason: string, detail: string) => void {
  const loggedReasons = new Set<string>();
  return (reason, detail) => {
    if (loggedReasons.has(reason)) return;
    loggedReasons.add(reason);
    sink(`[${label}] ${reason}: ${detail}`);
  };
}
