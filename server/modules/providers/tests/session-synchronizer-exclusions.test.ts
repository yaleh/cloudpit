import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionSynchronizerService } from '@/modules/providers/services/sessions/session-synchronizer.service.js';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-exclusions-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Replaces the provider registry's scan with one that indexes the given paths as sessions. */
function stubScan(projectPaths: string[]): () => void {
  const original = providerRegistry.listProviders;
  providerRegistry.listProviders = (() => [{
    id: 'claude',
    sessionSynchronizer: {
      async synchronize() {
        projectPaths.forEach((projectPath, index) => {
          sessionsDb.createSession(
            `exclusion-${index}`,
            'claude',
            projectPath,
            'name',
            '2024-01-01 00:00:00',
            '2024-01-01 00:00:00',
          );
        });
        return projectPaths.length;
      },
      async synchronizeFile() {
        return null;
      },
    },
  }]) as unknown as typeof providerRegistry.listProviders;
  return () => {
    providerRegistry.listProviders = original;
  };
}

test('AC9: the default configuration indexes no /tmp or /var/tmp project; opt-out indexes them', async () => {
  await withIsolatedDatabase(async () => {
    const previousSetting = process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
    const realProject = path.join(process.cwd(), 'session-exclusions-real-project');
    const restore = stubScan(['/tmp/session-exclusions-tmp', '/var/tmp/session-exclusions-var', realProject]);
    try {
      delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
      await sessionSynchronizerService.synchronizeSessions();

      assert.equal(projectsDb.getProjectPath('/tmp/session-exclusions-tmp'), null);
      assert.equal(projectsDb.getProjectPath('/var/tmp/session-exclusions-var'), null);
      assert.equal(sessionsDb.getSessionByProviderSessionId('exclusion-0'), null);
      assert.equal(sessionsDb.getSessionByProviderSessionId('exclusion-1'), null);
      assert.ok(projectsDb.getProjectPath(realProject), 'a real path is still indexed');

      process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';
      await sessionSynchronizerService.synchronizeSessions();
      assert.ok(projectsDb.getProjectPath('/tmp/session-exclusions-tmp'));
      assert.ok(projectsDb.getProjectPath('/var/tmp/session-exclusions-var'));
      assert.ok(sessionsDb.getSessionByProviderSessionId('exclusion-0'));
    } finally {
      restore();
      if (previousSetting === undefined) delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
      else process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = previousSetting;
    }
  });
});
