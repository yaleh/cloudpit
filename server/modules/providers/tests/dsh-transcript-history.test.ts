/**
 * dsh provider M3 — transcript history.
 *
 * Pins the `compression:none` vN JSONL read surface: physical generation
 * parsing, event normalization (title, timestamps, tool pairing, usage), torn
 * tails, duplicate/unknown events, explicit zstd unsupported behavior, and the
 * root-isolated sessions provider + synchronizer exercised through the provider
 * read path (`IProviderSessions` / `IProviderSessionSynchronizer`) and through
 * the real `sessionSynchronizerService`.
 *
 * Everything runs against throwaway roots and a throwaway DATABASE_PATH, so the
 * suite needs no real `dsh` install, no credential, and never touches `~/.dsh`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-transcript-history.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { closeConnection, initializeDatabase, sessionsDb, userDb } from '@/modules/database/index.js';
import { createDshSessionArtifactStrategy } from
  '@/modules/providers/list/dsh/sessions/session-artifact-strategy.js';
import {
  DshTranscriptHistoryProvider,
  DshTranscriptSessionSynchronizer,
  DSH_TRANSCRIPT_UNTITLED_SESSION,
} from '@/modules/providers/list/dsh/sessions/session-synchronizer.js';
import {
  DshOwnerSessionsProvider,
  DshSessionsProvider,
} from '@/modules/providers/list/dsh/sessions.js';
import {
  normalizeDshTranscript,
  proseEntriesOf,
  readDshTranscriptMessage,
} from '@/modules/providers/list/dsh/sessions/transcript-normalizer.js';
import {
  DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON,
  listDshTranscriptGenerationFiles,
  readDshTranscriptDirectory,
  readDshTranscriptFile,
} from '@/modules/providers/list/dsh/sessions/transcript-reader.js';
import { createDshSettingsSource } from '@/modules/providers/list/dsh/dsh-settings-service.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionSynchronizerService } from '@/modules/providers/services/sessions/session-synchronizer.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import {
  installProviderRegistryPort,
  readProviderRegistryPort,
  type ProviderRegistryPort,
} from '@/shared/ports/provider-registry.port.js';
import type { AnyRecord } from '@/shared/types.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(
  TEST_DIRECTORY,
  'fixtures',
  'dsh-transcript-history-v1.jsonl',
);

const FIXTURE_SESSION_ID = 'dsh-transcript-fixture';
const FIXTURE_WORKSPACE = '/tmp/dsh-transcript-workspace';
const FIXTURE_TITLE = 'Fixture transcript history';

type Sandbox = {
  dir: string;
  sessionsRoot: string;
  dispose: () => Promise<void>;
};

const createSandbox = async (prefix: string): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  const sessionsRoot = path.join(dir, 'sessions');
  await mkdir(sessionsRoot, { recursive: true });
  return { dir, sessionsRoot, dispose: () => rm(dir, { recursive: true, force: true }) };
};

const withDatabase = async <T>(run: () => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox('dsh-transcript-db-');
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'dsh.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await sandbox.dispose();
  }
};

/** `<sessionsRoot>/--<cwd>--/<sessionId>/<filename>` (the measured layout). */
const sessionDirectory = (
  sandbox: Sandbox,
  sessionId: string,
  cwdDirectory = '--tmp-dsh-transcript-workspace--',
): string => path.join(sandbox.sessionsRoot, cwdDirectory, sessionId);

const writeJournal = async (
  sandbox: Sandbox,
  sessionId: string,
  filename: string,
  content: string,
): Promise<string> => {
  const directory = sessionDirectory(sandbox, sessionId);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, filename);
  await writeFile(filePath, content, 'utf8');
  return filePath;
};

const sessionHeader = (
  id: string,
  version: number,
  createdAt: number,
): AnyRecord => ({
  type: 'session',
  version,
  id,
  createdAt,
  cwd: FIXTURE_WORKSPACE,
  isSeeded: false,
  delegationDepth: 0,
});

const journalText = (header: AnyRecord, rows: AnyRecord[], trailingNewline = true): string => {
  const lines = [header, ...rows].map((row) => JSON.stringify(row));
  return lines.join('\n') + (trailingNewline ? '\n' : '');
};

const parseRows = (text: string): AnyRecord[] => text
  .split('\n')
  .flatMap((line) => {
    if (line.trim() === '') {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(line);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? [parsed as AnyRecord]
        : [];
    } catch {
      return [];
    }
  });

const withInstalledPort = async <T>(
  provider: IProvider,
  run: () => Promise<T> | T,
): Promise<T> => {
  // Read the installed port inside the test body: the registry installs itself
  // at the bottom of its own module body, and this file sits inside a module
  // cycle, so a top-level read can run before that line. `providerRegistry` is
  // the same object that line installs.
  let installation: ProviderRegistryPort;
  try {
    installation = readProviderRegistryPort();
  } catch {
    installation = providerRegistry;
  }
  installProviderRegistryPort({
    listProviders: () => [provider],
    resolveProvider: (providerId: string) => {
      if (providerId !== provider.id) {
        throw new Error(`unexpected provider ${providerId}`);
      }
      return provider;
    },
  });
  try {
    return await run();
  } finally {
    installProviderRegistryPort(installation);
  }
};

