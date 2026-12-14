/**
 * Database connection management.
 *
 * Owns the single SQLite connection used across all repositories.
 * Handles path resolution, directory creation, legacy database migration,
 * and eager app_config bootstrap so the auth middleware can read the
 * JWT secret before the full schema is applied.
 *
 * Consumers should never create their own Database instance — they use
 * `getConnection()` to obtain the shared singleton.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import Database from 'better-sqlite3';

import { readAmbientDatabasePath, readInstalledDatabasePath } from './database-path.js';

// The entry installs the bootstrap's resolved path before this module's composition root
// evaluates; callers that hold the path themselves pass it explicitly. Re-exported from
// the connection module so the database barrel keeps its one import surface.
export { installDatabasePath } from './database-path.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * DDL for the `app_config` table this module creates eagerly on the first
 * connection, because the auth middleware reads the JWT secret before
 * `initializeDatabase()` applies the full schema.
 *
 * It lives here rather than in `modules/database/schema.ts` so this package
 * stays a leaf: importing the parent package back would recreate the
 * `modules/database <-> modules/database/repositories` cycle through this file.
 * `schema.ts` re-exports it, so migrations keep importing it from their
 * existing home and there is still one definition.
 */
export const APP_CONFIG_TABLE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

/**
 * Resolves the database file path from EXPLICIT inputs only — never from an
 * evaluation-time environment read.
 *
 * Priority:
 *   1. A path the caller passes (the composition entry's `databasePath`);
 *   2. the path the server entry installed before the module graph evaluated
 *      (`installDatabasePath`, fed by `server/load-env.ts`'s one resolution);
 *   3. the call-time `DATABASE_PATH` override a test or CLI probe set for a process
 *      that did not run the server bootstrap;
 *   4. the legacy path: server/database/auth.db.
 *
 * This module holds no `process.env` read of its own: the ambient override lives in
 * `./database-path.ts` and is consulted at CALL time, which is what keeps a module
 * that evaluates early from freezing a half-initialized path.
 */
function resolveDatabasePath(databasePath?: string): string {
    return databasePath || readInstalledDatabasePath() || readAmbientDatabasePath() || resolveLegacyDatabasePath();
}

/**
 * Resolves the legacy database path (always inside server/database/).
 * Used for the one-time migration to the new external location.
 */
function resolveLegacyDatabasePath(): string {
  // Four levels up from `modules/database/core/` (and from the compiled
  // `dist-server/server/modules/database/core/`) lands on the same install root
  // the old `modules/database/connection.ts` reached with three: moving the
  // module one directory deeper must not move the legacy database it migrates.
  const installDir = path.resolve(__dirname, '..', '..', '..', '..');
  return path.join(installDir, 'database', 'auth.db');
}

// ---------------------------------------------------------------------------
// Directory & migration helpers
// ---------------------------------------------------------------------------

function ensureDatabaseDirectory(dbPath: string): void {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    console.log('Created database directory:', dir);
  }
}

/**
 * If the database was moved to an external location (e.g. ~/.cloudcli/)
 * but the user still has a legacy auth.db inside the install directory,
 * copy it to the new location as a one-time migration.
 */
function migrateLegacyDatabase(targetPath: string): void {
  const legacyPath = resolveLegacyDatabasePath();

  if (targetPath === legacyPath) return;
  if (fs.existsSync(targetPath)) return;
  if (!fs.existsSync(legacyPath)) return;

  try {
    fs.copyFileSync(legacyPath, targetPath);
    console.log('Migrated legacy database', { from: legacyPath, to: targetPath });


    // copy the write-ahead log and shared memory files (auth.db-wal, auth.db-shm) if they exist, to preserve any uncommitted transactions
    for (const suffix of ['-wal', '-shm']) {
      const src = legacyPath + suffix;
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, targetPath + suffix);
      }
    }
  } catch (err: any) {
    console.error('Could not migrate legacy database', { error: err.message });
  }
}


