/**
 * The transcript source-availability contract (GOAL-069 follow-up).
 *
 * The browsing/semantic/anchor behaviour is already covered by the GOAL-069
 * criteria. This file answers one narrower question: does a transcript read tell
 * "there is nothing here" apart from "we could not look"?
 *
 *  · the pure resolver maps a full reading to exactly one of the seven closed
 *    states, with the matching error category, and only marks an empty page
 *    authoritative when the source was read and is genuinely empty;
 *  · the filesystem probe distinguishes present / absent / not-a-file /
 *    unreadable (a mode-000 file still stats, so readability is a separate read);
 *  · the REAL read path — `sessionsService.fetchHistory` as composed by the
 *    sessions barrel — attaches the contract, and a missing / unreadable source
 *    never comes back as an authoritative empty transcript while a legitimately
 *    empty one does.
 *
 * The contract module is reached by a runtime absolute-path import, not a static
 * deep edge: `boundaries/dependencies` requires cross-module imports go through
 * `server/modules/providers/index.ts`, and that barrel does not publish the pure
 * leaf. `sessionsService` itself does go through the providers barrel.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/observation/tests/transcript-source-availability.test.ts
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

async function importAbsolute(relativePath: string): Promise<Record<string, unknown>> {
  return import(pathToFileURL(path.join(REPO_ROOT, relativePath)).href) as Promise<Record<string, unknown>>;
}

type FileProbe = { status: string; code?: string };
type ReadProbe = { status: string; messageCount?: number; code?: string; detail?: string };
type Reading = {
  identity: {
    provider: string;
    providerSessionId: string | null;
    transcriptPath: string | null;
    fileBacked: boolean;
  };
  capability: 'present' | 'missing';
  file: FileProbe;
  read: ReadProbe;
  running: boolean;
  stale?: boolean;
};
type Availability = {
  state: string;
  identity: Reading['identity'];
  readErrors: Array<{ category: string; code: string; detail: string }>;
  emptyIsAuthoritative: boolean;
};

// Evaluating the registry installs the provider port the read path resolves through.
await importAbsolute('server/modules/providers/provider.registry.ts');
const contract = await importAbsolute(
  'server/modules/providers/services/sessions/transcript-source-availability.ts',
);
const resolve = contract.resolveTranscriptSourceAvailability as (reading: Reading) => Availability;
const probe = contract.probeTranscriptSourceFile as (transcriptPath: string | null) => Promise<FileProbe>;
const SOURCE_STATES = contract.TRANSCRIPT_SOURCE_STATES as readonly string[];
const ERROR_CATEGORIES = contract.TRANSCRIPT_SOURCE_ERROR_CATEGORIES as readonly string[];

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-db-'));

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

function reading(overrides: Partial<Reading> = {}): Reading {
  return {
    identity: {
      provider: 'claude',
      providerSessionId: 'native-1',
      transcriptPath: '/tmp/native-1.jsonl',
      fileBacked: true,
    },
    capability: 'present',
    file: { status: 'present' },
    read: { status: 'ok', messageCount: 3 },
    running: false,
    ...overrides,
  };
}

test('the resolver maps every reading to exactly one of the seven closed states', () => {
  const fixtures: Array<[string, Reading, string]> = [
    ['available', reading(), 'available'],
    ['loading', reading({ running: true, read: { status: 'ok', messageCount: 0 } }), 'loading'],
    ['loading-awaiting-file', reading({ running: true, file: { status: 'absent', code: 'ENOENT' } }), 'loading'],
    ['partial', reading({ running: true, read: { status: 'ok', messageCount: 2 } }), 'partial'],
    ['stale', reading({ stale: true }), 'stale'],
    ['missing', reading({ file: { status: 'absent', code: 'ENOENT' } }), 'missing'],
    ['unavailable-capability', reading({ capability: 'missing' }), 'unavailable'],
    ['unavailable-unreadable', reading({ file: { status: 'unreadable', code: 'EACCES' } }), 'unavailable'],
    ['unknown-unbound', reading({ identity: { provider: 'claude', providerSessionId: null, transcriptPath: null, fileBacked: true } }), 'unknown'],
    ['unknown-unprobed', reading({ file: { status: 'not-probed' }, read: { status: 'not-attempted' } }), 'unknown'],
  ];

  for (const [label, input, expected] of fixtures) {
    const result = resolve(input);
    assert.equal(result.state, expected, `${label} should resolve to ${expected}`);
    assert.ok(SOURCE_STATES.includes(result.state), `${label} used a state outside the closed vocabulary`);
    assert.equal(result.identity.provider, input.identity.provider, `${label} must keep source identity`);
    if (result.state !== 'available' && result.state !== 'loading' && result.state !== 'partial') {
      assert.ok(result.readErrors.length > 0, `${label} (${result.state}) must carry a read error`);
      for (const error of result.readErrors) {
        assert.ok(ERROR_CATEGORIES.includes(error.category), `${label} used an error category outside the vocabulary`);
      }
    }
  }

  const seen = new Set(fixtures.map(([, input]) => resolve(input).state));
  assert.deepEqual([...seen].sort(), [...SOURCE_STATES].sort());
});

test('only an available, actually-read, genuinely empty source marks the empty page authoritative', () => {
  const empty = resolve(reading({ read: { status: 'ok', messageCount: 0 } }));
  assert.equal(empty.state, 'available');
  assert.equal(empty.emptyIsAuthoritative, true);

  const nonEmpty = resolve(reading({ read: { status: 'ok', messageCount: 4 } }));
  assert.equal(nonEmpty.state, 'available');
  assert.equal(nonEmpty.emptyIsAuthoritative, false);

  for (const input of [
    reading({ file: { status: 'absent', code: 'ENOENT' }, read: { status: 'ok', messageCount: 0 } }),
    reading({ file: { status: 'unreadable', code: 'EACCES' }, read: { status: 'ok', messageCount: 0 } }),
    reading({ running: true, read: { status: 'ok', messageCount: 0 } }),
    reading({ capability: 'missing' }),
  ]) {
    assert.equal(
      resolve(input).emptyIsAuthoritative,
      false,
      `an empty page from ${resolve(input).state} must not be authoritative`,
    );
  }
});

test('the filesystem probe separates present, missing, not-a-file and unreadable', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-probe-'));
  const filePath = path.join(directory, 'transcript.jsonl');
  const missingPath = path.join(directory, 'does-not-exist.jsonl');
  const subdirectory = path.join(directory, 'as-a-directory');
  try {
    await writeFile(filePath, '', 'utf8');
    await mkdir(subdirectory);

    assert.deepEqual(await probe(filePath), { status: 'present' });
    assert.equal((await probe(missingPath)).status, 'absent');
    assert.equal((await probe(subdirectory)).status, 'not-file');

    // A stat on a mode-000 file still succeeds; readability is what must be read.
    await chmod(filePath, 0o000);
    const unreadable = await probe(filePath);
    assert.equal(unreadable.status, 'unreadable');
    assert.equal(typeof unreadable.code, 'string');
    // Sanity: the file still exists, so the reading is about permissions, not absence.
    await stat(filePath);
  } finally {
    await chmod(filePath, 0o600).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test('the real read path: a missing source never looks like an authoritative empty transcript', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-read-'));
  const emptySessionId = 'transcript-source-empty-session';
  const emptyPath = path.join(directory, `${emptySessionId}.jsonl`);
  const missingSessionId = 'transcript-source-missing-session';

  try {
    // A real, existing, zero-byte transcript: this IS a legitimate empty page.
    await writeFile(emptyPath, '', 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createSession(
        emptySessionId,
        'claude',
        path.join(directory, 'project'),
        'Empty transcript',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:10.000Z',
        emptyPath,
      );
      sessionsDb.createSession(
        missingSessionId,
        'claude',
        path.join(directory, 'project'),
        'Missing transcript',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:10.000Z',
        path.join(directory, 'gone.jsonl'),
      );

      const legitEmpty = await sessionsService.fetchHistory(emptySessionId, { limit: 10, offset: 0 });
      assert.equal(legitEmpty.messages.length, 0);
      assert.equal(legitEmpty.total, 0);
      assert.equal(legitEmpty.sourceAvailability.state, 'available');
      assert.equal(legitEmpty.sourceAvailability.emptyIsAuthoritative, true);
      assert.deepEqual(legitEmpty.sourceAvailability.readErrors, []);

      const missing = await sessionsService.fetchHistory(missingSessionId, { limit: 10, offset: 0 });
      assert.equal(missing.messages.length, 0);
      assert.equal(missing.sourceAvailability.state, 'missing');
      assert.equal(missing.sourceAvailability.emptyIsAuthoritative, false);
      assert.equal(missing.sourceAvailability.identity.transcriptPath, path.join(directory, 'gone.jsonl'));
      assert.ok(
        missing.sourceAvailability.readErrors.some((error) => error.category === 'transcript-missing'),
        'a missing source must report the transcript-missing category',
      );

      // The whole point: the two empty message lists are NOT the same reading.
      assert.notEqual(
        legitEmpty.sourceAvailability.state,
        missing.sourceAvailability.state,
        'a legitimate empty page and a missing source must not resolve to the same state',
      );
      assert.notEqual(
        legitEmpty.sourceAvailability.emptyIsAuthoritative,
        missing.sourceAvailability.emptyIsAuthoritative,
        'the empty page is authoritative; the missing source is not',
      );
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the real read path: an unreadable source is unavailable, not empty', { concurrency: false }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-unreadable-'));
  const sessionId = 'transcript-source-unreadable-session';
  const transcriptPath = path.join(directory, `${sessionId}.jsonl`);

  try {
    await writeFile(transcriptPath, '', 'utf8');
    await chmod(transcriptPath, 0o000);

    await withIsolatedDatabase(async () => {
      sessionsDb.createSession(
        sessionId,
        'claude',
        path.join(directory, 'project'),
        'Unreadable transcript',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:10.000Z',
        transcriptPath,
      );

      const page = await sessionsService.fetchHistory(sessionId, { limit: 10, offset: 0 });
      assert.equal(page.messages.length, 0);
      assert.equal(page.sourceAvailability.state, 'unavailable');
      assert.equal(page.sourceAvailability.emptyIsAuthoritative, false);
      assert.ok(
        page.sourceAvailability.readErrors.some(
          (error) => error.category === 'transcript-unreadable',
        ),
        'an unreadable source must report the transcript-unreadable category',
      );
    });
  } finally {
    await chmod(transcriptPath, 0o600).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

test('the filesystem probe used by the read path is the one the contract classifies', async () => {
  // Guard against the composition drifting from the pure contract: feed a real
  // probe result straight through the resolver and read the same state.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'transcript-source-compose-'));
  const present = path.join(directory, 'present.jsonl');
  const absent = path.join(directory, 'absent.jsonl');
  try {
    await writeFile(present, '', 'utf8');
    const files: Array<[string, FileProbe, string]> = [
      ['present', await probe(present), 'available'],
      ['absent', await probe(absent), 'missing'],
    ];
    for (const [label, file, expected] of files) {
      const state = resolve(reading({ file, read: { status: 'ok', messageCount: 0 } })).state;
      assert.equal(state, expected, `${label} probe should classify as ${expected}`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