test('versioned JSONL parsing, titles/timestamps, tool pairing, torn tail and duplicates', async () => {
  const sandbox = await createSandbox('dsh-transcript-parse-');
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const journalPath = await writeJournal(
      sandbox,
      FIXTURE_SESSION_ID,
      'session.v1.jsonl',
      fixture,
    );

    const files = await listDshTranscriptGenerationFiles(path.dirname(journalPath));
    assert.deepEqual(
      files.map((file) => `${path.basename(file.filePath)}:${file.version}:${file.compression}`),
      ['session.v1.jsonl:1:none'],
    );

    const reading = await readDshTranscriptDirectory(path.dirname(journalPath));
    assert.equal(reading.status, 'ok', 'the committed fixture must read');
    if (reading.status !== 'ok') {
      return;
    }

    assert.equal(reading.generations.length, 1);
    assert.deepEqual(reading.generations.map((generation) => generation.version), [1]);
    const current = reading.generations[0];
    assert.equal(current.header.id, FIXTURE_SESSION_ID);
    assert.equal(current.header.cwd, FIXTURE_WORKSPACE);
    assert.equal(current.header.createdAt, new Date(1796893000000).toISOString());

    // Torn tail: the final record has no newline and is an unflushed fragment.
    assert.equal(current.diagnostics.tornTail, true);
    // The duplicated physical line is one event, first wins.
    assert.deepEqual(current.diagnostics.duplicateSeqs, [4]);
    assert.deepEqual(current.diagnostics.conflictingDuplicateSeqs, []);
    assert.deepEqual(current.diagnostics.sequenceGaps, []);
    // The opaque plugin record carried `ignorable: true`.
    assert.deepEqual(current.diagnostics.ignoredUnknownTypes, ['plugin:fixture/telemetry']);
    // seq 0..8 survive (the ignorable plugin record is skipped, not rendered);
    // the torn seq 10 fragment is dropped, never fabricated.
    assert.deepEqual(current.events.map((event) => event.seq), [0, 1, 2, 3, 4, 5, 6, 7, 8]);

    const transcript = normalizeDshTranscript(reading, { sessionId: FIXTURE_SESSION_ID });
    assert.equal(transcript.title?.text, FIXTURE_TITLE, 'the latest session/title wins');
    assert.equal(transcript.title?.sourceKind, 'provider');
    assert.equal(transcript.title?.timestamp, new Date(1796893000200).toISOString());
    assert.equal(transcript.createdAt, new Date(1796893000000).toISOString());
    assert.equal(transcript.updatedAt, new Date(1796893004000).toISOString());
    assert.deepEqual(transcript.generations, [1]);
    assert.equal(transcript.generationTransitions, 0);

    // Tool pairing: the dedicated tool/call pairs with its tool/result.
    const toolUse = transcript.entries.find((entry) => entry.kind === 'tool_use');
    const toolResult = transcript.entries.find((entry) => entry.kind === 'tool_result');
    assert.ok(toolUse && toolUse.kind === 'tool_use');
    assert.equal(toolUse.toolId, 'call-1');
    assert.equal(toolUse.toolName, 'read_file');
    assert.deepEqual(toolUse.toolInput, { path: 'README.md' });
    assert.equal(toolUse.argumentsParsed, true);
    assert.equal(toolUse.pendingResult, false);
    assert.ok(toolResult && toolResult.kind === 'tool_result');
    assert.equal(toolResult.paired, true);
    assert.equal(toolResult.isError, false);
    assert.match(toolResult.content, /Fixture readme/);
    // The assistant message's inline tool-call block must not double-emit a call.
    assert.equal(transcript.entries.filter((entry) => entry.kind === 'tool_use').length, 1);
    assert.equal(transcript.diagnostics.unpairedToolResults, 0);
    assert.equal(transcript.diagnostics.pendingToolCalls, 0);

    // Thinking is its own kind, never prose.
    assert.equal(transcript.entries.some((entry) => entry.kind === 'thinking'), true);

    // Prose-only: text entries are the conversation's words; tools/thinking stay out.
    const prose = proseEntriesOf(transcript);
    assert.deepEqual(prose.map((entry) => `${entry.role}:${entry.text}`), [
      'user:Please inspect the fixture workspace.',
      'assistant:I will inspect the workspace.',
      'assistant:The readme is a sanitized fixture.',
    ]);
    assert.ok(prose.every((entry) => !entry.text.includes('{')), 'prose must not be raw JSON');

    // Usage: missing optional counters are omitted, never synthesized as 0.
    assert.ok(transcript.usage);
    assert.equal(transcript.usage.inputTokens, 19);
    assert.equal(transcript.usage.outputTokens, 43);
    assert.equal(transcript.usage.calls, 2);
    assert.equal('totalTokens' in transcript.usage, false, 'only one reading carried it');
    assert.deepEqual(transcript.diagnostics.partialUsageFields, ['totalTokens']);

    // The narrow prose path accepts human user/assistant rows only.
    const rows = parseRows(fixture);
    const userRow = rows.find((row) => row.type === 'user/message');
    const assistantRow = rows.find((row) => row.type === 'assistant/message');
    const toolCallRow = rows.find((row) => row.type === 'tool/call');
    assert.ok(userRow && assistantRow && toolCallRow);
    assert.deepEqual(readDshTranscriptMessage(userRow), {
      role: 'user',
      text: 'Please inspect the fixture workspace.',
      timestamp: new Date(1796893001000).toISOString(),
    });
    assert.equal(readDshTranscriptMessage(assistantRow)?.text, 'I will inspect the workspace.');
    assert.equal(readDshTranscriptMessage(toolCallRow), null);

    // The provider read path projects the same vocabulary.
    const provider = new DshTranscriptHistoryProvider({ sessionsRoot: sandbox.sessionsRoot });
    const userMessages = provider.normalizeMessage(userRow, FIXTURE_SESSION_ID);
    assert.equal(userMessages.length, 1);
    assert.equal(userMessages[0].kind, 'text');
    assert.equal(userMessages[0].role, 'user');
    const toolMessages = provider.normalizeMessage(toolCallRow, FIXTURE_SESSION_ID);
    assert.equal(toolMessages.length, 1);
    assert.equal(toolMessages[0].kind, 'tool_use');
    assert.equal(toolMessages[0].toolId, 'call-1');
  } finally {
    await sandbox.dispose();
  }
});

