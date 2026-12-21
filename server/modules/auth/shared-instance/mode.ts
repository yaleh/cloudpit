/**
 * The shared-instance switch.
 *
 * ADR-008 makes the shared multi-user workspace (Reader/Writer/Owner behind one
 * server-side gate) the DEFAULT: an unset, empty or unknown `SHARED_INSTANCE`
 * resolves ENABLED. Single-user is the explicit escape hatch, kept for at least
 * one release: `0` / `false` (trimmed, case-insensitive) resolve DISABLED, and
 * `1` / `true` stay the explicit multi-user spelling. There is no implicit way to
 * turn multi-user off — the escape hatch must be named, so an install cannot fall
 * back to the one-account model by forgetting a variable.
 *
 * The resolver is pure so a criterion can drive it with the exact env record it
 * means to test. `isSharedInstanceEnabled()` is the thin production adapter over
 * `process.env`; it re-reads on every call (no module-level cache), so a value
 * that appears or disappears is observed immediately.
 */

/** Which kind of evidence decided the reading. */
export type SharedInstanceModeSource = 'default' | 'env';

/** The resolved mode and the branch that decided it. */
export type SharedInstanceMode = {
  enabled: boolean;
  source: SharedInstanceModeSource;
};

/** The only value that selects the one-release single-user escape hatch. */
const DISABLING_VALUES: ReadonlySet<string> = new Set(['0', 'false']);

/**
 * Resolves shared-instance mode from an explicit environment record.
 *
 * This function NEVER reads `process.env` itself: passing an empty record must
 * answer the shipped default (multi-user) even when the process environment says
 * otherwise. Only an explicit `0` / `false` selects single-user; an explicit
 * `1` / `true` selects multi-user; anything else (unset, blank, unknown text) is
 * the multi-user default.
 */
export function resolveSharedInstanceMode(
  env: Readonly<Record<string, string | undefined>>,
): SharedInstanceMode {
  const rawValue = env.SHARED_INSTANCE;
  const value = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';

  if (DISABLING_VALUES.has(value)) {
    return { enabled: false, source: 'env' };
  }

  if (value === '1' || value === 'true') {
    return { enabled: true, source: 'env' };
  }

  return { enabled: true, source: 'default' };
}

/**
 * Whether this process is running in shared-instance mode.
 *
 * The production call-site convenience; the pure resolver above remains the
 * tested decision. Reads `process.env` on every call so there is no sticky
 * module state.
 */
export function isSharedInstanceEnabled(): boolean {
  return resolveSharedInstanceMode(process.env).enabled;
}
