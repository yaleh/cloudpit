import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/services/sessions/sessions.service.js';
import {
  installChatRunRegistryPort,
  type ChatRunRegistryPort,
} from '@/shared/ports/chat-run-registry.port.js';

const PROJECT_PATH = '/workspace/bulk-session-maintenance';
const OLD = '2024-01-01 00:00:00';
const NOW = new Date().toISOString();

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'bulk-session-maintenance-'));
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

const idleRegistry: ChatRunRegistryPort = {
  getRun: () => undefined,
  isProcessing: () => false,
  listRunningRuns: () => [],
  getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
  getRunBootId: () => null,
};

test('AC5: selection token covers the whole facet; running/resident skipped; explicit ids supported', async () => {
  await withIsolatedDatabase(async () => {
    installChatRunRegistryPort({
      ...idleRegistry,
      isProcessing: (sessionId: string) => sessionId === 'bulk-running-untitled',
    });
    try {
      sessionsDb.createSession('bulk-old-untitled', 'claude', PROJECT_PATH, '', OLD, OLD);
      sessionsDb.createSession('bulk-recent-untitled', 'claude', PROJECT_PATH, '', NOW, NOW);
      sessionsDb.createSession('bulk-named', 'claude', PROJECT_PATH, 'Real name', OLD, OLD);
      sessionsDb.createSession('bulk-running-untitled', 'claude', PROJECT_PATH, '', OLD, OLD);
      sessionsDb.createSession('bulk-resident-untitled', 'claude', PROJECT_PATH, '', OLD, OLD);
      sessionsDb.setSessionLifecycleMode('bulk-resident-untitled', 'resident');

      const selection = sessionsService.createSessionSelection({ untitled: true, olderThanDays: 30 });
      assert.equal(selection.count, 3, 'old untitled rows, including the ones bulk will skip');

      const result = await sessionsService.bulkMaintainSessions({
        selectionToken: selection.selectionToken,
        action: 'archive',
      });

      assert.equal(result.completed, 1);
      assert.equal(result.skipped, 2);
      assert.deepEqual(
        result.results.map((entry) => [entry.sessionId, entry.action, entry.reason ?? '']).sort(),
        [
          ['bulk-old-untitled', 'archived', ''],
          ['bulk-resident-untitled', 'skipped', 'resident'],
          ['bulk-running-untitled', 'skipped', 'running'],
        ],
      );
      assert.equal(sessionsDb.getSessionById('bulk-old-untitled')?.isArchived, 1);
      assert.equal(sessionsDb.getSessionById('bulk-running-untitled')?.isArchived, 0);
      assert.equal(sessionsDb.getSessionById('bulk-resident-untitled')?.isArchived, 0);

      // Explicit id list: both arms of the delete path, including a superseded transcript.
      const fixtureDirectory = await mkdtemp(path.join(tmpdir(), 'bulk-session-files-'));
      try {
        const transcript = path.join(fixtureDirectory, 'delete.jsonl');
        await writeFile(transcript, 'live');
        const superseded = path.join(fixtureDirectory, 'delete-old.jsonl');
        await writeFile(superseded, 'old');
        sessionsDb.createSession('bulk-delete', 'claude', '/workspace/bulk-delete-project', 'name', OLD, OLD, transcript);
        sessionsDb.markProviderSessionSuperseded({
          providerSessionId: 'bulk-delete-old',
          provider: 'claude',
          sessionId: 'bulk-delete',
          jsonlPath: superseded,
        });

        const deleted = await sessionsService.bulkMaintainSessions({
          sessionIds: ['bulk-delete'],
          action: 'delete',
        });
        assert.equal(deleted.completed, 1);
        assert.equal(deleted.results[0].action, 'deleted');
        assert.equal(sessionsDb.getSessionById('bulk-delete'), null);
        await assert.rejects(access(transcript));
        await assert.rejects(access(superseded));
      } finally {
        await rm(fixtureDirectory, { recursive: true, force: true });
      }
    } finally {
      installChatRunRegistryPort(idleRegistry);
    }
  });
});