test('generation boundaries reset pairing; a result never pairs across a generation', async () => {
  const sandbox = await createSandbox('dsh-transcript-generations-');
  try {
    const sessionId = 'dsh-generations';
    await writeJournal(sandbox, sessionId, 'session.jsonl', journalText(sessionHeader(sessionId, 0, 1796893100000), [
      {
        type: 'assistant/message',
        seq: 0,
        time: 1796893101000,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'g0-assistant',
            role: 'assistant',
            source: { kind: 'model' },
            content: [{ type: 'text', text: 'Before the format upgrade.' }],
          },
          stream: [],
        },
        surfaceOp: 'append',
      },
      {
        type: 'tool/call',
        seq: 1,
        time: 1796893101100,
        data: { turn: 1, step: 1, callId: 'call-cross', name: 'read_file', arguments: '{}' },
      },
    ]));
    await writeJournal(sandbox, sessionId, 'session.v1.jsonl', journalText(sessionHeader(sessionId, 1, 1796893100000), [
      {
        type: 'tool/result',
        seq: 0,
        time: 1796893102000,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'g1-tool-result',
            role: 'tool',
            source: { kind: 'tool', callId: 'call-cross' },
            content: [{ type: 'text', text: 'result after upgrade' }],
            toolCallId: 'call-cross',
            isError: false,
          },
        },
        surfaceOp: 'append',
      },
      {
        type: 'user/message',
        seq: 1,
        time: 1796893103000,
        data: {
          id: 'g1-user',
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Continue.' }],
        },
        surfaceOp: 'append',
      },
    ]));

    const reading = await readDshTranscriptDirectory(
      path.dirname(path.join(sessionDirectory(sandbox, sessionId), 'session.jsonl')),
    );
    assert.equal(reading.status, 'ok', 'two plaintext generations are readable');
    if (reading.status !== 'ok') {
      return;
    }
    assert.deepEqual(reading.generations.map((generation) => generation.version), [0, 1]);

    const transcript = normalizeDshTranscript(reading);
    assert.deepEqual(transcript.generations, [0, 1]);
    assert.equal(transcript.generationTransitions, 1);
    assert.equal(transcript.entries[0].timestamp, new Date(1796893101000).toISOString());

    const result = transcript.entries.find((entry) => entry.kind === 'tool_result');
    assert.ok(result && result.kind === 'tool_result');
    assert.equal(result.paired, false, 'a result may not pair with a pre-boundary call');
    assert.equal(transcript.diagnostics.generationCrossingPairs, 1);
    const call = transcript.entries.find((entry) => entry.kind === 'tool_use');
    assert.ok(call && call.kind === 'tool_use');
    assert.equal(call.pendingResult, true);
    assert.equal(transcript.diagnostics.pendingToolCalls, 1);

    // Creating the same session's v0 was superseded by the current generation:
    // the indexer records the current generation's file.
    await withDatabase(async () => {
      const synchronizer = new DshTranscriptSessionSynchronizer({ sessionsRoot: sandbox.sessionsRoot });
      assert.equal(await synchronizer.synchronize(), 1);
      const row = sessionsDb.getSessionByProviderSessionId(sessionId);
      assert.ok(row);
      assert.match(row.jsonl_path ?? '', /session\.v1\.jsonl$/);
    });
  } finally {
    await sandbox.dispose();
  }
});

test('zstd generations are an explicit unsupported outcome; the current generation decides', async () => {
  const sandbox = await createSandbox('dsh-transcript-zstd-');
  try {
    const zstdOnly = await writeJournal(
      sandbox,
      'dsh-zstd-only',
      'session.v1.jsonl.zstd',
      'not-a-real-frame',
    );
    const zstdReading = await readDshTranscriptFile(zstdOnly);
    assert.equal(zstdReading.status, 'unsupported');
    if (zstdReading.status === 'unsupported') {
      assert.equal(zstdReading.compression, 'zstd');
      assert.equal(zstdReading.reason, DSH_TRANSCRIPT_ZSTD_UNSUPPORTED_REASON);
    }
    const directoryReading = await readDshTranscriptDirectory(path.dirname(zstdOnly));
    assert.equal(directoryReading.status, 'unsupported');
    assert.equal('events' in directoryReading, false, 'no decompressed content may leak');

    // A newer compressed current generation makes the whole transcript unsupported,
    // even when an older plaintext generation still exists.
    const mixedId = 'dsh-zstd-mixed';
    await writeJournal(sandbox, mixedId, 'session.v1.jsonl', journalText(sessionHeader(mixedId, 1, 1796893200000), []));
    await writeJournal(sandbox, mixedId, 'session.v2.jsonl.zstd', 'not-a-real-frame');
    const mixed = await readDshTranscriptDirectory(sessionDirectory(sandbox, mixedId));
    assert.equal(mixed.status, 'unsupported');
    if (mixed.status === 'unsupported') {
      assert.equal(mixed.compression, 'zstd');
    }

    await withDatabase(async () => {
      const synchronizer = new DshTranscriptSessionSynchronizer({ sessionsRoot: sandbox.sessionsRoot });
      assert.equal(await synchronizer.synchronizeFile(zstdOnly), null);
      assert.equal(await synchronizer.synchronize(), 0);
      assert.equal(sessionsDb.getSessionByProviderSessionId('dsh-zstd-only'), null);
      assert.equal(sessionsDb.getSessionByProviderSessionId(mixedId), null);
    });
  } finally {
    await sandbox.dispose();
  }
});

