/**
 * The agy permission-mode declaration, shared by the capability matrix and the
 * resident dispatcher.
 *
 * WHY IT IS A LEAF. The matrix (`services/provider-capabilities.service.ts`)
 * states what the UI may offer; the dispatcher (`agy-turn-settings.ts`) resolves
 * a turn's effective mode. On its first cut the dispatcher imported the matrix
 * directly, which closed `list/agy/host <-> services` (the services package
 * already imports this directory's profile catalog) — a directory SCC the
 * committed cycle budget forbids. A zero-dependency leaf keeps the declaration
 * single-sourced without adding that edge: the matrix and the dispatcher both
 * read it, and neither has to load the other.
 *
 * `bypassPermissions` is app-level: agy has no bypass ACP mode id, so
 * `agyResidentModeId` maps it onto `default`, where the agent asks and the
 * permission broker answers. `acceptEdits` only exempts file edits (measured
 * 1.5.29); `run_command` still asks in every non-bypass mode.
 */
export const AGY_PERMISSION_MODES = [
  'bypassPermissions',
  'acceptEdits',
  'default',
  'plan',
] as const;

/** The resident default: nobody is guaranteed to answer a resident card. */
export const AGY_DEFAULT_PERMISSION_MODE = 'bypassPermissions';
