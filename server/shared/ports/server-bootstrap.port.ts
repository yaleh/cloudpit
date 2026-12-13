/**
 * The resolved server bootstrap, installed by the entry's FIRST import and read by
 * the composition root.
 *
 * WHY A PORT. `server/load-env.ts` is a side-effect module: it reads `.env`, resolves the
 * data root and installs `process.env.DATABASE_PATH`. The composition root
 * (`server/main.ts`) must not read the environment itself — a module-scope
 * `process.env.DATABASE_PATH` is exactly the ambient read that let the 2026-12-13 boot
 * open the legacy `dist-server/database/auth.db` before the bootstrap ran. The resolved
 * values therefore travel through this port: the ENTRY evaluates the bootstrap and then
 * dynamically imports the composition root, so the port is installed before any of the
 * root's static imports are evaluated.
 *
 * FAIL-CLOSED. `readServerBootstrap()` throws when nothing installed it. A graph that
 * evaluates `server/main.ts` without the entry's first import is a build/import-order
 * defect, and it must fail loudly rather than fall back to a legacy path.
 *
 * The port is a leaf: it imports nothing (no `server/modules/**`, no node builtins), so
 * both the bootstrap and the composition root may import it without creating a cycle.
 */

/** The values the bootstrap resolves once, before the composition graph evaluates. */
export interface ServerBootstrap {
  /** The one database file for this process (`<data root>/auth.db` unless the operator set one). */
  readonly databasePath: string;
  /** The HTTP listener port. */
  readonly serverPort: number;
  /** The listener bind address. */
  readonly host: string;
  /** The Vite dev-server port used by the dev-mode banner and the OAuth redirect. */
  readonly vitePort: string;
  /**
   * The cockpit feedback overlay file, resolved from the SAME data-root reading as the
   * database. Passed as an input so the cockpit wiring does not import the bootstrap
   * module back (that import made the bootstrap evaluate transitively, weakening the
   * entry's ordering guarantee).
   */
  readonly cockpitCardFeedbackPath: string;
}

/**
 * The installed bootstrap. A `const` holder rather than a module-level `let`: the
 * architecture ratchet counts reassignable module state, and this is a write-once
 * installation, not a mutable singleton.
 */
const state: { bootstrap: ServerBootstrap | null } = { bootstrap: null };

/** Installs the one bootstrap for this process. Called by `server/load-env.ts`. */
export function installServerBootstrap(bootstrap: ServerBootstrap): void {
  state.bootstrap = bootstrap;
}

/**
 * Returns the bootstrap the entry installed, or throws when the entry did not run it
 * first. The throw is the ordering invariant made observable.
 */
export function readServerBootstrap(): ServerBootstrap {
  if (state.bootstrap === null) {
    throw new Error(
      'server bootstrap has not run: the entry must evaluate ./load-env.js before ./main.js',
    );
  }
  return state.bootstrap;
}
