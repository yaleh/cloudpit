/**
 * Transcript source FAILURE MATRIX (GOAL-072 / AC-552).
 *
 * The availability contract (`transcript-source-availability.ts`, AC-551) says
 * what a source reading means. This file drives the REAL history read through
 * seven injected source failures and records what each one actually produces:
 *
 *   1. deleted source            — the file is gone;
 *   2. temporarily unreadable    — the file exists but cannot be read;
 *   3. modified during the page   — the source changes while the page is built;
 *   4. malformed JSONL line       — the file does not parse (and readable rows
 *                                   beside a bad line must survive);
 *   5. provider session remap     — the row now names a different transcript;
 *   6. server restart             — the in-memory parse cache is gone;
 *   7. source reappears           — the file comes back after being missing.
 *
 * Two page-application rules are modelled here, because "a stale response did
 * not mutate the page" and "recovery requires an explicit retry" are facts
 * about a request chain, not about one response:
 *
 *   · a response is applied only while it belongs to the current chain and its
 *     source identity still matches the session's current source (a remap makes
 *     the old answer stale even though its file did not change);
 *   · a non-`available` reading never replaces the evidence already on screen —
 *     that is what stops data loss from rendering as a successful empty page.
 *
 * The page model is the harness's reading of the GOAL-069 request-chain rule;
 * wiring it into the browser store is AC-553's carrier, not this one. The
 * server side (reader, file probe, integrity probe, resolver) is real.
 *
 * Every leg appends to a failure-matrix report. Set
 * `TRANSCRIPT_FAILURE_MATRIX_REPORT=/path/report.json` to choose where it lands;
 * otherwise it is written under the OS temp directory. `scripts/
 * verify-transcript-source-failure-evidence.mjs --check` re-runs this file and
 * checks the cross-leg invariants from that report.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/observation/tests/transcript-source-failure-matrix.test.ts
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionsService as composedSessionsService } from '@/modules/providers/index.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

async function importAbsolute(relativePath: string): Promise<Record<string, any>> {
  return import(pathToFileURL(path.join(REPO_ROOT, relativePath)).href) as Promise<Record<string, any>>;
}

// Evaluating the registry installs the provider port the read path resolves through.
await importAbsolute('server/modules/providers/provider.registry.ts');
const baseSessions = (await importAbsolute(
  'server/modules/providers/services/sessions/sessions.service.ts',
)).sessionsService as {
  fetchHistory: (sessionId: string, options?: { limit?: number | null; offset?: number }) => Promise<any>;
};
const readModule = await importAbsolute(
  'server/modules/providers/services/sessions/transcript-source-read.ts',
);
const readTranscriptSourceForPage = readModule.readTranscriptSourceForPage as (input: any) => Promise<{
  page: any;
  sourceAvailability: Availability;
}>;
const snapshotTranscriptSource = readModule.snapshotTranscriptSource as (path: string | null) => Promise<any>;
const probeTranscriptSourceIntegrity = readModule.probeTranscriptSourceIntegrity as (
  path: string | null,
) => Promise<{ status: string; totalLines?: number; malformedLines?: number; code?: string }>;
const contract = await importAbsolute(
  'server/modules/providers/services/sessions/transcript-source-availability.ts',
);
const createSessionHistoryCache = (await importAbsolute(
  'server/modules/providers/services/runtime/session-history-cache.service.ts',
)).createSessionHistoryCache as (maxTotalFileBytes?: number, maxEntries?: number) => any;

type Availability = {
  state: string;
  identity: {
    provider: string;
    providerSessionId: string | null;
    transcriptPath: string | null;
    fileBacked: boolean;
  };
  readErrors: Array<{ category: string; code: string; detail: string }>;
  emptyIsAuthoritative: boolean;
};

type Reading = {
  state: string;
  readErrors: string[];
  emptyIsAuthoritative: boolean;
  messageCount: number;
  total: number;
  ids: string[];
  unique: boolean;
  bounded: boolean;
  identity: Availability['identity'];
};

type FailureLeg = {
  leg: string;
  injection: string;
  /** The reading produced under the injected failure. */
  failure: Reading;
  /** The explicit-retry reading, when the leg has one. */
  retry?: Reading & { performed: boolean };
  /** Whether the failure response was refused at the page-application boundary. */
  failureDiscarded?: boolean;
  /** Whether evidence already on screen survived the failure response. */
  previousEvidencePreserved?: boolean;
  /** Whether readable rows next to a malformed line survived. */
  readableEvidencePreserved?: boolean;
  /** Whether a cold (restart) read reproduced the warm reading exactly. */
  restartEquivalent?: boolean;
};

