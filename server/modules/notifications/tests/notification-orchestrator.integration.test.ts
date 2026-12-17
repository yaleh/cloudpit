import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  closeConnection,
  initializeDatabase,
  sessionsDb,
} from '@/modules/database/index.js';

import {
  buildNotificationPayload,
} from '../services/notification-orchestrator.service.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'notification-orchestrator-'));
  const databasePath = path.join(temporaryDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

test('notification payload uses the app session id for a provider session id', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-session-1', 'claude', '/workspace/demo');
    sessionsDb.assignProviderSessionId('app-session-1', 'claude-native-1');

    const payload = buildNotificationPayload({
      provider: 'claude',
      sessionId: 'claude-native-1',
      kind: 'stop',
      code: 'run.stopped',
      meta: { stopReason: 'completed' },
    });

    assert.equal(payload.data.sessionId, 'app-session-1');
    assert.match(payload.data.tag, /app-session-1/);
  });
});

test('importing the notifications barrel does not open the database connection', async () => {
  // Regression for the module-level `getConnection()` in vapid-keys.service.ts:
  // the import used to open the shared connection at module-evaluation time and
  // freeze DATABASE_PATH at whatever it was then. The probe runs in a real
  // subprocess because this process has already opened a connection of its own,
  // so only a fresh process can observe what the import did.
  const repositoryRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'vapid-lazy-connection-'));
  const databasePathBeforeImport = path.join(temporaryDirectory, 'before-import.db');
  const databasePathAfterImport = path.join(temporaryDirectory, 'after-import.db');

  // The probe's second `DATABASE_PATH` must ALREADY exist. `getConnection()` runs the one-time
  // legacy migration when its target is absent and `<root>/database/auth.db` is present, and that
  // migration prints `Migrated legacy database …` to stdout — which this criterion would read as
  // the probe's only line and fail, even though nothing imported a connection early. That legacy
  // file is an ordinary worktree artifact once any earlier suite run resolved the legacy path, so
  // the criterion must not depend on its absence. An empty file is a valid empty SQLite database,
  // and `migrateLegacyDatabase` returns early when the target exists (keeps the assertion below —
  // that importing the barrel creates NO file — unchanged).
  writeFileSync(databasePathAfterImport, '');

  const probeSource = [
    "process.env.DATABASE_PATH = process.env.PROBE_DATABASE_PATH_BEFORE_IMPORT;",
    "await import('@/modules/notifications/index.js');",
    "process.env.DATABASE_PATH = process.env.PROBE_DATABASE_PATH_AFTER_IMPORT;",
    "const { getConnection } = await import('@/modules/database/core/index.js');",
    'console.log(getConnection().name);',
  ].join('\n');

  try {
    const stdout = execFileSync(process.execPath, ['--import', 'tsx', '-e', probeSource], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: path.join(repositoryRoot, 'server/tsconfig.json'),
        PROBE_DATABASE_PATH_BEFORE_IMPORT: databasePathBeforeImport,
        PROBE_DATABASE_PATH_AFTER_IMPORT: databasePathAfterImport,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    assert.equal(stdout.trim(), databasePathAfterImport);
    assert.equal(
      existsSync(databasePathBeforeImport),
      false,
      'importing the notifications barrel must not create the pre-import database file'
    );
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
