/**
 * Criterion for the session disposal coordinator (AC-509).
 *
 * The subject is one lifecycle policy shared by the single-session and bulk
 * archive/delete entry points. Before it, the single path moved persisted state
 * and published `session.closed` without asking whether a run or a process host
 * still served the conversation, while the bulk path refused both — so one
 * entry point could delete a row out from under a live host.
 *
 * Every arm runs through the production seams: the real `sessionsService`, the
 * real `sessionHostManager` with its real binding table, and the real installed
 * chat-run/event ports. The only stand-ins are the host driver (it starts
 * nothing and can be told to reject a close) and the run registry (a set of
 * session ids that report processing). That is what makes "a turn is in
 * flight", "the host was released", and "the close rejected" readings the
 * criterion produces and observes rather than infers.
 */
import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { ChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';
import type { SessionRunEvent } from '@/shared/ports/session-run-events.port.js';
import type { IProviderHostDriver } from '@/shared/interfaces.js';
import type { HostCloseReason, ProcessHost } from '@/shared/types.js';

// The AC-509 criterion is the literal bare command
// `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts`
// from the repo root: it passes no `--tsconfig`, so tsx resolves `@/` against the
// ROOT tsconfig, whose `"@/*"` maps to `src/*` (the frontend). The server mapping
// lives in `server/tsconfig.json` (`"@/*": ["server/*"]`) and is only picked up by
// the repo suite runner. Registering that config here — before any `@/` value
// import is evaluated — keeps the bare command green without touching either
// tsconfig (extending the root map would silently bind server criteria to the
// frontend's same-named `shared/types.ts`). Type-only imports above are erased by
// the transform and therefore never trigger alias resolution; the value imports
// below are dynamic so they run after `register()`.
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

const { closeConnection, initializeDatabase, sessionsDb } = await import('@/modules/database/index.js');
const { sessionsService } = await import('@/modules/providers/services/sessions/sessions.service.js');
const { sessionHostManager } = await import('@/modules/session-hosts/index.js');
const { installChatRunRegistryPort } = await import('@/shared/ports/chat-run-registry.port.js');
const { installSessionRunEventWriterPort } = await import('@/shared/ports/session-run-events.port.js');

const PROJECT_PATH = '/workspace/session-disposal-coordinator';
const OLD = '2024-01-01 00:00:00';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'session-disposal-'));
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

/** A driver that starts nothing; `closeRejects` makes its process close fail. */
type ObservedClose = {
  reason: HostCloseReason;
  rowPresent: boolean;
  archived: boolean;
  transcriptPresent: boolean;
};

function createDriver(
  sessionId: string,
  options: {
    closeRejects?: boolean;
    transcriptPath?: string | null;
    observe?: (reading: ObservedClose) => void;
  } = {},
): IProviderHostDriver & { closeCalls: number; closeReasons: HostCloseReason[] } {
  const driver = {
    closeCalls: 0,
    closeReasons: [] as HostCloseReason[],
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
    async closeHost(_host: ProcessHost, reason: HostCloseReason): Promise<void> {
      driver.closeCalls += 1;
      driver.closeReasons.push(reason);
      const row = sessionsDb.getSessionById(sessionId);
      const transcriptPresent = options.transcriptPath
        ? await access(options.transcriptPath).then(() => true, () => false)
        : false;
      options.observe?.({
        reason,
        rowPresent: row !== null,
        archived: Boolean(row?.isArchived),
        transcriptPresent,
      });
      if (options.closeRejects) throw new Error('driver refused to close the host');
    },
  };
  return driver;
}

function seed(sessionId: string, transcriptPath: string | null = null): void {
  sessionsDb.createSession(sessionId, 'claude', PROJECT_PATH, '', OLD, OLD, transcriptPath);
}

function assertRefusal(error: unknown, code: string): boolean {
  assert.ok(error instanceof Error);
  assert.equal((error as { code?: string }).code, code, `expected refusal code ${code}`);
  return true;
}

