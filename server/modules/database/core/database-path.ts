/**
 * The database file path's two OUT-OF-BAND sources, kept out of the connection module.
 *
 * `server/modules/database/core/index.ts` owns the connection and the path resolution
 * order, but it never reads the environment: the server entry installs the bootstrap's
 * resolved path with {@link installDatabasePath} before the composition graph evaluates,
 * so a module can no longer observe a half-initialized `process.env.DATABASE_PATH`.
 *
 * This leaf carries the two callers that do not run the server bootstrap:
 *
 *  - {@link installDatabasePath} — the ENTRY's explicit installation (also used by
 *    `createDatabaseModule({ databasePath })`).
 *  - {@link readAmbientDatabasePath} — the test suite and the CLI probes select a
 *    throwaway file with `DATABASE_PATH`. That is a call-time override for a process
 *    that did not run the server bootstrap, not an evaluation-time read.
 *
 * Keeping the literal here (rather than in `core/index.ts`) is deliberate: the
 * connection module stays free of `process.env` entirely, and only the composition
 * entry points that genuinely accept an override name the variable.
 */

/** The explicit path installed by the entry, write-once per process. */
const state: { installed: string | null } = { installed: null };

/** Installs the one database path for this process. */
export function installDatabasePath(databasePath: string): void {
  state.installed = databasePath;
}

/** The path installed by {@link installDatabasePath}, or `null` when none was installed. */
export function readInstalledDatabasePath(): string | null {
  return state.installed;
}

/**
 * The call-time `DATABASE_PATH` override for processes that did not run the server
 * bootstrap (the test suite, CLI probes). An empty value is treated as absent.
 */
export function readAmbientDatabasePath(): string | null {
  const value = process.env['DATABASE_PATH'];
  return value === undefined || value.trim() === '' ? null : value;
}