const legs: FailureLeg[] = [];
const reportExtras: Record<string, unknown> = {};

const REPORT_PATH = process.env.TRANSCRIPT_FAILURE_MATRIX_REPORT
  ?? path.join(os.tmpdir(), 'transcript-source-failure-matrix-report.json');

// ── fixtures ───────────────────────────────────────────────────────────────

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-matrix-db-'));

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

/** One Claude transcript row the history reader keeps: a user prompt with a uuid. */
function claudeRow(providerSessionId: string, uuid: string, text: string, second = 0): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    sessionId: providerSessionId,
    message: { role: 'user', content: text },
    timestamp: `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`,
  });
}

function transcriptRows(providerSessionId: string, count: number, prefix = 'row'): string {
  return Array.from({ length: count }, (_, index) => claudeRow(providerSessionId, `${prefix}-${index}`, `message ${index}`, index)).join('\n') + '\n';
}

function createClaudeSession(sessionId: string, jsonlPath: string, projectDirectory: string): void {
  sessionsDb.createSession(
    sessionId,
    'claude',
    projectDirectory,
    `failure matrix ${sessionId}`,
    '2026-01-01T00:00:00.000Z',
    '2026-01-01T00:00:10.000Z',
    jsonlPath,
  );
}

function subjectFor(sessionId: string): { identity: Availability['identity']; capability: 'present' | 'missing' } {
  const row = sessionsDb.getSessionById(sessionId);
  const provider = row?.provider ?? 'unknown';
  const sessions = readProviderRegistryPort().resolveProvider(provider).sessions;
  const fileBacked = sessions.transcriptFileBacked === true;
  return {
    identity: {
      provider,
      providerSessionId: row?.provider_session_id ?? null,
      transcriptPath: fileBacked ? row?.jsonl_path ?? null : null,
      fileBacked,
    },
    capability: sessions ? 'present' : 'missing',
  };
}

function readingOf(page: any, limit: number): Reading {
  const availability = page.sourceAvailability as Availability;
  const ids = page.messages.map((message: any) => String(message.id));
  return {
    state: availability.state,
    readErrors: availability.readErrors.map((error) => error.category),
    emptyIsAuthoritative: availability.emptyIsAuthoritative,
    messageCount: page.messages.length,
    total: page.total,
    ids,
    unique: new Set(ids).size === ids.length,
    bounded: limit === null || page.messages.length <= limit,
    identity: availability.identity,
  };
}

/** The explicit-retry reading plus the fact that a retry actually happened. */
function retryReadingOf(page: any, limit: number): Reading & { performed: boolean } {
  return { ...readingOf(page, limit), performed: true };
}

/**
 * The request-chain / page-application model.
 *
 * A response is applied only when (a) it came from the newest chain, (b) its
 * source identity still matches the session's current source, and (c) it is an
 * `available` reading. The third rule is the one that keeps a missing /
 * unreadable / stale reading from erasing the evidence already on screen.
 */