test('unknown event handling mirrors the persisted ignorable rule; mid-file corruption fails closed', async () => {
  const sandbox = await createSandbox('dsh-transcript-unknown-');
  try {
    const requiredId = 'dsh-unknown-required';
    const required = await writeJournal(sandbox, requiredId, 'session.v1.jsonl', journalText(
      sessionHeader(requiredId, 1, 1796893300000),
      [{ type: 'future/required-linearization', seq: 0, time: 1796893301000, data: { opaque: true } }],
    ));
    const requiredReading = await readDshTranscriptFile(required, 1);
    assert.equal(requiredReading.status, 'unsupported');
    if (requiredReading.status === 'unsupported') {
      assert.equal(requiredReading.reason, 'required-unknown-event:future/required-linearization');
    }

    const ignorableId = 'dsh-unknown-ignorable';
    const ignorable = await writeJournal(sandbox, ignorableId, 'session.v1.jsonl', journalText(
      sessionHeader(ignorableId, 1, 1796893300000),
      [
        {
          type: 'future/report',
          seq: 0,
          time: 1796893301000,
          data: { opaque: true },
          ignorable: true,
        },
        {
          type: 'user/message',
          seq: 1,
          time: 1796893302000,
          data: {
            id: 'unknown-user',
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'Still readable.' }],
          },
          surfaceOp: 'append',
        },
      ],
    ));
    const ignorableReading = await readDshTranscriptFile(ignorable, 1);
    assert.equal(ignorableReading.status, 'ok');
    if (ignorableReading.status === 'ok') {
      assert.deepEqual(ignorableReading.generation.diagnostics.ignoredUnknownTypes, ['future/report']);
      assert.equal(ignorableReading.generation.events.length, 1);
    }

    // Mid-file corruption is not a torn tail: the file terminates with a newline.
    const corruptId = 'dsh-corrupt-middle';
    const corrupt = await writeJournal(sandbox, corruptId, 'session.v1.jsonl', journalText(
      sessionHeader(corruptId, 1, 1796893300000),
      [{ type: 'turn/start', seq: 0, time: 1796893301000, data: { turn: 1 } }],
    ) + '{"broken\n' + JSON.stringify({
      type: 'turn/end',
      seq: 1,
      time: 1796893303000,
      data: { turn: 1, reason: { kind: 'stop' } },
    }) + '\n');
    const corruptReading = await readDshTranscriptFile(corrupt, 1);
    assert.equal(corruptReading.status, 'malformed');
    if (corruptReading.status === 'malformed') {
      assert.equal(corruptReading.reason, 'malformed-jsonl-row');
    }

    // A conflicting duplicate keeps the first row and names the conflict.
    const conflictId = 'dsh-duplicate-conflict';
    const conflict = await writeJournal(sandbox, conflictId, 'session.v1.jsonl', journalText(
      sessionHeader(conflictId, 1, 1796893300000),
      [
        { type: 'turn/start', seq: 0, time: 1796893301000, data: { turn: 1 } },
        { type: 'turn/start', seq: 0, time: 1796893301000, data: { turn: 2 } },
      ],
    ));
    const conflictReading = await readDshTranscriptFile(conflict, 1);
    assert.equal(conflictReading.status, 'ok');
    if (conflictReading.status === 'ok') {
      assert.deepEqual(conflictReading.generation.diagnostics.conflictingDuplicateSeqs, [0]);
      assert.deepEqual(conflictReading.generation.events.map((event) => event.data), [{ turn: 1 }]);
    }
  } finally {
    await sandbox.dispose();
  }
});