test('idle: single and bulk archive/delete share the one policy and publish one closed event', async () => {
  await withIsolatedDatabase(async () => {
    const events: SessionRunEvent[] = [];
    installChatRunRegistryPort(idleRegistry);
    installSessionRunEventWriterPort({ write: (event) => events.push(event) });
    try {
      for (const id of ['idle-archive-single', 'idle-delete-single', 'idle-archive-bulk', 'idle-delete-bulk']) {
        seed(id);
      }

      const archived = await sessionsService.deleteOrArchiveSessionById('idle-archive-single');
      assert.deepEqual(archived, { sessionId: 'idle-archive-single', action: 'archived', deletedFromDisk: false });
      assert.equal(Boolean(sessionsDb.getSessionById('idle-archive-single')?.isArchived), true);

      const deleted = await sessionsService.deleteOrArchiveSessionById('idle-delete-single', { force: true });
      assert.deepEqual(deleted, { sessionId: 'idle-delete-single', action: 'deleted', deletedFromDisk: false });
      assert.equal(sessionsDb.getSessionById('idle-delete-single'), null);

      const bulkArchive = await sessionsService.bulkMaintainSessions({
        sessionIds: ['idle-archive-bulk'],
        action: 'archive',
      });
      assert.equal(bulkArchive.completed, 1);
      assert.deepEqual(bulkArchive.results, [{ sessionId: 'idle-archive-bulk', action: 'archived' }]);
      assert.equal(Boolean(sessionsDb.getSessionById('idle-archive-bulk')?.isArchived), true);

      const bulkDelete = await sessionsService.bulkMaintainSessions({
        sessionIds: ['idle-delete-bulk'],
        action: 'delete',
      });
      assert.equal(bulkDelete.completed, 1);
      assert.equal(bulkDelete.skipped, 0);
      assert.deepEqual(bulkDelete.skippedByReason, { running: 0, hostCloseFailed: 0, notFound: 0, notOwner: 0 });
      assert.deepEqual(bulkDelete.results, [{ sessionId: 'idle-delete-bulk', action: 'deleted' }]);

      assert.deepEqual(
        events.map((event) => [
          event.kind,
          event.session,
          event.kind === 'session.closed' ? event.reason : null,
        ]),
        [
          ['session.closed', 'idle-archive-single', 'archived'],
          ['session.closed', 'idle-delete-single', 'deleted'],
          ['session.closed', 'idle-archive-bulk', 'archived'],
          ['session.closed', 'idle-delete-bulk', 'deleted'],
        ],
      );
    } finally {
      installSessionRunEventWriterPort(null);
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('active per-run: both entry points refuse an owed run and leave its host untouched', async () => {
  const RUNNING = 'active-per-run';
  await withIsolatedDatabase(async () => {
    installChatRunRegistryPort({ ...idleRegistry, isProcessing: (id: string) => id === RUNNING });
    let host: ProcessHost | null = null;
    try {
      seed(RUNNING);
      host = await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'per-run',
        appSessionId: RUNNING,
        driver: createDriver(RUNNING),
      });

      await assert.rejects(
        () => sessionsService.deleteOrArchiveSessionById(RUNNING, { force: true }),
        (error) => assertRefusal(error, 'SESSION_RUNNING'),
      );
      const bulk = await sessionsService.bulkMaintainSessions({ sessionIds: [RUNNING], action: 'delete' });

      assert.equal(bulk.completed, 0);
      assert.deepEqual(bulk.skippedByReason, { running: 1, hostCloseFailed: 0, notFound: 0, notOwner: 0 });
      assert.deepEqual(bulk.results, [{ sessionId: RUNNING, action: 'skipped', reason: 'running' }]);
      // The run and the host that serves it are both accounted for: the row
      // survives and the host was never released.
      assert.ok(sessionsDb.getSessionById(RUNNING), 'a running row survives both entry points');
      assert.notEqual(sessionHostManager.liveHostForSession(RUNNING), null, 'the live host is not touched');
    } finally {
      if (host) sessionHostManager.closeHost(host.hostId, 'user');
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('resident host: both entry points release the process before the row moves', async () => {
  const SINGLE_DELETE = 'resident-single-delete';
  const BULK_DELETE = 'resident-bulk-delete';
  const SINGLE_ARCHIVE = 'resident-single-archive';
  await withIsolatedDatabase(async () => {
    const observations: ObservedClose[] = [];
    installChatRunRegistryPort(idleRegistry);
    const hosts: ProcessHost[] = [];
    try {
      for (const id of [SINGLE_DELETE, BULK_DELETE, SINGLE_ARCHIVE]) {
        seed(id);
        hosts.push(await sessionHostManager.openHost({
          provider: 'claude',
          mode: 'resident',
          appSessionId: id,
          driver: createDriver(id, { observe: (reading) => observations.push(reading) }),
        }));
      }

      const single = await sessionsService.deleteOrArchiveSessionById(SINGLE_DELETE, { force: true });
      assert.deepEqual(single, { sessionId: SINGLE_DELETE, action: 'deleted', deletedFromDisk: false });
      assert.equal(sessionsDb.getSessionById(SINGLE_DELETE), null);
      assert.equal(sessionHostManager.liveHostForSession(SINGLE_DELETE), null, 'the host is released');

      const bulk = await sessionsService.bulkMaintainSessions({ sessionIds: [BULK_DELETE], action: 'delete' });
      assert.equal(bulk.completed, 1);
      assert.deepEqual(bulk.results, [{ sessionId: BULK_DELETE, action: 'deleted' }]);
      assert.equal(sessionsDb.getSessionById(BULK_DELETE), null);
      assert.equal(sessionHostManager.liveHostForSession(BULK_DELETE), null, 'the bulk path releases too');

      const archived = await sessionsService.deleteOrArchiveSessionById(SINGLE_ARCHIVE);
      assert.deepEqual(archived, { sessionId: SINGLE_ARCHIVE, action: 'archived', deletedFromDisk: false });
      assert.equal(Boolean(sessionsDb.getSessionById(SINGLE_ARCHIVE)?.isArchived), true);
      assert.equal(sessionHostManager.liveHostForSession(SINGLE_ARCHIVE), null, 'archive releases too');

      // Same close vocabulary on both entry points, and the row was still there
      // when the process was closed: the mutation happens after the release.
      assert.equal(observations.length, 3);
      for (const reading of observations) {
        assert.equal(reading.reason, 'user');
        assert.equal(reading.rowPresent, true, 'the row is retained while the host closes');
      }
    } finally {
      for (const host of hosts) sessionHostManager.closeHost(host.hostId, 'user');
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('close failure: the identity survives and the failure is reported by both entry points', async () => {
  const SINGLE = 'close-failure-single';
  const BULK = 'close-failure-bulk';
  await withIsolatedDatabase(async () => {
    const events: SessionRunEvent[] = [];
    installChatRunRegistryPort(idleRegistry);
    installSessionRunEventWriterPort({ write: (event) => events.push(event) });
    try {
      for (const id of [SINGLE, BULK]) {
        seed(id);
        await sessionHostManager.openHost({
          provider: 'claude',
          mode: 'resident',
          appSessionId: id,
          driver: createDriver(id, { closeRejects: true }),
        });
      }

      await assert.rejects(
        () => sessionsService.deleteOrArchiveSessionById(SINGLE, { force: true }),
        (error) => assertRefusal(error, 'SESSION_HOST_CLOSE_FAILED'),
      );
      const bulk = await sessionsService.bulkMaintainSessions({ sessionIds: [BULK], action: 'delete' });

      assert.equal(bulk.completed, 0);
      assert.deepEqual(bulk.skippedByReason, { running: 0, hostCloseFailed: 1, notFound: 0, notOwner: 0 });
      assert.deepEqual(bulk.results, [{ sessionId: BULK, action: 'skipped', reason: 'host-close-failed' }]);

      // A failed close must not erase the durable identity: both rows survive,
      // and neither session is reported closed.
      assert.ok(sessionsDb.getSessionById(SINGLE), 'the single path keeps the row');
      assert.ok(sessionsDb.getSessionById(BULK), 'the bulk path keeps the row');
      assert.deepEqual(events, [], 'no session.closed event for a failed disposal');
    } finally {
      installSessionRunEventWriterPort(null);
      installChatRunRegistryPort(idleRegistry);
    }
  });
});

test('ordering: transcripts are removed after the host close and before the row mutation', async () => {
  const DELETED = 'ordering-delete';
  await withIsolatedDatabase(async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'session-disposal-files-'));
    const transcript = path.join(directory, 'ordering.jsonl');
    await writeFile(transcript, 'live');
    const observations: ObservedClose[] = [];
    installChatRunRegistryPort(idleRegistry);
    try {
      seed(DELETED, transcript);
      await sessionHostManager.openHost({
        provider: 'claude',
        mode: 'resident',
        appSessionId: DELETED,
        driver: createDriver(DELETED, { transcriptPath: transcript, observe: (reading) => observations.push(reading) }),
      });

      const result = await sessionsService.deleteOrArchiveSessionById(DELETED, {
        force: true,
        deletedFromDisk: true,
      });

      assert.equal(result.action, 'deleted');
      assert.equal(result.deletedFromDisk, true);
      // At close time both the row and its transcript still existed; only after
      // the release did the transcript and then the row disappear.
      assert.deepEqual(observations, [{ reason: 'user', rowPresent: true, archived: false, transcriptPresent: true }]);
      await assert.rejects(access(transcript), 'the transcript is gone');
      assert.equal(sessionsDb.getSessionById(DELETED), null, 'the row is gone');
    } finally {
      await rm(directory, { recursive: true, force: true });
      installChatRunRegistryPort(idleRegistry);
    }
  });
});