function createPageModel() {
  let chain = 0;
  let applied: { chain: number; ids: string[]; state: string } | null = null;

  return {
    begin(): number {
      chain += 1;
      return chain;
    },
    /** Returns the reason the response was (not) applied. */
    apply(chainId: number, page: any, currentIdentity: Availability['identity']): string {
      if (chainId !== chain) {
        return 'stale-chain';
      }
      const availability = page.sourceAvailability as Availability;
      if (
        availability.identity.providerSessionId !== currentIdentity.providerSessionId
        || availability.identity.transcriptPath !== currentIdentity.transcriptPath
      ) {
        return 'stale-identity';
      }
      if (availability.state !== 'available') {
        return 'not-available';
      }
      applied = {
        chain: chainId,
        ids: page.messages.map((message: any) => String(message.id)),
        state: availability.state,
      };
      return availability.emptyIsAuthoritative ? 'applied-authoritative-empty' : 'applied';
    },
    read(): { chain: number; ids: string[]; state: string } | null {
      return applied;
    },
  };
}

function assertNotSuccessfulEmpty(reading: Reading, label: string): void {
  assert.ok(
    !(reading.state === 'available' && reading.emptyIsAuthoritative && reading.messageCount === 0),
    `${label}: a failure leg must never return a successful empty transcript (${JSON.stringify(reading)})`,
  );
}

// ── leg 1: deleted ──────────────────────────────────────────────────────────

