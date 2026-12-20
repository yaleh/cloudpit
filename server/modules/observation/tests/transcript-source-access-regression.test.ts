/**
 * Transcript SOURCE ACCESS regression (GOAL-072 / AC-553).
 *
 * The availability contract (AC-551) says what one source reading means; the
 * failure matrix (AC-552) records what each source failure produces on the
 * server. This file is the carrier that connects them BACK to transcript
 * browsing: it drives the REAL history/read composition and feeds every page it
 * produces into the SAME browser ledger the session workspace wires
 * (`src/modules/chat-session/store/core/sessionSourceAccess.ts`), then checks the
 * GOAL-069 browsing rules still hold while the source availability / readErrors
 * are exposed:
 *
 *   · an empty page is a success only when the source was read and is genuinely
 *     empty — a missing/unreadable source is never an empty transcript;
 *   · loading and partial in-flight readings are distinct from an empty page;
 *   · a failed refresh keeps the rows already on screen (the semantic anchor);
 *   · a superseded request chain never mutates the active page (stale response);
 *   · recovery is an explicit retry that opens a new chain, and a reload /
 *     reactivation re-read never duplicates a message id.
 *
 * The server halves (composed `fetchHistory`, the read/snapshot/integrity probes)
 * are real; the browser half is the real ledger module, not a re-implementation.
 * Set `TRANSCRIPT_SOURCE_ACCESS_REPORT=/path/report.json` to choose where the
 * report lands; otherwise it is written under the OS temp directory.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/observation/tests/transcript-source-access-regression.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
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

// The SAME module the session workspace store wires in — not a model of it.
const clientSourceAccess = await importAbsolute(
  'src/modules/chat-session/store/core/sessionSourceAccess.ts',
);
const createLedger = clientSourceAccess.createTranscriptSourceAccessLedger as () => Ledger;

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

type Application = {
  applied: boolean;
  reason: string;
  reading: {
    phase: string;
    errorCategories: string[];
    isSuccessfulEmpty: boolean;
    preserveRows: boolean;
    canRetry: boolean;
    identity: Availability['identity'];
  };
  rows: Array<{ id: string }>;
};

type Ledger = {
  begin(sessionId: string): number;
  reload(sessionId: string): number;
  get(sessionId: string): { reading: Application['reading']; rows: Array<{ id: string }> } | null;
  accept(sessionId: string, chain: number, page: any): Application;
};

type Leg = {
  leg: string;
  phase: string;
  applied: boolean;
  reason: string;
  messageCount: number;
  unique: boolean;
  errorCategories: string[];
  isSuccessfulEmpty: boolean;
  preserveRows: boolean;
  canRetry: boolean;
  rowsPreserved?: boolean;
  anchorPreserved?: boolean;
};

const legs: Leg[] = [];
const reportExtras: Record<string, unknown> = {};
const REPORT_PATH = process.env.TRANSCRIPT_SOURCE_ACCESS_REPORT
  ?? path.join(os.tmpdir(), 'transcript-source-access-regression-report.json');

// ── fixtures ───────────────────────────────────────────────────────────────

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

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
  return Array.from(
    { length: count },
    (_, index) => claudeRow(providerSessionId, `${prefix}-${index}`, `message ${index}`, index),
  ).join('\n') + '\n';
}

function createClaudeSession(sessionId: string, jsonlPath: string, projectDirectory: string): void {
  sessionsDb.createSession(
    sessionId,
    'claude',
    projectDirectory,
    `source access ${sessionId}`,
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

function ids(rows: Array<{ id: string }>): string[] {
  return rows.map((row) => String(row.id));
}

function unique(rows: Array<{ id: string }>): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row.id);
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function legOf(name: string, application: Application): Leg {
  return {
    leg: name,
    phase: application.reading.phase,
    applied: application.applied,
    reason: application.reason,
    messageCount: application.rows.length,
    unique: unique(application.rows),
    errorCategories: application.reading.errorCategories,
    isSuccessfulEmpty: application.reading.isSuccessfulEmpty,
    preserveRows: application.reading.preserveRows,
    canRetry: application.reading.canRetry,
  };
}

// ── leg 1: available, and a genuinely empty source is the only empty success ─

test('available source: the pane applies the page and exposes its availability', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-available-'));
  const sessionId = 'sa-available';
  const emptySessionId = 'sa-empty';
  const transcriptPath = path.join(directory, 'available.jsonl');
  const emptyPath = path.join(directory, 'empty.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 4), 'utf8');
    await writeFile(emptyPath, '', 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      createClaudeSession(emptySessionId, emptyPath, directory);
      const ledger = createLedger();

      const page = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      // The page the browser receives carries the contract.
      const availability = page.sourceAvailability as Availability;
      assert.deepEqual(Object.keys(availability).sort(), ['emptyIsAuthoritative', 'identity', 'readErrors', 'state']);
      assert.equal(availability.state, 'available');
      assert.deepEqual(availability.readErrors, []);

      const applied = ledger.accept(sessionId, ledger.begin(sessionId), page);
      assert.equal(applied.applied, true);
      assert.equal(applied.reason, 'applied');
      assert.equal(applied.reading.phase, 'available');
      assert.equal(applied.reading.isSuccessfulEmpty, false);
      assert.equal(applied.rows.length, 4);
      assert.equal(unique(applied.rows), true);
      assert.deepEqual(applied.reading.identity, availability.identity);
      legs.push(legOf('available', applied));

      // Control: a genuinely empty (zero-byte) transcript IS an empty success —
      // the discriminator is not vacuous.
      const emptyPage = await composedSessionsService.fetchHistory(emptySessionId, { limit: 20, offset: 0 });
      const emptyApplied = ledger.accept(emptySessionId, ledger.begin(emptySessionId), emptyPage);
      assert.equal(emptyApplied.reason, 'applied-empty');
      assert.equal(emptyApplied.reading.phase, 'available');
      assert.equal(emptyApplied.reading.isSuccessfulEmpty, true);
      assert.equal(emptyApplied.rows.length, 0);
      reportExtras.legitimateEmpty = emptyApplied;

      // The browser's receive type carries the contract, not a second copy of
      // the transcript.
      reportExtras.mirror = {
        availabilityKeys: Object.keys(availability).sort(),
        availabilityHasMessages: 'messages' in availability,
        readingKeys: Object.keys(applied.reading).sort(),
        readingHasRows: 'rows' in applied.reading,
      };
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 2: deleted source never erases the anchored rows ────────────────────

test('deleted source: never an empty transcript, and the anchored rows survive', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-deleted-'));
  const sessionId = 'sa-deleted';
  const transcriptPath = path.join(directory, 'deleted.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const ledger = createLedger();

      const before = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      const applied = ledger.accept(sessionId, ledger.begin(sessionId), before);
      const anchoredIds = ids(applied.rows);
      assert.equal(anchoredIds.length, 3);

      await unlink(transcriptPath);

      const missingPage = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      const missing = ledger.accept(sessionId, ledger.begin(sessionId), missingPage);
      assert.equal(missing.applied, false, 'a missing reading must not replace the pane');
      assert.equal(missing.reason, 'not-available');
      assert.equal(missing.reading.phase, 'missing');
      assert.ok(missing.reading.errorCategories.includes('transcript-missing'));
      assert.equal(missing.reading.isSuccessfulEmpty, false);
      assert.equal(missing.reading.canRetry, true);
      assert.deepEqual(ids(missing.rows), anchoredIds, 'the anchored rows are preserved exactly');

      const leg = legOf('deleted', missing);
      leg.rowsPreserved = missing.rows.length === 3;
      leg.anchorPreserved = ids(missing.rows)[0] === anchoredIds[0];
      legs.push(leg);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 3: loading / partial in-flight readings are distinct ────────────────

test('loading and partial: in-flight readings are distinct from an empty page', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-inflight-'));
  const loadingId = 'sa-loading';
  const partialId = 'sa-partial';
  const loadingPath = path.join(directory, 'loading.jsonl');
  const partialPath = path.join(directory, 'partial.jsonl');
  try {
    await writeFile(partialPath, transcriptRows(partialId, 3), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(loadingId, loadingPath, directory);
      createClaudeSession(partialId, partialPath, directory);
      const ledger = createLedger();

      // A run is in flight and the source file does not exist yet -> `loading`.
      const loadingSubject = subjectFor(loadingId);
      const loading = await readTranscriptSourceForPage({
        identity: loadingSubject.identity,
        capability: loadingSubject.capability,
        running: true,
        loadPage: () => baseSessions.fetchHistory(loadingId, { limit: 20, offset: 0 }),
      });
      const loadingApplied = ledger.accept(loadingId, ledger.begin(loadingId), {
        ...loading.page,
        sourceAvailability: loading.sourceAvailability,
      });
      assert.equal(loadingApplied.reading.phase, 'loading');
      assert.equal(loadingApplied.applied, false);
      assert.equal(loadingApplied.reading.isSuccessfulEmpty, false);
      assert.equal(loadingApplied.reading.preserveRows, true);
      assert.equal(loadingApplied.reading.canRetry, false);
      legs.push(legOf('loading', loadingApplied));

      // A run is in flight and the source already has rows -> `partial`.
      const partialSubject = subjectFor(partialId);
      const partial = await readTranscriptSourceForPage({
        identity: partialSubject.identity,
        capability: partialSubject.capability,
        running: true,
        loadPage: () => baseSessions.fetchHistory(partialId, { limit: 20, offset: 0 }),
      });
      const partialApplied = ledger.accept(partialId, ledger.begin(partialId), {
        ...partial.page,
        sourceAvailability: partial.sourceAvailability,
      });
      assert.equal(partialApplied.reading.phase, 'partial');
      assert.equal(partialApplied.applied, true);
      assert.equal(partialApplied.reading.isSuccessfulEmpty, false);
      assert.equal(partialApplied.rows.length, 3);
      assert.equal(unique(partialApplied.rows), true);
      legs.push(legOf('partial', partialApplied));
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 4: a superseded request chain never mutates the active page ─────────

test('stale response: a superseded chain never mutates the active page', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-stale-'));
  const sessionId = 'sa-stale';
  const transcriptPath = path.join(directory, 'stale.jsonl');
  try {
    await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');

    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const ledger = createLedger();

      const firstChain = ledger.begin(sessionId);
      const page = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      const applied = ledger.accept(sessionId, firstChain, page);
      const activeIds = ids(applied.rows);
      assert.equal(activeIds.length, 3);

      // An explicit retry opens a NEW chain; the older chain's response is now stale.
      ledger.begin(sessionId);
      const stale = ledger.accept(sessionId, firstChain, page);
      assert.equal(stale.applied, false);
      assert.equal(stale.reason, 'stale-chain');
      assert.deepEqual(ids(stale.rows), activeIds, 'the active page is unchanged');

      const leg = legOf('stale-chain', stale);
      leg.rowsPreserved = stale.rows.length === 3;
      legs.push(leg);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── leg 5: restored source + reload/reactivation never duplicate ids ────────

test('restored source: explicit retry and reload recover with no duplicate message ids', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-access-restored-'));
  const sessionId = 'sa-restored';
  const transcriptPath = path.join(directory, 'restored.jsonl');
  try {
    await withIsolatedDatabase(async () => {
      createClaudeSession(sessionId, transcriptPath, directory);
      const ledger = createLedger();

      // Missing first: nothing is drawn as a successful empty page.
      const missingPage = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      const missing = ledger.accept(sessionId, ledger.begin(sessionId), missingPage);
      assert.equal(missing.reading.phase, 'missing');
      assert.equal(missing.applied, false);
      assert.equal(missing.rows.length, 0);

      // The source comes back; only the explicit retry (a new chain) reads it.
      await writeFile(transcriptPath, transcriptRows(sessionId, 3), 'utf8');
      const retryPage = await composedSessionsService.fetchHistory(sessionId, { limit: 20, offset: 0 });
      const retry = ledger.accept(sessionId, ledger.begin(sessionId), retryPage);
      assert.equal(retry.applied, true);
      assert.equal(retry.reading.phase, 'available');
      assert.equal(retry.rows.length, 3);
      assert.equal(unique(retry.rows), true);
      const anchorId = ids(retry.rows)[0];
      legs.push({ ...legOf('restored', retry), anchorPreserved: ids(retry.rows)[0] === anchorId });

      // A reload/reactivation re-read is a new chain; the anchored row stays and
      // the overlapping rows are merged by id, never duplicated.
      const reload = ledger.accept(sessionId, ledger.reload(sessionId), retryPage);
      assert.equal(reload.applied, true);
      assert.equal(reload.reading.phase, 'available');
      assert.equal(reload.rows.length, 3);
      assert.equal(unique(reload.rows), true);
      assert.equal(ids(reload.rows)[0], anchorId);
      legs.push({ ...legOf('reload', reload), anchorPreserved: ids(reload.rows)[0] === anchorId });

      // Duplicate-row defense: a page that names an id twice is still drawn once.
      const duplicated = {
        ...retryPage,
        messages: [...retryPage.messages, { ...retryPage.messages[0] }],
      };
      const deduped = ledger.accept(sessionId, ledger.reload(sessionId), duplicated);
      assert.equal(deduped.applied, true);
      assert.equal(deduped.rows.length, 3);
      assert.equal(unique(deduped.rows), true);
      legs.push({ ...legOf('duplicate-row', deduped), anchorPreserved: ids(deduped.rows)[0] === anchorId });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// ── the regression ledger is complete ──────────────────────────────────────

after(async () => {
  const names = new Set(legs.map((leg) => leg.leg));
  const expected = ['available', 'deleted', 'loading', 'partial', 'stale-chain', 'restored', 'reload', 'duplicate-row'];
  for (const name of expected) {
    assert.ok(names.has(name), `the source-access regression must record the ${name} leg`);
  }
  for (const leg of legs) {
    if (leg.leg === 'available' || leg.leg === 'partial' || leg.leg === 'restored' || leg.leg === 'reload' || leg.leg === 'duplicate-row') continue;
    assert.equal(leg.isSuccessfulEmpty, false, `${leg.leg}: a non-available reading must never be a successful empty`);
    assert.equal(leg.unique, true, `${leg.leg}: rows must carry no duplicate ids`);
  }

  const report = {
    task: 'gap-transcript-source-access-regression',
    goalAc: 'AC-553',
    legs,
    ...reportExtras,
  };
  await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`transcript-source-access-regression: report written to ${REPORT_PATH}`);
});
