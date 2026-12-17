import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  providerModelsDb,
  sessionsDb,
} from '@/modules/database/index.js';
import { runMigrations } from '@/modules/database/migrations.js';

/**
 * A throwaway auth.db with the connection open. `run` receives the live handle
 * so a criterion can seed an old-shaped table before migrations run.
 */
async function withTempDatabase(
  prefix: string,
  run: (db: ReturnType<typeof getConnection>) => void | Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), prefix));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await writeFile(databasePath, '');

  try {
    await run(getConnection());
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const providerModelColumns = (db: ReturnType<typeof getConnection>): string[] => (
  db.prepare('PRAGMA table_info(provider_models)').all() as Array<{ name: string }>
).map((column) => column.name);

const readRawEffort = (
  db: ReturnType<typeof getConnection>,
  recordId: number,
): { effort_values: string | null; effort_default: string | null } | undefined => (
  db.prepare('SELECT effort_values, effort_default FROM provider_models WHERE id = ?')
    .get(recordId) as { effort_values: string | null; effort_default: string | null } | undefined
);

test('provider model repository stores custom rows only and maintains session references', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-model-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await writeFile(databasePath, '');
  await initializeDatabase();

  try {
    const columns = getConnection().prepare('PRAGMA table_info(provider_models)').all() as Array<{
      name: string;
    }>;
    assert.deepEqual(columns.map((column) => column.name), [
      'id',
      'provider',
      'model_id',
      'model_name',
      'sort_order',
      'config_json',
      'effort_values',
      'effort_default',
      'created_at',
      'updated_at',
    ]);
    assert.deepEqual(providerModelsDb.listCustomProviderModels('codex'), []);

    const custom = providerModelsDb.createCustomProviderModel('codex', {
      model: 'Private Gateway Model',
      id: 'gateway/model-v1',
    });
    assert.equal(custom.modelId, 'gateway/model-v1');
    assert.equal(
      providerModelsDb.findCustomProviderModelByModelId('codex', 'gateway/model-v1')?.recordId,
      custom.recordId,
    );

    const db = getConnection();
    db.prepare(`
      INSERT INTO projects (project_id, project_path)
      VALUES ('project-1', '/tmp/project-1')
    `).run();
    db.prepare(`
      INSERT INTO sessions (session_id, provider, project_path, model, effort)
      VALUES ('session-1', 'codex', '/tmp/project-1', 'gateway/model-v1', 'high')
    `).run();

    const updated = providerModelsDb.updateCustomProviderModel('codex', custom.recordId, {
      model: 'Private Gateway Model 2',
      id: 'gateway/model-v2',
    });
    assert.equal(updated?.modelId, 'gateway/model-v2');
    assert.equal(sessionsDb.getSessionById('session-1')?.model, 'gateway/model-v2');
    // A rename keeps the same underlying model, so its effort stays applicable.
    assert.equal(sessionsDb.getSessionById('session-1')?.effort, 'high');

    const removed = providerModelsDb.deleteCustomProviderModel(
      'codex',
      custom.recordId,
      'gpt-default',
    );
    assert.equal(removed?.modelId, 'gateway/model-v2');
    assert.equal(sessionsDb.getSessionById('session-1')?.model, 'gpt-default');
    // The effort belonged to the deleted model and must not survive onto the
    // fallback, which has its own default.
    assert.equal(sessionsDb.getSessionById('session-1')?.effort, null);
    assert.equal(providerModelsDb.getCustomProviderModel('codex', custom.recordId), null);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test('the effort columns arrive on an upgraded install exactly once, and legacy rows read NULL', async () => {
  await withTempDatabase('provider-model-effort-migration-', async (db) => {
    // The pre-effort, pre-agy shape: the agy migration rebuilds this table from
    // an explicit column list, so the effort columns must be added AFTER it or
    // the rebuild drops them again (see addProviderModelEffortColumns).
    db.exec(`
      CREATE TABLE provider_models (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL CHECK (provider IN ('claude', 'cursor', 'codex', 'opencode')),
        model_id TEXT NOT NULL,
        model_name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        config_json TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(provider, model_id)
      )
    `);
    db.prepare(`
      INSERT INTO provider_models (provider, model_id, model_name, sort_order, config_json)
      VALUES ('claude', 'legacy-model', 'Legacy Model', 0, NULL)
    `).run();

    await initializeDatabase();

    const upgradedColumns = providerModelColumns(db);
    assert.deepEqual(
      upgradedColumns.filter((name) => name.startsWith('effort_')).sort(),
      ['effort_default', 'effort_values'],
      'a fresh schema and an upgraded one both end with the two effort columns',
    );
    // The old row survives the agy rebuild and declares no effort: NULL is the
    // "no declaration" reading, not an empty declaration.
    const legacy = providerModelsDb.findCustomProviderModelByModelId('claude', 'legacy-model');
    assert.equal(legacy?.modelId, 'legacy-model');
    assert.equal(legacy?.effort, null);
    assert.deepEqual(readRawEffort(db, legacy!.recordId), {
      effort_values: null,
      effort_default: null,
    });

    // Idempotent: the column guard reads PRAGMA table_info, so a second and
    // third run neither duplicate columns nor disturb the row.
    const columnCount = upgradedColumns.length;
    runMigrations(db);
    runMigrations(db);
    assert.equal(providerModelColumns(db).length, columnCount, 'a repeated migration adds no column');
    assert.equal(
      providerModelsDb.findCustomProviderModelByModelId('claude', 'legacy-model')?.effort,
      null,
    );
  });
});

test('effort JSON round-trips, an omitted update preserves it, null clears it, and a malformed row reads NULL', async () => {
  await withTempDatabase('provider-model-effort-codec-', async (db) => {
    await initializeDatabase();

    const plain = providerModelsDb.createCustomProviderModel('claude', {
      model: 'Plain Model',
      id: 'plain-model',
    });
    assert.equal(plain.effort, null);
    assert.deepEqual(readRawEffort(db, plain.recordId), {
      effort_values: null,
      effort_default: null,
    });

    const declared = providerModelsDb.createCustomProviderModel('claude', {
      model: 'Declared Model',
      id: 'declared-model',
      effort: { values: ['low', 'medium', 'high'], default: 'medium' },
    });
    assert.deepEqual(declared.effort, {
      values: ['low', 'medium', 'high'],
      default: 'medium',
    });
    // The columns hold the JSON encoding of the value list plus the default.
    assert.deepEqual(readRawEffort(db, declared.recordId), {
      effort_values: '["low","medium","high"]',
      effort_default: 'medium',
    });
    // Both read paths decode it back to the same declaration.
    assert.deepEqual(
      providerModelsDb.getCustomProviderModel('claude', declared.recordId)?.effort,
      declared.effort,
    );
    assert.deepEqual(
      providerModelsDb.findCustomProviderModelByModelId('claude', 'declared-model')?.effort,
      declared.effort,
    );

    // Omitted (undefined) keeps the stored declaration; that is what lets an
    // edit that never touched the effort field leave it alone.
    const renamed = providerModelsDb.updateCustomProviderModel('claude', declared.recordId, {
      model: 'Declared Model 2',
      id: 'declared-model',
    });
    assert.deepEqual(renamed?.effort, declared.effort);
    assert.deepEqual(readRawEffort(db, declared.recordId), {
      effort_values: '["low","medium","high"]',
      effort_default: 'medium',
    });

    // A replacement declaration without a default clears `effort_default` but
    // keeps the values.
    const replaced = providerModelsDb.updateCustomProviderModel('claude', declared.recordId, {
      model: 'Declared Model 2',
      id: 'declared-model',
      effort: { values: ['low'] },
    });
    assert.deepEqual(replaced?.effort, { values: ['low'] });
    assert.deepEqual(readRawEffort(db, declared.recordId), {
      effort_values: '["low"]',
      effort_default: null,
    });

    // `null` clears the whole declaration.
    const cleared = providerModelsDb.updateCustomProviderModel('claude', declared.recordId, {
      model: 'Declared Model 2',
      id: 'declared-model',
      effort: null,
    });
    assert.equal(cleared?.effort, null);

    // One bad row must not take the catalog down: every malformed shape the
    // decoder guards reads as "no declaration" instead of throwing.
    for (const malformed of ['{not json', '{}', '[1,2]', '[]']) {
      db.prepare('UPDATE provider_models SET effort_values = ?, effort_default = ? WHERE id = ?')
        .run(malformed, 'medium', declared.recordId);
      assert.equal(
        providerModelsDb.findCustomProviderModelByModelId('claude', 'declared-model')?.effort,
        null,
        `malformed effort_values ${JSON.stringify(malformed)} must read as no declaration`,
      );
    }

    // Delete hands the removed row back with whatever it declared, so the
    // caller can report what was removed.
    const doomed = providerModelsDb.createCustomProviderModel('claude', {
      model: 'Doomed Model',
      id: 'doomed-model',
      effort: { values: ['xhigh'] },
    });
    const removed = providerModelsDb.deleteCustomProviderModel('claude', doomed.recordId, 'fallback');
    assert.deepEqual(removed?.effort, { values: ['xhigh'] });
  });
});

test('migrations create the provider model index on an install that lacks it', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-model-index-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await writeFile(databasePath, '');
  await initializeDatabase();

  try {
    const db = getConnection();
    // Upgraded installs reach runMigrations with provider_models present but no
    // index, so the CREATE INDEX statement is compiled against the real table
    // instead of short-circuiting on the existing index name.
    db.exec('DROP INDEX IF EXISTS idx_provider_models_provider_order');

    runMigrations(db);

    const indexedColumns = (db
      .prepare('PRAGMA index_info(idx_provider_models_provider_order)')
      .all() as Array<{ name: string }>)
      .map((column) => column.name);
    assert.deepEqual(indexedColumns, ['provider', 'sort_order', 'id']);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