test('deleted source: missing/not-authoritative, and the evidence already on screen survives', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-deleted-'));
  const sessionId = 'fm-deleted';
  const transcriptPath = path.join(directory, 'deleted.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 12), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const pageModel = createPageModel();

      const before = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      assert.equal(pageModel.apply(pageModel.begin(), before, before.sourceAvailability.identity), 'applied');

      await unlink(transcriptPath);

      const chain = pageModel.begin();
      const failurePage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const application = pageModel.apply(chain, failurePage, failurePage.sourceAvailability.identity);
      const failure = readingOf(failurePage, 5);

      assert.equal(failure.state, 'missing');
      assert.ok(failure.readErrors.includes('transcript-missing'));
      assert.equal(failure.emptyIsAuthoritative, false);
      assert.equal(failure.messageCount, 0, 'a missing source has no rows to serve');
      assertNotSuccessfulEmpty(failure, 'deleted');
      assert.equal(application, 'not-available', 'a missing reading must not be applied over readable evidence');
      assert.deepEqual(pageModel.read()?.ids, before.messages.map((message: any) => String(message.id)));

      legs.push({
        leg: 'deleted',
        injection: 'unlink the provider transcript between page reads',
        failure,
        failureDiscarded: true,
        previousEvidencePreserved: Array.isArray(pageModel.read()?.ids) && pageModel.read()!.ids.length === 5,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 2: temporarily unreadable ──────────────────────────────────────────

test('temporarily unreadable source: unavailable/not-authoritative, then explicit retry recovers', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-unreadable-'));
  const sessionId = 'fm-unreadable';
  const transcriptPath = path.join(directory, 'unreadable.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');
    await chmod(transcriptPath, 0o000);

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const pageModel = createPageModel();

      const chain = pageModel.begin();
      const failurePage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const application = pageModel.apply(chain, failurePage, failurePage.sourceAvailability.identity);
      const failure = readingOf(failurePage, 5);

      assert.equal(failure.state, 'unavailable');
      assert.ok(failure.readErrors.includes('transcript-unreadable'));
      assert.equal(failure.emptyIsAuthoritative, false);
      assertNotSuccessfulEmpty(failure, 'temporarily-unreadable');
      assert.equal(application, 'not-available');

      await chmod(transcriptPath, 0o600);
      const retryPage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const retry = retryReadingOf(retryPage, 5);
      assert.equal(pageModel.apply(pageModel.begin(), retryPage, retryPage.sourceAvailability.identity), 'applied');
      assert.equal(retry.state, 'available');
      assert.equal(retry.messageCount, 3);
      assert.equal(retry.unique, true);

      legs.push({
        leg: 'temporarily-unreadable',
        injection: 'chmod 000 the transcript, read, then chmod 600 and read again',
        failure,
        retry,
        failureDiscarded: true,
      });
    });
  } finally {
    await chmod(transcriptPath, 0o600).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 3: modified during the page ────────────────────────────────────────

test('modified-during-page source: stale reading is refused; a fresh retry is applied', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-modified-'));
  const sessionId = 'fm-modified';
  const transcriptPath = path.join(directory, 'modified.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const pageModel = createPageModel();
      const subject = subjectFor(sessionId);

      let snapshots = 0;
      // First snapshot: the source as the request found it. Second snapshot:
      // a writer lands one more row BEFORE the response is assembled, so the
      // page the read produced predates the current source.
      const snapshotSource = async (p: string | null) => {
        snapshots += 1;
        if (snapshots === 2) {
          await writeFile(transcriptPath, transcriptRows(sessionId, 3) + claudeRow(sessionId, 'row-late', 'late', 9), 'utf8');
        }
        return snapshotTranscriptSource(p);
      };

      const chain = pageModel.begin();
      const observed = await readTranscriptSourceForPage({
        identity: subject.identity,
        capability: subject.capability,
        running: false,
        loadPage: () => baseSessions.fetchHistory(sessionId, { limit: 5, offset: 0 }),
        snapshotSource,
      });
      const failurePage = { ...observed.page, sourceAvailability: observed.sourceAvailability };
      const application = pageModel.apply(chain, failurePage, subject.identity);
      const failure = readingOf(failurePage, 5);

      assert.equal(failure.state, 'stale');
      assert.ok(failure.readErrors.includes('transcript-stale'));
      assert.equal(failure.emptyIsAuthoritative, false);
      assert.equal(failure.messageCount, 3, 'the rows read before the write are still returned');
      assertNotSuccessfulEmpty(failure, 'modified-during-page');
      assert.equal(application, 'not-available', 'a stale response must not mutate the active page');
      assert.equal(pageModel.read(), null, 'nothing was applied from the stale response');

      const retryPage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const retry = retryReadingOf(retryPage, 5);
      assert.equal(pageModel.apply(pageModel.begin(), retryPage, retryPage.sourceAvailability.identity), 'applied');
      assert.equal(retry.state, 'available');
      assert.equal(retry.messageCount, 4, 'the explicit retry reads the current source, including the late row');
      assert.equal(retry.unique, true);

      legs.push({
        leg: 'modified-during-page',
        injection: 'append a row between the pre-read and post-read source snapshots',
        failure,
        retry,
        failureDiscarded: true,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 4: malformed JSONL line ────────────────────────────────────────────

test('malformed JSONL: an unparseable empty page is an explicit failure, and readable rows survive a bad line', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-malformed-'));
  const badOnlyId = 'fm-malformed-only';
  const mixedId = 'fm-malformed-mixed';
  const badOnlyPath = path.join(directory, 'bad-only.jsonl');
  const mixedPath = path.join(directory, 'mixed.jsonl');
  try {
    await writeFile(badOnlyPath, `${['{not json', 'still not json', '[] tail'].join('\n')}\n`, 'utf8');
    await writeFile(
      mixedPath,
      [claudeRow(mixedId, 'kept-0', 'first', 0), '{broken line', claudeRow(mixedId, 'kept-1', 'second', 1), claudeRow(mixedId, 'kept-2', 'third', 2)].join('\n') + '\n',
      'utf8',
    );

    await withIsolatedDatabase(async () => {
      createClaudeSession(badOnlyId, badOnlyPath, directory);
      createClaudeSession(mixedId, mixedPath, directory);

      const badOnlyPage = await composedSessionsService.fetchHistory(badOnlyId, { limit: 5, offset: 0 });
      const failure = readingOf(badOnlyPage, 5);
      assert.equal(failure.state, 'unavailable');
      assert.ok(failure.readErrors.includes('transcript-parse-failed'));
      assert.equal(failure.emptyIsAuthoritative, false);
      assert.equal(failure.messageCount, 0);
      assertNotSuccessfulEmpty(failure, 'malformed-only');

      const mixedPage = await composedSessionsService.fetchHistory(mixedId, { limit: 5, offset: 0 });
      const readable = readingOf(mixedPage, 5);
      assert.equal(readable.state, 'available', 'a page with readable rows is still readable');
      assert.equal(readable.messageCount, 3, 'the rows beside the malformed line are preserved');
      assert.equal(readable.emptyIsAuthoritative, false);
      assert.equal(readable.unique, true);

      const integrity = await probeTranscriptSourceIntegrity(mixedPath);
      assert.deepEqual(integrity, { status: 'ok', totalLines: 4, malformedLines: 1 });

      legs.push({
        leg: 'malformed-line',
        injection: 'a transcript whose lines are not valid JSON (all lines, and one line among readable rows)',
        failure,
        readableEvidencePreserved: readable.messageCount === 3,
      });
      reportExtras.malformedMixed = {
        availability: readable,
        integrity,
      };
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 5: provider session remap ──────────────────────────────────────────

test('provider session remap: the old response is stale by identity; retry reads the new source without duplicate ids', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-remap-'));
  const sessionId = 'fm-remap';
  const oldProviderSessionId = 'fm-remap-native-old';
  const newProviderSessionId = 'fm-remap-native-new';
  const oldPath = path.join(directory, 'old.jsonl');
  const newPath = path.join(directory, 'new.jsonl');
  try {
    await writeFile(oldPath, transcriptRows(oldProviderSessionId, 2, 'old'), 'utf8');
    await writeFile(newPath, transcriptRows(newProviderSessionId, 4, 'new'), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, oldPath, directory);
      // Point the row at the old provider session explicitly.
      getConnection()
        .prepare('UPDATE sessions SET provider_session_id = ?, jsonl_path = ? WHERE session_id = ?')
        .run(oldProviderSessionId, oldPath, sessionId);

      const pageModel = createPageModel();
      const before = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      assert.equal(pageModel.apply(pageModel.begin(), before, before.sourceAvailability.identity), 'applied');
      assert.equal(before.sourceAvailability.identity.providerSessionId, oldProviderSessionId);

      // The provider session is remapped while the old page is still on screen.
      getConnection()
        .prepare('UPDATE sessions SET provider_session_id = ?, jsonl_path = ? WHERE session_id = ?')
        .run(newProviderSessionId, newPath, sessionId);
      const currentIdentity = subjectFor(sessionId).identity;

      // Re-applying the response read BEFORE the remap must be refused even
      // though its file never changed: its identity is no longer the source.
      const staleIdentityApplication = pageModel.apply(pageModel.begin(), before, currentIdentity);
      assert.equal(staleIdentityApplication, 'stale-identity');

      const retryPage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const retry = retryReadingOf(retryPage, 5);
      assert.equal(pageModel.apply(pageModel.begin(), retryPage, currentIdentity), 'applied');
      assert.equal(retry.state, 'available');
      assert.equal(retry.messageCount, 4);
      assert.equal(retry.identity.providerSessionId, newProviderSessionId);
      assert.equal(retry.identity.transcriptPath, newPath);
      assert.equal(retry.unique, true);

      legs.push({
        leg: 'provider-session-remap',
        injection: 'point the session row at a different provider session/transcript between reads',
        failure: readingOf(before, 5),
        retry,
        failureDiscarded: true,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 6: server restart ──────────────────────────────────────────────────

test('server restart: a cold parse cache reproduces the warm reading without duplicates or loss', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-restart-'));
  const sessionId = 'fm-restart';
  const transcriptPath = path.join(directory, 'restart.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 12), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);

      const warm = await composedSessionsService.fetchHistory(sessionId, { limit: 50, offset: 0 });
      const warmIds = warm.messages.map((message: any) => String(message.id));

      // A restart is an EMPTY in-memory parse cache: a fresh cache instance
      // reads the same file through the same real provider reader.
      const freshCache = createSessionHistoryCache();
      const facet = readProviderRegistryPort().resolveProvider('claude').sessions;
      const subject = subjectFor(sessionId);
      const cold = await readTranscriptSourceForPage({
        identity: subject.identity,
        capability: subject.capability,
        running: false,
        loadPage: async () => {
          const full = await freshCache.getFullHistory({
            sessionId,
            transcriptPath,
            running: false,
            loadFull: () => facet.fetchHistory(sessionId, {
              limit: null,
              offset: 0,
              projectPath: directory,
              providerSessionId: subject.identity.providerSessionId ?? undefined,
              running: false,
            }),
          });
          return full;
        },
      });

      const restart = readingOf({ ...cold.page, sourceAvailability: cold.sourceAvailability }, 50);
      assert.equal(restart.state, 'available');
      assert.equal(restart.messageCount, 12);
      assert.equal(restart.unique, true);
      assert.deepEqual(restart.ids, warmIds, 'a restart must not lose or duplicate rows');

      legs.push({
        leg: 'server-restart',
        injection: 'throw away the in-memory transcript parse cache and read again',
        failure: restart,
        restartEquivalent: JSON.stringify(restart.ids) === JSON.stringify(warmIds),
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 7: source reappears ────────────────────────────────────────────────

test('source reappears: missing until an explicit retry, then recovers with unique ids', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-reappear-'));
  const sessionId = 'fm-reappear';
  const transcriptPath = path.join(directory, 'reappear.jsonl');
  try {
    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const pageModel = createPageModel();

      // Missing on the first read, and no automatic second read happens.
      const chain = pageModel.begin();
      const missingPage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const failure = readingOf(missingPage, 5);
      assert.equal(failure.state, 'missing');
      assert.ok(failure.readErrors.includes('transcript-missing'));
      assert.equal(failure.emptyIsAuthoritative, false);
      assertNotSuccessfulEmpty(failure, 'source-reappeared');
      assert.equal(pageModel.apply(chain, missingPage, missingPage.sourceAvailability.identity), 'not-available');
      assert.equal(pageModel.read(), null, 'a missing source must not be applied as an empty page');

      // The source comes back. Nothing reads it until the explicit retry does.
      await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');
      const retryPage = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const retry = retryReadingOf(retryPage, 5);
      assert.equal(pageModel.apply(pageModel.begin(), retryPage, retryPage.sourceAvailability.identity), 'applied');
      assert.equal(retry.state, 'available');
      assert.equal(retry.messageCount, 3);
      assert.equal(retry.unique, true);

      legs.push({
        leg: 'source-reappeared',
        injection: 'read a missing transcript, then create it and read only through the explicit retry',
        failure,
        retry,
        failureDiscarded: true,
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── positive control: a legitimately empty transcript IS an empty success ──

test('control: a genuinely empty transcript is available and authoritative (the discriminator is not vacuous)', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-failure-control-'));
  const sessionId = 'fm-legit-empty';
  const transcriptPath = path.join(directory, 'empty.jsonl');
  try {
    await writeFile(transcriptPath, '', 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const page = await composedSessionsService.fetchHistory(sessionId, { limit: 5, offset: 0 });
      const control = readingOf(page, 5);

      assert.equal(control.state, 'available');
      assert.equal(control.emptyIsAuthoritative, true);
      assert.equal(control.messageCount, 0);
      assert.deepEqual(control.readErrors, []);

      reportExtras.legitimateEmpty = control;
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── the matrix is complete ─────────────────────────────────────────────────

after(async () => {
  const names = new Set(legs.map((leg) => leg.leg));
  const expected = [
    'deleted',
    'temporarily-unreadable',
    'modified-during-page',
    'malformed-line',
    'provider-session-remap',
    'server-restart',
    'source-reappeared',
  ];
  for (const leg of expected) {
    assert.ok(names.has(leg), `the failure matrix must record the ${leg} leg`);
  }
  for (const leg of legs) {
    assertNotSuccessfulEmpty(leg.failure, leg.leg);
  }

  // The positive control must be present: without it, "nothing is an
  // authoritative empty page" could pass by never producing one at all.
  assert.ok(reportExtras.legitimateEmpty, 'the legitimate-empty control must be recorded');

  const report = {
    task: 'gap-transcript-source-failure-matrix',
    goalAc: 'AC-552',
    legs,
    ...reportExtras,
  };
  await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`transcript-source-failure-matrix: report written to ${REPORT_PATH}`);
});
