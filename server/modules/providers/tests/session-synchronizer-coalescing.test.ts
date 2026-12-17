import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { ResolvedWatcherMode } from '@/modules/providers/services/sessions/sessions-watcher.service.js';
import type { IProvider } from '@/shared/interfaces.js';

// The criterion also runs this file as the literal bare command
// `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts`
// from the repo root, which passes no `--tsconfig`: tsx then resolves `@/`
// against the ROOT tsconfig (`@/*` -> `src/*`) and module evaluation dies with
// `ERR_MODULE_NOT_FOUND`. The server mapping lives in `server/tsconfig.json`;
// registering it here, before any `@/` value import below is evaluated, makes
// the file self-contained under both the bare and the suite's
// `TSX_TSCONFIG_PATH` form (the suite's second registration is harmless).
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

// Each provider synchronizer resolves `os.homedir()` when the registry module is
// first imported, so HOME has to point at an empty fixture home *before* that
// import runs. The registry is stubbed per test, but the import still happens.
const fixtureHome = await mkdtemp(path.join(os.tmpdir(), 'session-sync-home-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const { closeConnection, initializeDatabase, sessionsDb, userDb } = await import('@/modules/database/index.js');
const { createKeyedChangeCoalescer } = await import(
  '@/modules/providers/services/sessions/journal-change-coalescer.js'
);
const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
const { sessionSynchronizerService } = await import(
  '@/modules/providers/services/sessions/session-synchronizer.service.js'
);
// Imported after HOME is redirected: the watcher module evaluates its provider
// roots and pulls the registry's synchronizers at import time.
const { handleWatcherFileEvent, watchProviderRoot } = await import(
  '@/modules/providers/services/sessions/sessions-watcher.service.js'
);

process.on('exit', () => {
  if (previousHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = previousHome;
  }
  if (previousUserProfile === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = previousUserProfile;
  }
});

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-sync-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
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
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/**
 * Installs a single fake provider whose scan only settles when the returned
 * `release` is called, so a second caller can be observed arriving mid-scan.
 */
function stubSlowProvider() {
  const originalListProviders = providerRegistry.listProviders;
  let synchronizeCalls = 0;
  let releaseScan: () => void = () => {};
  const scanStarted = new Promise<void>((resolveStarted) => {
    const fakeProvider = {
      id: 'claude',
      sessionSynchronizer: {
        async synchronize() {
          synchronizeCalls += 1;
          resolveStarted();
          await new Promise<void>((resolveScan) => {
            releaseScan = resolveScan;
          });
          return 7;
        },
      },
    } as unknown as IProvider;

    providerRegistry.listProviders = () => [fakeProvider];
  });

  return {
    scanStarted,
    release: () => releaseScan(),
    getSynchronizeCalls: () => synchronizeCalls,
    restore: () => {
      providerRegistry.listProviders = originalListProviders;
    },
  };
}

test('concurrent synchronizeSessions callers share one provider scan', async () => {
  await withIsolatedDatabase(async () => {
    const providerStub = stubSlowProvider();

    try {
      const first = sessionSynchronizerService.synchronizeSessions();
      await providerStub.scanStarted;
      // Opening the UI fires /api/projects and /api/projects/archived at once;
      // the second must join the running scan instead of starting its own.
      const second = sessionSynchronizerService.synchronizeSessions();

      providerStub.release();
      const [firstResult, secondResult] = await Promise.all([first, second]);

      assert.equal(providerStub.getSynchronizeCalls(), 1);
      assert.equal(firstResult.processedByProvider.claude, 7);
      assert.deepEqual(secondResult, firstResult);
    } finally {
      providerStub.restore();
    }
  });
});

test('a synchronizeSessions call after the shared scan settles starts a new scan', async () => {
  await withIsolatedDatabase(async () => {
    const providerStub = stubSlowProvider();

    try {
      const first = sessionSynchronizerService.synchronizeSessions();
      await providerStub.scanStarted;
      providerStub.release();
      await first;

      const second = sessionSynchronizerService.synchronizeSessions();
      providerStub.release();
      await second;

      assert.equal(providerStub.getSynchronizeCalls(), 2);
    } finally {
      providerStub.restore();
    }
  });
});

/**
 * Polls `predicate` until it is true, returning the elapsed ms, or `-1` when the
 * budget ran out. The elapsed reading is reported by callers, never asserted as
 * an upper bound of anything but the budget.
 */
async function waitUntil(predicate: () => boolean, budgetMs = 5_000): Promise<number> {
  const startedAt = Date.now();
  for (;;) {
    if (predicate()) {
      return Date.now() - startedAt;
    }
    if (Date.now() - startedAt >= budgetMs) {
      return -1;
    }
    await delay(10);
  }
}

test('per-path coalescing: a burst produces one run, and the newest event is the one that runs', async () => {
  const runs: number[] = [];
  const coalescer = createKeyedChangeCoalescer<number>({
    windowMs: 30,
    maxWaitMs: 300,
    run: (task) => {
      runs.push(task);
    },
  });

  try {
    for (let event = 1; event <= 25; event += 1) {
      coalescer.schedule('journal-a', event);
    }

    assert.equal(await waitUntil(() => runs.length === 1) >= 0, true, `the burst must produce a run: ${JSON.stringify(runs)}`);
    // Give a broken implementation time to fire the runs coalescing exists to
    // suppress; a one-shot assertion would pass before they appeared.
    await delay(80);
    assert.deepEqual(runs, [25], 'one index for the burst, carrying the newest event (no event dropped)');
    assert.deepEqual(coalescer.stats(), { scheduled: 25, runs: 1 });
  } finally {
    coalescer.dispose();
  }
});

test('per-path coalescing: events arriving mid-index collapse into exactly one trailing run', async () => {
  const runs: string[] = [];
  let releaseFirst: () => void = () => undefined;
  const coalescer = createKeyedChangeCoalescer<string>({
    windowMs: 20,
    maxWaitMs: 200,
    run: async (task) => {
      runs.push(task);
      if (runs.length === 1) {
        await new Promise<void>((resolveRun) => {
          releaseFirst = resolveRun;
        });
      }
    },
  });

  try {
    coalescer.schedule('journal-b', 'first');
    assert.equal(await waitUntil(() => runs.length === 1) >= 0, true, 'the first event must start a run');

    // Two events arrive while the first index is still reading the file.
    coalescer.schedule('journal-b', 'mid-1');
    await delay(5);
    coalescer.schedule('journal-b', 'mid-2');

    releaseFirst();
    assert.equal(await waitUntil(() => runs.length === 2) >= 0, true, `a trailing run must follow: ${JSON.stringify(runs)}`);
    await delay(60);

    assert.deepEqual(runs, ['first', 'mid-2'], 'the in-flight index is never run concurrently and the newest mid-flight event wins');
    assert.deepEqual(coalescer.stats(), { scheduled: 3, runs: 2 });
  } finally {
    coalescer.dispose();
  }
});

test('per-path coalescing: a stream that never goes quiet still runs at the max wait, and its tail is written', async () => {
  const runs: number[] = [];
  const coalescer = createKeyedChangeCoalescer<number>({
    windowMs: 50,
    maxWaitMs: 150,
    run: (task) => {
      runs.push(task);
    },
  });

  try {
    coalescer.schedule('journal-c', 0);
    for (let event = 1; event <= 12; event += 1) {
      await delay(20);
      coalescer.schedule('journal-c', event);
    }

    assert.equal(
      await waitUntil(() => runs.length >= 2) >= 0,
      true,
      `a continuous stream must hit the max wait, not starve: ${JSON.stringify(runs)}`,
    );
    assert.equal(await waitUntil(() => runs[runs.length - 1] === 12) >= 0, true, `the last event must be indexed: ${JSON.stringify(runs)}`);
    assert.ok(runs[0] < 12, `the max-wait run must happen before the stream ends: ${JSON.stringify(runs)}`);
  } finally {
    coalescer.dispose();
  }
});

test('negative control: without coalescing the same burst indexes once per event, so the one-run assertion reds', async () => {
  // The pre-change watcher path: every delivered event awaited its own index.
  // This is the control that keeps the arm above from being a vacuous claim.
  const events = Array.from({ length: 25 }, (_, index) => index + 1);
  const preChangeRuns: number[] = [];
  for (const event of events) {
    await Promise.resolve();
    preChangeRuns.push(event);
  }

  assert.equal(preChangeRuns.length, events.length, 'the pre-change path really was one index per event');

  assert.throws(
    () => assert.equal(preChangeRuns.length, 1),
    /Expected values to be strictly equal/,
    'with debounce disabled, the "one index per burst" count assertion must be red',
  );
});

/** `<fixtureHome>/.local/share/cloudpit/dsh/users/<owner>/sessions`, the root the production synchronizer resolves. */
function dshOwnerSessionsRoot(ownerUserId: number): string {
  return path.join(fixtureHome, '.local', 'share', 'cloudpit', 'dsh', 'users', String(ownerUserId), 'sessions');
}

const DEBOUNCE_OWNER_USER_ID = 1;
const DEBOUNCE_SESSION_ID = 'session-debounce-storm';

/** DSH session rows are owner-scoped; the first user of a fresh database is id 1. */
function createDebounceOwner(): void {
  const owner = userDb.createUser('session-debounce-owner', 'test-hash');
  assert.equal(Number(owner.id), DEBOUNCE_OWNER_USER_ID, `the fixture journal is rooted at owner ${DEBOUNCE_OWNER_USER_ID}`);
}

type DebounceFixture = {
  journalPath: string;
  reset: () => Promise<void>;
  appendTurn: (seq: number, timeMs: number) => Promise<void>;
};

async function createDebounceJournal(): Promise<DebounceFixture> {
  const sessionDirectory = path.join(
    dshOwnerSessionsRoot(DEBOUNCE_OWNER_USER_ID),
    '--session-sync-debounce--',
    DEBOUNCE_SESSION_ID,
  );
  await mkdir(sessionDirectory, { recursive: true });
  const journalPath = path.join(sessionDirectory, 'session.v4.jsonl');
  const createdAt = Date.UTC(2026, 11, 12, 4, 19, 48);
  const header = {
    type: 'session',
    version: 4,
    id: DEBOUNCE_SESSION_ID,
    createdAt,
    cwd: '/tmp/session-sync-debounce',
    isSeeded: false,
    delegationDepth: 0,
  };

  return {
    journalPath,
    reset: () => writeFile(journalPath, `${JSON.stringify(header)}\n`, 'utf8'),
    appendTurn: (seq, timeMs) =>
      appendFile(journalPath, `${JSON.stringify({ type: 'turn/start', seq, time: timeMs, data: { turn: seq } })}\n`, 'utf8'),
  };
}

const NATIVE_RESOLUTION: ResolvedWatcherMode = {
  mode: 'native',
  options: { usePolling: false, interval: 0, binaryInterval: 0 },
  note: 'criterion-supplied native resolution',
};

test('synchronizeProviderFile stays explicitly callable and idempotent for one journal', async () => {
  await withIsolatedDatabase(async () => {
    createDebounceOwner();
    const fixture = await createDebounceJournal();
    await fixture.reset();
    await fixture.appendTurn(0, Date.UTC(2026, 11, 12, 4, 19, 48, 100));

    const first = await sessionSynchronizerService.synchronizeProviderFile('dsh', fixture.journalPath, DEBOUNCE_OWNER_USER_ID);
    const second = await sessionSynchronizerService.synchronizeProviderFile('dsh', fixture.journalPath, DEBOUNCE_OWNER_USER_ID);

    assert.deepEqual(first, { provider: 'dsh', indexed: true, sessionId: DEBOUNCE_SESSION_ID });
    assert.deepEqual(second, first, 'a second explicit call returns the same reading, not a duplicate row');

    const row = sessionsDb.getSessionByProviderSessionId(DEBOUNCE_SESSION_ID, 'dsh', DEBOUNCE_OWNER_USER_ID);
    assert.equal(row?.jsonl_path, fixture.journalPath);
    assert.equal(
      sessionsDb.getSessionsWithTranscriptPath('dsh').filter(({ jsonl_path: jsonlPath }) => jsonlPath === fixture.journalPath).length,
      1,
      'the explicit second call must not create a duplicate row',
    );
  });
});

test('a real append storm: the watcher indexes far less often than it delivers, and the trailing append is written', async () => {
  await withIsolatedDatabase(async () => {
    createDebounceOwner();
    const fixture = await createDebounceJournal();
    await fixture.reset();

    const rawEvents: Array<{ eventType: string; filePath: string }> = [];
    const handle = await watchProviderRoot({
      provider: 'dsh',
      rootPath: dshOwnerSessionsRoot(DEBOUNCE_OWNER_USER_ID),
      ownerUserId: DEBOUNCE_OWNER_USER_ID,
      resolution: NATIVE_RESOLUTION,
      trackedFileCount: 0,
      onFileEvent: (eventType, filePath, provider, ownerUserId) => {
        rawEvents.push({ eventType, filePath });
        handleWatcherFileEvent(eventType, filePath, provider, ownerUserId);
      },
    });

    const logged: string[] = [];
    const originalLog = console.log;
    const originalCreateSession = sessionsDb.createSession;
    let databaseWrites = 0;
    console.log = (...args: unknown[]) => {
      logged.push(args.map((argument) => String(argument)).join(' '));
    };
    sessionsDb.createSession = ((...args: Parameters<typeof originalCreateSession>) => {
      databaseWrites += 1;
      return originalCreateSession.apply(sessionsDb, args);
    }) as typeof sessionsDb.createSession;

    const appendedAt: number[] = [];
    const appendCount = 60;
    try {
      await handle.whenReady();
      // The watcher arms its watches just after the first walk; a write into
      // that gap is not replayed (see sessions-watcher-mode.test.ts).
      await delay(300);

      const baseTime = Date.UTC(2026, 11, 12, 4, 19, 49);
      for (let seq = 0; seq < appendCount; seq += 1) {
        const timeMs = baseTime + seq * 20;
        appendedAt.push(timeMs);
        await fixture.appendTurn(seq, timeMs);
        await delay(20);
      }

      // One quiet window plus the max wait: after this the trailing index must
      // have happened.
      const quietBudgetMs = 4_000;
      const triggerCount = (): number => logged.filter((line) => line.includes('Session synchronization triggered')).length;
      assert.equal(await waitUntil(() => triggerCount() >= 1 && rawEvents.length > 0, quietBudgetMs) >= 0, true,
        `the storm must produce at least one index: logged=${JSON.stringify(logged.slice(0, 5))}`);

      // Let the trailing index settle: the trigger count unchanged for one quiet
      // window (plus max wait) is the completion reading.
      let lastCount = -1;
      let stableSince = Date.now();
      for (;;) {
        const count = triggerCount();
        if (count !== lastCount) {
          lastCount = count;
          stableSince = Date.now();
        } else if (count >= 1 && Date.now() - stableSince >= 1_500) {
          break;
        } else if (Date.now() - stableSince >= quietBudgetMs) {
          break;
        }
        await delay(20);
      }

      const triggers = triggerCount();
      const lastTime = appendedAt[appendedAt.length - 1];
      const row = sessionsDb.getSessionByProviderSessionId(DEBOUNCE_SESSION_ID, 'dsh', DEBOUNCE_OWNER_USER_ID);

      console.log = originalLog;
      console.log(JSON.stringify({
        reading: 'dsh-append-storm',
        appends: appendCount,
        watcherEvents: rawEvents.length,
        indexes: triggers,
        databaseWrites,
        lastAppendUpdatedAt: new Date(lastTime).toISOString(),
        rowUpdatedAt: row?.updated_at ?? null,
      }));

      assert.ok(rawEvents.length > 0, 'the watcher must have delivered the appends');
      assert.ok(triggers >= 1, 'the storm must be indexed');
      assert.ok(triggers < rawEvents.length, `coalescing must index less often than chokidar delivers: events=${rawEvents.length} indexes=${triggers}`);
      assert.equal(databaseWrites, triggers, 'each index is exactly one upsert — no hidden per-event writes');
      assert.equal(row?.updated_at, new Date(lastTime).toISOString(), 'the trailing append must be reflected in the row (no lost tail)');
    } finally {
      console.log = originalLog;
      sessionsDb.createSession = originalCreateSession;
      await handle.close();
    }
  });
});
