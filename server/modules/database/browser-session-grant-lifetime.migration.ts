/**
 * Widening migration for the remembered-browser lifetime
 * (gap-shared-instance-device-flow-remembered-browser).
 *
 * `CREATE TABLE IF NOT EXISTS` shapes a fresh table only and leaves an existing
 * one alone, so an install created before this task keeps the old column set
 * until a guarded `ALTER TABLE` adds the tail. Two columns are needed:
 *
 *   · `shared_instance_browser_session_grants.session_ttl_ms` — the lifetime the
 *     approving principal chose for the ordinary cookie the exchange mints. The
 *     900000 default is the fifteen-minute standard tier that every pre-existing
 *     grant already had, so old unused grants keep their exact meaning;
 *   · `shared_instance_browser_session_device_requests.remembered` — the
 *     explicit consent recorded at decision time; 0 is the unchecked default.
 *
 * The guard reads the live `PRAGMA table_info`, which makes a second run a no-op
 * rather than a duplicate-column error, and each table is skipped when it does
 * not exist yet. This lives in its own module because `migrations.ts` and
 * `schema.ts` are grandfathered line-budget files whose pinned totals may only
 * fall; `init-db.ts` calls it on the one initialization path.
 */
import type { Database } from 'better-sqlite3';

type ColumnAddition = readonly [name: string, ddl: string];

const WIDENINGS: ReadonlyArray<readonly [table: string, columns: readonly ColumnAddition[]]> = [
  [
    'shared_instance_browser_session_grants',
    [['session_ttl_ms', 'INTEGER NOT NULL DEFAULT 900000']],
  ],
  [
    'shared_instance_browser_session_device_requests',
    [['remembered', 'INTEGER NOT NULL DEFAULT 0']],
  ],
];

const tableExists = (db: Database, tableName: string): boolean =>
  Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName),
  );

const columnNames = (db: Database, tableName: string): Set<string> =>
  new Set(
    (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );

export function migrateSharedInstanceBrowserSessionLifetime(db: Database): void {
  for (const [table, columns] of WIDENINGS) {
    if (!tableExists(db, table)) continue;
    const existing = columnNames(db, table);
    for (const [name, ddl] of columns) {
      if (existing.has(name)) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
    }
  }
}
