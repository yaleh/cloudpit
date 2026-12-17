import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb, userDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/services/sessions/sessions.service.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import {
  installChatRunRegistryPort,
  type ChatRunRegistryPort,
} from '@/shared/ports/chat-run-registry.port.js';
import type { IProviderHostDriver } from '@/shared/interfaces.js';
import type { ProcessHost } from '@/shared/types.js';

const PROJECT_PATH = '/workspace/bulk-session-maintenance';
const OLD = '2024-01-01 00:00:00';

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

/**
 * A passive host driver: it starts and binds without spawning anything, which
 * is exactly enough for a real `sessionHostManager.openHost` to publish a live
 * binding. The same stand-in `live-host-for-session.test.ts` uses, so the
 * "live host" arm here reads the manager's real binding table rather than a
 * fixture's opinion of it.
 */
function createPassiveDriver(): IProviderHostDriver {
  return {
    multiplexedHost: false,
    async startHost(host: ProcessHost): Promise<ProcessHost> {
      return host;
    },
    async bind(): Promise<void> {},
    async submit(): Promise<void> {},
    async interrupt(): Promise<boolean> {
      return false;
    },
    async reconfigure(): Promise<'live' | 'next-turn'> {
      return 'live';
    },
    async unbind(): Promise<void> {},
    async closeHost(): Promise<void> {},
  };
}

test('AC1-AC3/AC6: dead resident is actionable; a live resident is released and deleted; running is skipped', async () => {
  const DEAD_RESIDENT = 'bulk-dead-resident';
  const LIVE_RESIDENT = 'bulk-live-resident';
  const RUNNING = 'bulk-running';
  await withIsolatedDatabase(async () => {
    const processing = new Set<string>([RUNNING]);
    installChatRunRegistryPort({
      ...idleRegistry,
      isProcessing: (sessionId: string) => processing.has(sessionId),
    });
    let liveHost: ProcessHost | null = null;
    try {
      for (const sessionId of [DEAD_RESIDENT, LIVE_RESIDENT, RUNNING]) {
        sessionsDb.createSession(sessionId, 'claude', PROJECT_PATH, '', OLD, OLD);
      }
      // Both resident rows carry the stored preference; only one has a process.
      sessionsDb.setSessionLifecycleMode(DEAD_RESIDENT, 'resident');
      sessionsDb.setSessionLifecycleMode(LIVE_RESIDENT, 'resident');
      liveHost = await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'resident',
        appSessionId: LIVE_RESIDENT,
        driver: createPassiveDriver(),
      });

      // AC3: the selection reports the same live pair the action observes; the
      // dead resident is NOT live even though its stored mode is resident.
      const selection = sessionsService.createSessionSelection({ untitled: true, olderThanDays: 30 });
      assert.equal(selection.count, 3, 'the whole facet is frozen, protected rows included');
      assert.deepEqual(selection.protected, { running: 1, liveHost: 1 });

      // AC1/AC2: the dead resident and the live resident are both disposed; the
      // live host is released first (the one policy both entry points share),
      // and only the owed run is skipped.
      const result = await sessionsService.bulkMaintainSessions({
        selectionToken: selection.selectionToken,
        action: 'delete',
      });

      assert.equal(result.completed, 2);
      assert.equal(result.skipped, 1);
      assert.deepEqual(result.skippedByReason, { running: 1, hostCloseFailed: 0, notFound: 0, notOwner: 0 });
      assert.deepEqual(
        result.results.map((entry) => [entry.sessionId, entry.action, entry.reason ?? '']).sort(),
        [
          [DEAD_RESIDENT, 'deleted', ''],
          [LIVE_RESIDENT, 'deleted', ''],
          [RUNNING, 'skipped', 'running'],
        ],
      );
      assert.equal(sessionsDb.getSessionById(DEAD_RESIDENT), null, 'a dead resident row must be deleted');
      assert.equal(sessionsDb.getSessionById(LIVE_RESIDENT), null, 'a live resident row is released, then deleted');
      assert.equal(sessionHostManager.liveHostForSession(LIVE_RESIDENT), null, 'its host was released');
      assert.ok(sessionsDb.getSessionById(RUNNING), 'a running row must survive the action');

      // AC6 positive control: the refusal came from the live RUN, not the
      // stored `resident` preference. End the run and the same row deletes.
      processing.delete(RUNNING);
      const afterRun = await sessionsService.bulkMaintainSessions({
        sessionIds: [RUNNING],
        action: 'delete',
      });
      assert.equal(afterRun.completed, 1, 'ending the run makes the row deletable');
      assert.deepEqual(afterRun.skippedByReason, { running: 0, hostCloseFailed: 0, notFound: 0, notOwner: 0 });
      assert.equal(sessionsDb.getSessionById(RUNNING), null);
    } finally {
      if (liveHost) sessionHostManager.closeHost(liveHost.hostId, 'user');
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('AC2: notFound and notOwner are counted, not just reported as a bare skip', async () => {
  await withIsolatedDatabase(async () => {
    try {
      // sessions.user_id is a foreign key, so the owner row must exist.
      const owner = userDb.createUser('bulk-owner', 'hash');
      const ownerId = Number(owner.id);
      sessionsDb.createSession('bulk-foreign-owner', 'claude', PROJECT_PATH, '', OLD, OLD, null, 'derived', ownerId);

      const result = await sessionsService.bulkMaintainSessions(
        { sessionIds: ['bulk-never-existed', 'bulk-foreign-owner'], action: 'archive' },
        ownerId + 1,
      );

      assert.equal(result.completed, 0);
      assert.equal(result.skipped, 2);
      assert.deepEqual(result.skippedByReason, { running: 0, hostCloseFailed: 0, notFound: 1, notOwner: 1 });
      assert.deepEqual(
        result.results.map((entry) => [entry.sessionId, entry.reason ?? '']).sort(),
        [
          ['bulk-foreign-owner', 'not-owner'],
          ['bulk-never-existed', 'session-not-found'],
        ],
      );
      // The foreign row is untouched.
      assert.ok(sessionsDb.getSessionById('bulk-foreign-owner'));
    } finally {
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('explicit id list: the delete path removes the transcript and every superseded one', async () => {
  await withIsolatedDatabase(async () => {
    try {
      // Both arms of the delete path, including a superseded transcript.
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
        assert.deepEqual(deleted.skippedByReason, { running: 0, hostCloseFailed: 0, notFound: 0, notOwner: 0 });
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
