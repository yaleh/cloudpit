/**
 * The shared-instance switch.
 *
 * Cloudpit ships as a single-user install: one account, no roles, no CSRF and no
 * extra cookie. GOAL-067's shared-instance gate (the Principal/role/CSRF work in
 * MU-02..MU-11) must stay OPT-IN, so this module is the one place that decides
 * whether the mode is on. The decision is deliberately fail-closed and
 * explicit-only: unset, empty, `0`, `false`, and any unknown value all resolve
 * DISABLED, and only `1` / `true` (trimmed, case-insensitive) enables it.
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

/** The only values that opt in. Everything else, including unknown text, is off. */
const ENABLING_VALUES: ReadonlySet<string> = new Set(['1', 'true']);

/**
 * Resolves shared-instance mode from an explicit environment record.
 *
 * This function NEVER reads `process.env` itself: passing an empty record must
 * answer the shipped default even when the process environment says otherwise.
 */
export function resolveSharedInstanceMode(
  env: Readonly<Record<string, string | undefined>>,
): SharedInstanceMode {
  const rawValue = env.SHARED_INSTANCE;
  if (typeof rawValue !== 'string') {
    return { enabled: false, source: 'default' };
  }

  if (!ENABLING_VALUES.has(rawValue.trim().toLowerCase())) {
    return { enabled: false, source: 'default' };
  }

  return { enabled: true, source: 'env' };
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