/**
 * Tightens the database file (and WAL/SHM siblings) to 0600 when wider.
 * POSIX only: Windows has no meaningful chmod mode bits, so it is skipped.
 */
function restrictDatabaseFilePermissions(dbPath: string): void {
  if (process.platform === 'win32') return;
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.statSync(file).mode & 0o077) {
        fs.chmodSync(file, 0o600);
      }
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        console.error('Could not restrict database file permissions', { file, error: err.message });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton connection
// ---------------------------------------------------------------------------

let instance: Database.Database | null = null;

/**
 * How long a connection waits on a held lock before surfacing `SQLITE_BUSY`.
 *
 * The server, the CLI and the asset-migration command all open this same file.
 * SQLite's default of 0 makes every concurrent read/write pair fail instantly
 * with `database is locked`, so the connection must opt into waiting.
 */
const DATABASE_BUSY_TIMEOUT_MS = 5000;

/**
 * Returns the shared database connection, creating it on first call.
 *
 * The first invocation:
 *   1. Resolves the target database path
 *   2. Ensures the parent directory exists
 *   3. Migrates from the legacy install-directory path if needed
 *   4. Opens the SQLite connection
 *   5. Eagerly creates the app_config table (auth reads JWT secret at import time)
 *   6. Logs the database location
 */
export function getConnection(databasePath?: string): Database.Database {
  if (instance) return instance;

  const dbPath = resolveDatabasePath(databasePath);

  ensureDatabaseDirectory(dbPath);
  migrateLegacyDatabase(dbPath);

  // Create the file 0600 up front so it is never briefly world-readable, then
  // tighten a pre-existing wider file (secrets live in provider_models).
  if (!fs.existsSync(dbPath) && process.platform !== 'win32') {
    fs.closeSync(fs.openSync(dbPath, 'a', 0o600));
  }
  instance = new Database(dbPath);

  // Concurrent access protection. The default rollback journal makes a writer
  // take an exclusive lock, so readers block writers and vice versa; WAL lets
  // readers run during a write. A non-zero busy_timeout makes a writer wait for
  // a held lock instead of failing immediately with `database is locked`, and
  // NORMAL is the durability/throughput pairing the WAL documentation advises.
  instance.pragma('journal_mode = WAL');
  instance.pragma(`busy_timeout = ${DATABASE_BUSY_TIMEOUT_MS}`);
  instance.pragma('synchronous = NORMAL');

  // app_config must exist immediately — the auth middleware reads
  // the JWT secret at module-load time, before initializeDatabase() runs.
  instance.exec(APP_CONFIG_TABLE_SCHEMA_SQL);

  // Read the journal mode back from the live connection: WAL can silently fall
  // back to the rollback journal (e.g. on a filesystem without shared memory),
  // and the startup log is the one place that degradation is visible. Write it to
  // stderr: callers that import this module under a subprocess and parse stdout as
  // JSON must not receive a diagnostic line mixed into their payload.
  const activeJournalMode = instance.pragma('journal_mode', { simple: true });
  console.error('Database journal mode:', activeJournalMode);

  // Tighten the main file and the WAL/SHM sidecars the pragmas above create.
  restrictDatabaseFilePermissions(dbPath);

  return instance;
}

/**
 * Returns the resolved database file path without opening a connection.
 * Useful for diagnostics, CLI status commands and the bootstrap criterion.
 *
 * `databasePath` is the explicit input when the caller already holds one; omitting it
 * reads the entry-installed path, then the call-time test/CLI override.
 */
export function getDatabasePath(databasePath?: string): string {
  return resolveDatabasePath(databasePath);
}

/**
 * Closes the database connection and clears the singleton.
 * Primarily used for graceful shutdown or testing.
 */
export function closeConnection(): void {
  if (instance) {
    instance.close();
    instance = null;
    console.log('Database connection closed');
  }
}