test('absent usage stays absent; invalid usage is reported, never zero-filled', async () => {
  const sandbox = await createSandbox('dsh-transcript-usage-');
  try {
    const absentId = 'dsh-usage-absent';
    const absent = await writeJournal(sandbox, absentId, 'session.v1.jsonl', journalText(
      sessionHeader(absentId, 1, 1796893400000),
      [
        {
          type: 'user/message',
          seq: 0,
          time: 1796893401000,
          data: {
            id: 'usage-user',
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'No accounting here.' }],
          },
          surfaceOp: 'append',
        },
        {
          type: 'assistant/message',
          seq: 1,
          time: 1796893402000,
          data: {
            turn: 1,
            step: 1,
            message: {
              id: 'usage-assistant',
              role: 'assistant',
              source: { kind: 'model' },
              content: [{ type: 'text', text: 'Answered without usage.' }],
            },
            stream: [],
          },
          surfaceOp: 'append',
        },
      ],
    ));
    const absentReading = await readDshTranscriptDirectory(path.dirname(absent));
    assert.equal(absentReading.status, 'ok');
    if (absentReading.status !== 'ok') {
      return;
    }
    const absentTranscript = normalizeDshTranscript(absentReading);
    assert.equal('usage' in absentTranscript, false, 'no usage property when none was reported');

    const invalidId = 'dsh-usage-invalid';
    const invalid = await writeJournal(sandbox, invalidId, 'session.v1.jsonl', journalText(
      sessionHeader(invalidId, 1, 1796893400000),
      [{
        type: 'assistant/message',
        seq: 0,
        time: 1796893402000,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'usage-invalid-assistant',
            role: 'assistant',
            source: { kind: 'model' },
            content: [{ type: 'text', text: 'Partial accounting.' }],
          },
          stream: [],
          usage: { inputTokens: 3 },
        },
        surfaceOp: 'append',
      }],
    ));
    const invalidReading = await readDshTranscriptDirectory(path.dirname(invalid));
    assert.equal(invalidReading.status, 'ok');
    if (invalidReading.status === 'ok') {
      const invalidTranscript = normalizeDshTranscript(invalidReading);
      assert.equal('usage' in invalidTranscript, false);
      assert.equal(invalidTranscript.diagnostics.invalidUsageReadings, 1);
    }

    // The provider read path agrees: an absent usage field is not in the result.
    await withDatabase(async () => {
      const synchronizer = new DshTranscriptSessionSynchronizer({ sessionsRoot: sandbox.sessionsRoot });
      await synchronizer.synchronize();
      const provider = new DshTranscriptHistoryProvider({ sessionsRoot: sandbox.sessionsRoot });
      const history = await provider.fetchHistory(absentId);
      assert.equal(history.messages.length, 2);
      assert.equal('tokenUsage' in history, false);
      const missing = await provider.fetchHistory('no-such-session');
      assert.equal(missing.total, 0);
      assert.equal('tokenUsage' in missing, false);
    });
  } finally {
    await sandbox.dispose();
  }
});

test('the provider read path paginates prose while the synchronizer indexes titles', async () => {
  const sandbox = await createSandbox('dsh-transcript-provider-');
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const journalPath = await writeJournal(sandbox, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);

    await withDatabase(async () => {
      const synchronizer = new DshTranscriptSessionSynchronizer({ sessionsRoot: sandbox.sessionsRoot });
      const processed = await synchronizer.synchronize();
      assert.equal(processed, 1);

      const row = sessionsDb.getSessionById(FIXTURE_SESSION_ID);
      assert.ok(row);
      assert.equal(row.provider, 'dsh');
      assert.equal(row.custom_name, FIXTURE_TITLE);
      assert.equal(row.name_source, 'ai');
      assert.equal(row.project_path, FIXTURE_WORKSPACE);
      assert.match(row.jsonl_path ?? '', /session\.v1\.jsonl$/);
      assert.equal(row.created_at, new Date(1796893000000).toISOString());

      const provider = new DshTranscriptHistoryProvider({ sessionsRoot: sandbox.sessionsRoot });
      const history = await provider.fetchHistory(FIXTURE_SESSION_ID);
      assert.equal(history.total, 6);
      assert.equal(history.messages.length, 6);
      assert.equal(history.hasMore, false);
      assert.deepEqual(
        new Set(history.messages.map((message) => message.kind)),
        new Set(['text', 'thinking', 'tool_use', 'tool_result']),
      );
      assert.equal(history.messages.every((message) => message.provider === 'dsh'), true);
      assert.ok(history.tokenUsage);

      // Prose-only: text rows are the conversation's prose; tool output is a
      // tool_result row, never text.
      const textRows = history.messages.filter((message) => message.kind === 'text');
      assert.deepEqual(textRows.map((message) => message.content), [
        'Please inspect the fixture workspace.',
        'I will inspect the workspace.',
        'The readme is a sanitized fixture.',
      ]);
      assert.equal(
        history.messages.some((message) => message.kind === 'text' && String(message.content).includes('Sanitized body')),
        false,
        'tool output must not be rendered as prose',
      );

      const page = await provider.fetchHistory(FIXTURE_SESSION_ID, { offset: 1, limit: 2 });
      assert.equal(page.messages.length, 2);
      assert.equal(page.startIndex, 1);
      assert.equal(page.total, 6);
      assert.equal(page.hasMore, true);
      assert.deepEqual(
        page.messages.map((message) => message.id),
        history.messages.slice(1, 3).map((message) => message.id),
      );

      // Prose is what a prose consumer sees, regardless of tool pagination.
      const transcript = await provider.readSessionTranscript(FIXTURE_SESSION_ID);
      assert.ok(transcript);
      assert.equal(proseEntriesOf(transcript).length, 3);
      assert.equal(transcript.title?.text, FIXTURE_TITLE);

      const untitledId = 'dsh-untitled';
      await writeJournal(sandbox, untitledId, 'session.v1.jsonl', journalText(
        sessionHeader(untitledId, 1, 1796893500000),
        [{
          type: 'user/message',
          seq: 0,
          time: 1796893501000,
          data: {
            id: 'untitled-user',
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'Untitled transcript.' }],
          },
          surfaceOp: 'append',
        }],
      ));
      assert.equal(await synchronizer.synchronizeFile(path.join(sessionDirectory(sandbox, untitledId), 'session.v1.jsonl')), untitledId);
      const untitledRow = sessionsDb.getSessionById(untitledId);
      assert.equal(untitledRow?.custom_name, DSH_TRANSCRIPT_UNTITLED_SESSION);
      assert.equal(untitledRow?.name_source, 'derived');

      // A manual title is a manual override, not a generated one.
      const manualId = 'dsh-manual-title';
      await writeJournal(sandbox, manualId, 'session.v1.jsonl', journalText(
        sessionHeader(manualId, 1, 1796893600000),
        [{
          type: 'session/title',
          seq: 0,
          time: 1796893601000,
          data: { title: 'Renamed by the user', messageSeqs: [], source: { kind: 'user' } },
        }],
      ));
      await synchronizer.synchronizeFile(path.join(sessionDirectory(sandbox, manualId), 'session.v1.jsonl'));
      const manualRow = sessionsDb.getSessionById(manualId);
      assert.equal(manualRow?.custom_name, 'Renamed by the user');
      assert.equal(manualRow?.name_source, 'manual');
    });
  } finally {
    await sandbox.dispose();
  }
});

test('one DSH_HOME root cannot return a second root through the provider or the synchronizer', async () => {
  const rootA = await createSandbox('dsh-transcript-root-a-');
  const rootB = await createSandbox('dsh-transcript-root-b-');
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const journalA = await writeJournal(rootA, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);
    const bId = 'dsh-root-b-session';
    const journalB = await writeJournal(rootB, bId, 'session.v1.jsonl', journalText(
      sessionHeader(bId, 1, 1796893700000),
      [{
        type: 'user/message',
        seq: 0,
        time: 1796893701000,
        data: {
          id: 'root-b-user',
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'This belongs to root B.' }],
        },
        surfaceOp: 'append',
      }],
    ));

    await withDatabase(async () => {
      const syncA = new DshTranscriptSessionSynchronizer({ sessionsRoot: rootA.sessionsRoot });
      const syncB = new DshTranscriptSessionSynchronizer({ sessionsRoot: rootB.sessionsRoot });
      assert.equal(await syncA.synchronize(), 1);
      assert.equal(await syncB.synchronize(), 1);

      // Both rows exist in one process database; each facade still reads only its root.
      assert.ok(sessionsDb.getSessionById(FIXTURE_SESSION_ID));
      assert.ok(sessionsDb.getSessionById(bId));

      const providerA = new DshTranscriptHistoryProvider({ sessionsRoot: rootA.sessionsRoot });
      const providerB = new DshTranscriptHistoryProvider({ sessionsRoot: rootB.sessionsRoot });
      assert.equal((await providerA.fetchHistory(FIXTURE_SESSION_ID)).total, 6);
      assert.equal((await providerB.fetchHistory(bId)).total, 1);
      assert.equal(
        (await providerA.fetchHistory(bId)).total,
        0,
        'root A must not serve a root B session row',
      );
      assert.equal(
        (await providerB.fetchHistory(FIXTURE_SESSION_ID)).total,
        0,
        'root B must not serve a root A session row',
      );
      assert.equal(providerA.readTranscriptMessage(null), null);

      assert.equal(await syncA.synchronizeFile(journalB), null);
      assert.equal(await syncB.synchronizeFile(journalA), null);
    });
  } finally {
    await rootA.dispose();
    await rootB.dispose();
  }
});

test('the synchronizer is exercised through the provider read path and the synchronizer service', async () => {
  const sandbox = await createSandbox('dsh-transcript-service-');
  const previousHome = process.env.HOME;
  process.env.HOME = sandbox.dir;
  sandbox.sessionsRoot = path.join(
    sandbox.dir,
    '.local',
    'share',
    'cloudpit',
    'dsh',
    'users',
    '1',
    'sessions',
  );
  await mkdir(sandbox.sessionsRoot, { recursive: true });
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const journalPath = await writeJournal(sandbox, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);
    const outsideRoot = await createSandbox('dsh-transcript-service-other-');
    try {
      const outsideJournal = await writeJournal(
        outsideRoot,
        'dsh-outside-root',
        'session.v1.jsonl',
        journalText(sessionHeader('dsh-outside-root', 1, 1796893800000), []),
      );

      await withDatabase(async () => {
        const owner = userDb.createUser('dsh-transcript-owner', 'test-hash');
        assert.equal(Number(owner.id), 1);
        const settings = createDshSettingsSource({ homeDir: sandbox.dir, userId: 1 });
        const defaults = settings.read();
        await settings.write({
          expectedRevision: defaults.revision,
          profile: defaults.profile,
          apiKey: 'sk-fake-dsh-transcript-test',
        });
        const provider = {
          id: 'dsh',
          sessions: new DshTranscriptHistoryProvider({ sessionsRoot: sandbox.sessionsRoot }),
          // The service reads ownership, roots and file matching from the
          // provider strategy, so the fixture mounts one beside its synchronizer
          // (production does the same in `DshProvider`).
          sessionSynchronizer: Object.assign(
            new DshTranscriptSessionSynchronizer({ sessionsRoot: sandbox.sessionsRoot }),
            { artifacts: createDshSessionArtifactStrategy() },
          ),
        } as unknown as IProvider;

        await withInstalledPort(provider, async () => {
          const indexed = await sessionSynchronizerService.synchronizeProviderFile('dsh', journalPath, 1);
          assert.deepEqual(indexed, { provider: 'dsh', indexed: true, sessionId: FIXTURE_SESSION_ID });
          assert.equal(
            sessionsDb.getSessionByProviderSessionId(FIXTURE_SESSION_ID, 'dsh', 1)?.custom_name,
            FIXTURE_TITLE,
          );

          // A file outside this synchronizer's root is refused through the same path.
          const refused = await sessionSynchronizerService.synchronizeProviderFile('dsh', outsideJournal);
          assert.deepEqual(refused, { provider: 'dsh', indexed: false, sessionId: null });
          assert.equal(sessionsDb.getSessionById('dsh-outside-root'), null);

          // The coalesced provider-wide scan drives the same isolated synchronizer.
          const scan = await sessionSynchronizerService.synchronizeSessions();
          assert.deepEqual(scan.failures, []);
          assert.equal(scan.processedByProvider.dsh, 1);
        });
      });
    } finally {
      await outsideRoot.dispose();
    }
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await sandbox.dispose();
  }
});

/** `<home>/.local/share/cloudpit/dsh/users/<id>/sessions` (the per-owner DSH_HOME). */
const ownerSessionsRoot = (home: string, ownerUserId: number): string => path.join(
  home,
  '.local',
  'share',
  'cloudpit',
  'dsh',
  'users',
  String(ownerUserId),
  'sessions',
);

const writeOwnerJournal = async (
  sessionsRoot: string,
  sessionId: string,
  filename: string,
  content: string,
): Promise<string> => {
  const directory = path.join(sessionsRoot, '--tmp-dsh-transcript-workspace--', sessionId);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, filename);
  await writeFile(filePath, content, 'utf8');
  return filePath;
};

/** A malformed journal (unparseable row with a trailing newline) is not a torn tail. */
const malformedJournal = (sessionId: string): string => journalText(
  sessionHeader(sessionId, 1, 1796893300000),
  [{ type: 'turn/start', seq: 0, time: 1796893301000, data: { turn: 1 } }],
) + '{"broken\n';

/**
 * The app-side session id for a provider session id.
 *
 * An owner-scoped DSH row is inserted under a random app UUID with the DSH
 * journal id in `provider_session_id` (the API reads history by the app id), so
 * a test must look the row up rather than assume the two ids are equal.
 */
const appSessionIdOf = (providerSessionId: string, ownerUserId: number): string => {
  const row = sessionsDb.getSessionByProviderSessionId(providerSessionId, 'dsh', ownerUserId);
  assert.ok(row, `session ${providerSessionId} must be indexed for owner ${ownerUserId}`);
  return row.session_id;
};

test('the registry dsh sessions facet reads the owning user DSH_HOME transcript', async () => {
  const sandbox = await createSandbox('dsh-transcript-facet-');
  const previousHome = process.env.HOME;
  process.env.HOME = sandbox.dir;
  const sessionsRoot = ownerSessionsRoot(sandbox.dir, 1);
  await mkdir(sessionsRoot, { recursive: true });
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    await writeOwnerJournal(sessionsRoot, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);

    await withDatabase(async () => {
      const owner = userDb.createUser('dsh-facet-owner', 'test-hash');
      assert.equal(Number(owner.id), 1);
      const synchronizer = new DshTranscriptSessionSynchronizer({ ownerUserId: 1, sessionsRoot });
      assert.equal(await synchronizer.synchronize(), 1);
      const fixtureAppId = appSessionIdOf(FIXTURE_SESSION_ID, 1);
      assert.equal(sessionsDb.getSessionById(fixtureAppId)?.user_id, 1);

      // The exact facet the registry mounts for `dsh` — not a hand-built reader.
      const facet = providerRegistry.resolveProvider('dsh').sessions;
      assert.equal(facet.transcriptFileBacked, true);

      const history = await facet.fetchHistory(fixtureAppId);
      assert.equal(history.total, 6);
      assert.equal(history.messages.length, 6);
      assert.equal(history.hasMore, false);
      assert.deepEqual(
        new Set(history.messages.map((message) => message.kind)),
        new Set(['text', 'thinking', 'tool_use', 'tool_result']),
      );
      assert.ok(history.tokenUsage, 'the facet forwards the normalized usage reading');
      assert.equal(history.messages.some((message) => message.kind === 'tool_use'), true);
      assert.equal(history.messages.some((message) => message.kind === 'tool_result'), true);
      // The shared chat projection pairs a tool_result onto its tool_use and
      // renders the TOP-LEVEL `content`; a nested-only row reaches the browser
      // as an undefined string and crashes the transcript. Pin both carriers.
      const toolResults = history.messages.filter((message) => message.kind === 'tool_result');
      assert.ok(toolResults.length > 0);
      assert.equal(
        toolResults.every((message) => typeof message.content === 'string' && message.content.length > 0),
        true,
        'every tool_result carries its text in the top-level content field',
      );
      assert.equal(
        toolResults.every((message) => typeof message.toolResult?.content === 'string'),
        true,
        'the typed toolResult.content reading stays present',
      );

      const page = await facet.fetchHistory(fixtureAppId, { offset: 1, limit: 2 });
      assert.equal(page.messages.length, 2);
      assert.equal(page.startIndex, 1);
      assert.equal(page.total, 6);
      assert.equal(page.hasMore, true);
      assert.deepEqual(
        page.messages.map((message) => message.id),
        history.messages.slice(1, 3).map((message) => message.id),
      );

      // Row-level normalization stays available through the same facet.
      const userRow = parseRows(fixture).find((row) => row.type === 'user/message');
      assert.ok(userRow);
      const normalized = facet.normalizeMessage(userRow, FIXTURE_SESSION_ID);
      assert.equal(normalized.length, 1);
      assert.equal(normalized[0].kind, 'text');

      // zstd and malformed journals are explicit empty answers, never a guess.
      const zstdPath = await writeOwnerJournal(
        sessionsRoot,
        'dsh-facet-zstd',
        'session.v1.jsonl.zstd',
        'not-a-real-frame',
      );
      sessionsDb.createSession(
        'dsh-facet-zstd', 'dsh', FIXTURE_WORKSPACE, 'zstd', undefined, undefined, zstdPath, 'derived', 1,
      );
      const zstdHistory = await facet.fetchHistory(appSessionIdOf('dsh-facet-zstd', 1));
      assert.equal(zstdHistory.total, 0);
      assert.equal(zstdHistory.messages.length, 0);
      assert.equal(zstdHistory.hasMore, false);

      const malformedPath = await writeOwnerJournal(
        sessionsRoot,
        'dsh-facet-malformed',
        'session.v1.jsonl',
        malformedJournal('dsh-facet-malformed'),
      );
      sessionsDb.createSession(
        'dsh-facet-malformed', 'dsh', FIXTURE_WORKSPACE, 'malformed', undefined, undefined, malformedPath, 'derived', 1,
      );
      const malformedHistory = await facet.fetchHistory(appSessionIdOf('dsh-facet-malformed', 1));
      assert.equal(malformedHistory.total, 0);
      assert.equal(malformedHistory.messages.length, 0);

      // A session that is not DSH is not this facet's answer.
      assert.equal((await facet.fetchHistory('no-such-session')).total, 0);
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await sandbox.dispose();
  }
});

test('the registry facet resolves one reader per owner and never reads across roots', async () => {
  const sandbox = await createSandbox('dsh-transcript-owner-roots-');
  const previousHome = process.env.HOME;
  process.env.HOME = sandbox.dir;
  const rootOne = ownerSessionsRoot(sandbox.dir, 1);
  const rootTwo = ownerSessionsRoot(sandbox.dir, 2);
  await mkdir(rootOne, { recursive: true });
  await mkdir(rootTwo, { recursive: true });
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    const journalOne = await writeOwnerJournal(rootOne, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);
    const secondId = 'dsh-owner-two-session';
    const journalTwo = await writeOwnerJournal(rootTwo, secondId, 'session.v1.jsonl', journalText(
      sessionHeader(secondId, 1, 1796893900000),
      [{
        type: 'user/message',
        seq: 0,
        time: 1796893901000,
        data: {
          id: 'owner-two-user',
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Owner two only.' }],
        },
        surfaceOp: 'append',
      }],
    ));

    await withDatabase(async () => {
      userDb.createUser('dsh-owner-one', 'test-hash');
      userDb.createUser('dsh-owner-two', 'test-hash');
      assert.equal(await new DshTranscriptSessionSynchronizer({ ownerUserId: 1, sessionsRoot: rootOne }).synchronize(), 1);
      assert.equal(await new DshTranscriptSessionSynchronizer({ ownerUserId: 2, sessionsRoot: rootTwo }).synchronize(), 1);

      const facet = providerRegistry.resolveProvider('dsh').sessions;
      assert.equal((await facet.fetchHistory(appSessionIdOf(FIXTURE_SESSION_ID, 1))).total, 6);
      assert.equal((await facet.fetchHistory(appSessionIdOf(secondId, 2))).total, 1);

      // A row owned by user 1 but pointing into user 2's root is refused by the
      // user-1 reader's own containment check — the cross-root reading.
      const crossA = sessionsDb.createSession(
        'dsh-cross-owner-a', 'dsh', FIXTURE_WORKSPACE, 'cross', undefined, undefined, journalTwo, 'derived', 1,
      );
      assert.equal(
        (await facet.fetchHistory(crossA)).total,
        0,
        'owner 1 must not serve a journal under owner 2 root',
      );

      // …and the reverse direction.
      const crossB = sessionsDb.createSession(
        'dsh-cross-owner-b', 'dsh', FIXTURE_WORKSPACE, 'cross', undefined, undefined, journalOne, 'derived', 2,
      );
      assert.equal(
        (await facet.fetchHistory(crossB)).total,
        0,
        'owner 2 must not serve a journal under owner 1 root',
      );
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await sandbox.dispose();
  }
});

test('negative control: swapping the facet back to DshSessionsProvider reds the refresh assertion', async () => {
  const sandbox = await createSandbox('dsh-transcript-negative-control-');
  const previousHome = process.env.HOME;
  process.env.HOME = sandbox.dir;
  const sessionsRoot = ownerSessionsRoot(sandbox.dir, 1);
  await mkdir(sessionsRoot, { recursive: true });
  try {
    const fixture = await readFile(FIXTURE_PATH, 'utf8');
    await writeOwnerJournal(sessionsRoot, FIXTURE_SESSION_ID, 'session.v1.jsonl', fixture);

    await withDatabase(async () => {
      userDb.createUser('dsh-negative-control', 'test-hash');
      assert.equal(await new DshTranscriptSessionSynchronizer({ ownerUserId: 1, sessionsRoot }).synchronize(), 1);
      const appSessionId = appSessionIdOf(FIXTURE_SESSION_ID, 1);

      // The positive reading the shipped facet must produce…
      const fixed = new DshOwnerSessionsProvider();
      const fixedHistory = await fixed.fetchHistory(appSessionId);
      assert.equal(fixedHistory.total, 6);

      // …and the M1 facet mounted instead answers 0, so the same assertion reds.
      const swapped = new DshSessionsProvider();
      const swappedHistory = await swapped.fetchHistory(appSessionId);
      assert.equal(swappedHistory.total, 0);
      assert.equal(swappedHistory.messages.length, 0);
      assert.throws(
        () => assert.equal(swappedHistory.total, fixedHistory.total),
        /strictly equal/,
        'the refresh assertion must go red under the swapped facet',
      );
      assert.throws(
        () => assert.equal(swappedHistory.messages.length, 6),
        /strictly equal/,
        'the rendered-message assertion must go red under the swapped facet',
      );
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await sandbox.dispose();
  }
});
