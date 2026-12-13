/**
 * CodeBuddy's edit rewind transport.
 *
 * The measured 2.190.0 surface this file pins is the stream-json control plane:
 * a short-lived `codebuddy -r <id> -p --input-format stream-json` process, one
 * prime prompt (a session only becomes "current" after a prompt), then
 * `control_request { subtype:"rewind", user_message_id, scope:"Conversation" }`.
 *
 * Two readings make the arms non-circular:
 *
 *   · the committed fake records every prompt and control frame it received, so
 *     the request ORDER and the exact scope/user_message_id are asserted from
 *     the child's own account, not from the caller's intent;
 *   · the fake leaves the superseded rows on disk on purpose (measured), so the
 *     transcript assertions below can only pass because
 *     `truncateCodebuddyTranscriptAtUserMessage` rewrote the file.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-rewind-transport.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CODEBUDDY_REWIND_PRIME_PROMPT,
  CODEBUDDY_REWIND_REQUEST_ID,
  CODEBUDDY_REWIND_SCOPE,
  requestCodebuddyConversationRewind,
  truncateCodebuddyTranscriptAtUserMessage,
  type CodebuddyRewindProcess,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.js';
import {
  createFakeCodebuddySandbox,
  type FakeCodebuddySandbox,
} from './helpers/fake-codebuddy-executable.js';
import type { AnyRecord } from '@/shared/types.js';

const SESSION_ID = 'cb-rewind-transport-session';

type Json = Record<string, unknown>;

/** The measured row vocabulary, in the order a two-turn conversation writes it. */
const transcriptRows = (): Json[] => [
  { type: 'session-meta', id: 'meta-1', sessionId: SESSION_ID },
  { type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: 'first question' }] },
  { type: 'file-history-snapshot', messageId: 'u1', snapshot: { messageId: 'u1' } },
  { type: 'reasoning', id: 'r1', rawContent: [{ type: 'reasoning_text', text: 'thinking' }] },
  { type: 'message', id: 'a1', role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
  { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'second question' }] },
  { type: 'file-history-snapshot', messageId: 'u2', snapshot: { messageId: 'u2' } },
  { type: 'message', id: 'a2', role: 'assistant', content: [{ type: 'output_text', text: 'second answer' }] },
];

const writeTranscript = async (sandbox: FakeCodebuddySandbox, rows: Json[]): Promise<string> => {
  const directory = path.join(sandbox.homeDir, '.codebuddy', 'projects', 'tmp-cb-rewind');
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${SESSION_ID}.jsonl`);
  await writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return filePath;
};

const readRows = async (filePath: string): Promise<Json[]> =>
  (await readFile(filePath, 'utf8'))
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Json);

const readReadings = async (filePath: string): Promise<Json[]> => {
  const raw = await readFile(filePath, 'utf8').catch(() => '');
  return raw.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as Json);
};

/** One private directory for the readings channel, outside the sandbox's HOME. */
const mkdirOutput = async (): Promise<string> => {
  const root = path.join(os.tmpdir(), `cb-rewind-readings-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(root, { recursive: true });
  return root;
};

test('the control process primes, then asks for scope:"Conversation" and the edited user id', async () => {
  const readingsPath = path.join(await mkdirOutput(), 'readings.jsonl');
  const sandbox = await createFakeCodebuddySandbox({
    authenticated: true,
    env: { FAKE_CODEBUDDY_READINGS: readingsPath },
  });
  try {
    const transcript = await writeTranscript(sandbox, transcriptRows());

    const reading = await requestCodebuddyConversationRewind({
      sessionId: SESSION_ID,
      userMessageId: 'u2',
      cwd: sandbox.dir,
      launch: { command: sandbox.executable, env: sandbox.env },
      requestTimeoutMs: 20_000,
    });

    assert.equal(reading.canRewind, true);
    assert.equal(reading.historyRewound, true);
    assert.deepEqual(reading.filesChanged, []);

    const readings = await readReadings(readingsPath);
    assert.ok(readings.length >= 2, 'the fake must have seen the prime prompt and the control frame');
    const prime = readings.find((entry) => entry.kind === 'user');
    assert.ok(prime, 'a prompt must be dispatched before the rewind: the handler needs a current session');
    assert.equal(prime.text, CODEBUDDY_REWIND_PRIME_PROMPT);

    const control = readings.find((entry) => entry.kind === 'control_request');
    assert.ok(control, 'the rewind request must have reached the child');
    assert.equal(control.request_id, CODEBUDDY_REWIND_REQUEST_ID);
    assert.deepEqual(control.request, {
      subtype: 'rewind',
      user_message_id: 'u2',
      scope: CODEBUDDY_REWIND_SCOPE,
    });

    // The measured control plane leaves the file alone (a tombstone only). The
    // truncation is a separate write, which the next case drives directly.
    const rows = await readRows(transcript);
    assert.ok(rows.some((row) => row.id === 'u2'), 'the control plane itself does not remove the edited row');
    assert.ok(rows.some((row) => row.type === 'resend-fork-notice'), 'the measured success appends a tombstone');
  } finally {
    await sandbox.dispose();
  }
});

test('a user message with no checkpoint is EDIT_REWIND_FAILED and leaves the transcript untouched', async () => {
  const readingsPath = path.join(await mkdirOutput(), 'readings.jsonl');
  const sandbox = await createFakeCodebuddySandbox({
    authenticated: true,
    env: { FAKE_CODEBUDDY_READINGS: readingsPath },
  });
  try {
    // Drop u2's file-history-snapshot: the anchor exists but has no checkpoint.
    const rows = transcriptRows().filter(
      (row) => !(row.type === 'file-history-snapshot' && (row.snapshot as Json)?.messageId === 'u2'),
    );
    const transcript = await writeTranscript(sandbox, rows);
    const before = await readFile(transcript, 'utf8');

    await assert.rejects(
      requestCodebuddyConversationRewind({
        sessionId: SESSION_ID,
        userMessageId: 'u2',
        cwd: sandbox.dir,
        launch: { command: sandbox.executable, env: sandbox.env },
        requestTimeoutMs: 20_000,
      }),
      (error: unknown) => {
        const failure = error as { code?: string; message?: string };
        assert.equal(failure.code, 'EDIT_REWIND_FAILED');
        assert.match(failure.message ?? '', /No checkpoint associated with user message u2/);
        return true;
      },
    );

    assert.equal(
      await readFile(transcript, 'utf8'),
      before,
      'a refused rewind must not truncate anything',
    );
  } finally {
    await sandbox.dispose();
  }
});

/** A scripted transport for the replies a real child would have to be raced to produce. */
const createScriptedTransport = (reply: (frame: Json) => Json | null): {
  process: CodebuddyRewindProcess;
  sent: Json[];
  terminated: () => boolean;
} => {
  const sent: Json[] = [];
  const handlers = new Set<(frame: AnyRecord) => void>();
  let terminated = false;
  const emit = (frame: AnyRecord): void => {
    for (const handler of handlers) {
      handler(frame);
    }
  };
  return {
    sent,
    terminated: () => terminated,
    process: {
      pid: undefined,
      send(frame: Record<string, unknown>): void {
        sent.push(frame);
        const answer = reply(frame);
        if (answer) {
          // Deferred: the runner registers its waiter just after `send`.
          setTimeout(() => emit(answer as AnyRecord), 0);
        }
      },
      onFrame(handler): void {
        handlers.add(handler);
      },
      async terminate(): Promise<void> {
        terminated = true;
      },
    },
  };
};

test('a success reply whose historyRewound is false is EDIT_REWIND_FAILED, and the process is stopped', async () => {
  const scripted = createScriptedTransport((frame) => {
    if (frame.type === 'user') {
      return { type: 'result', result: 'OK' };
    }
    if (frame.type === 'control_request') {
      return {
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: frame.request_id,
          response: { canRewind: true, historyRewound: false, filesChanged: [] },
        },
      };
    }
    return null;
  });

  await assert.rejects(
    requestCodebuddyConversationRewind({
      sessionId: SESSION_ID,
      userMessageId: 'u2',
      createTransport: () => scripted.process,
      requestTimeoutMs: 1_000,
    }),
    (error: unknown) => (error as { code?: string }).code === 'EDIT_REWIND_FAILED',
  );

  assert.equal(scripted.terminated(), true, 'the control process must be stopped on every exit path');
  const control = scripted.sent.find((frame) => frame.type === 'control_request');
  assert.ok(control);
  assert.equal((control.request as Json).user_message_id, 'u2');
});

test('a control process that never answers fails on its own deadline and is stopped', async () => {
  const scripted = createScriptedTransport(() => null);
  await assert.rejects(
    requestCodebuddyConversationRewind({
      sessionId: SESSION_ID,
      userMessageId: 'u2',
      createTransport: () => scripted.process,
      requestTimeoutMs: 150,
    }),
    (error: unknown) => (error as { code?: string }).code === 'EDIT_REWIND_FAILED',
  );
  assert.equal(scripted.terminated(), true);
});

test('the transcript truncation removes the edited user message, backs up the tail, and leaves no temp file', async () => {
  const directory = await mkdirOutput();
  const filePath = path.join(directory, 'session.jsonl');
  const rows = transcriptRows();
  await writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  const before = await readFile(filePath, 'utf8');
  const beforeLines = before.split('\n');
  const anchorLine = beforeLines.findIndex((line) => line.includes('"id":"u2"'));
  const expectedTail = beforeLines.slice(anchorLine).join('\n');

  const result = await truncateCodebuddyTranscriptAtUserMessage(filePath, 'u2');
  assert.equal(result.keptRows, 5, 'rows before the edited message are kept');
  assert.equal(result.removedRows, 3, 'the edited message and everything after it are gone');
  assert.equal(result.keptConversationRows, true);

  // The sidecar is the old tail, byte-for-byte, in the same directory, under a
  // name the transcript index will never read as a session.
  assert.equal(path.dirname(result.backupPath), directory);
  assert.ok(result.backupPath.endsWith('.jsonl.bak'), `backup must end .jsonl.bak: ${result.backupPath}`);
  assert.ok(!result.backupPath.endsWith('.jsonl'), 'a .jsonl backup would be indexed as a ghost session');
  const backup = await readFile(result.backupPath, 'utf8');
  assert.equal(backup, expectedTail, 'the backup is the removed tail exactly as it was on disk');
  assert.equal(
    backup.split('\n').filter((line) => line.trim() !== '').length,
    result.removedRows,
    'the backup has one line per removed row',
  );

  const kept = await readRows(filePath);
  assert.deepEqual(kept.map((row) => row.id).filter(Boolean), ['meta-1', 'u1', 'r1', 'a1']);
  assert.ok(!kept.some((row) => row.type === 'resend-fork-notice'));
  // The rewrite is a real file rewrite, not an in-memory reading.
  const onDisk = await readFile(filePath, 'utf8');
  assert.ok(!onDisk.includes('"id":"u2"'));
  // The atomic rewrite's temporary sibling is gone; only the backup remains.
  const leftovers = (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('truncating the same bytes twice keeps both backups instead of overwriting', async () => {
  const directory = await mkdirOutput();
  const filePath = path.join(directory, 'session.jsonl');
  await writeFile(filePath, `${transcriptRows().map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  const original = await readFile(filePath, 'utf8');

  const first = await truncateCodebuddyTranscriptAtUserMessage(filePath, 'u2');
  const firstBytes = await readFile(first.backupPath, 'utf8');

  // Restore the pre-edit bytes and redo the same edit. Even within the same
  // millisecond, the exclusive write must not clobber the first backup.
  await writeFile(filePath, original, 'utf8');
  const second = await truncateCodebuddyTranscriptAtUserMessage(filePath, 'u2');

  assert.notEqual(second.backupPath, first.backupPath, 'each edit gets its own sidecar name');
  assert.equal(await readFile(first.backupPath, 'utf8'), firstBytes, 'the older backup survives');
  assert.equal(await readFile(second.backupPath, 'utf8'), firstBytes);
  const backups = (await readdir(directory)).filter((name) => name.endsWith('.jsonl.bak'));
  assert.equal(backups.length, 2);
});

test('a failing sidecar write is EDIT_REWIND_FAILED and leaves the transcript byte-identical', async () => {
  const directory = await mkdirOutput();
  const filePath = path.join(directory, 'session.jsonl');
  await writeFile(filePath, `${transcriptRows().map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  const before = await readFile(filePath, 'utf8');
  const shaBefore = createHash('sha256').update(before).digest('hex');

  await assert.rejects(
    truncateCodebuddyTranscriptAtUserMessage(filePath, 'u2', {
      writeBackup: async () => {
        throw new Error('sidecar write refused');
      },
    }),
    (error: unknown) => {
      const failure = error as { code?: string; message?: string };
      assert.equal(failure.code, 'EDIT_REWIND_FAILED');
      assert.match(failure.message ?? '', /could not write its sidecar backup/);
      return true;
    },
  );

  const after = await readFile(filePath, 'utf8');
  assert.equal(after, before, 'the transcript must not be rewritten when the backup fails');
  assert.equal(createHash('sha256').update(after).digest('hex'), shaBefore);
  const leftovers = (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'no temp file may be created before the backup succeeded');
  const backups = (await readdir(directory)).filter((name) => name.endsWith('.jsonl.bak'));
  assert.deepEqual(backups, []);
});

test('editing the first prompt empties the transcript, and a missing anchor is EDIT_REWIND_FAILED', async () => {
  const directory = await mkdirOutput();
  const filePath = path.join(directory, 'session.jsonl');
  await writeFile(filePath, `${transcriptRows().map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  const allRows = transcriptRows();
  const expectedTail = `${allRows.slice(1).map((row) => JSON.stringify(row)).join('\n')}\n`;

  const result = await truncateCodebuddyTranscriptAtUserMessage(filePath, 'u1');
  assert.equal(result.keptRows, 1);
  assert.equal(result.keptConversationRows, false, 'only the session-meta row survives');
  assert.equal(await readFile(filePath, 'utf8'), '{"type":"session-meta","id":"meta-1","sessionId":"cb-rewind-transport-session"}\n');
  assert.equal(await readFile(result.backupPath, 'utf8'), expectedTail, 'the first-prompt edit backs up every dropped row');

  await assert.rejects(
    truncateCodebuddyTranscriptAtUserMessage(filePath, 'missing-anchor'),
    (error: unknown) => (error as { code?: string }).code === 'EDIT_REWIND_FAILED',
  );
  // A failed anchor lookup writes neither a temp file nor a second backup: the
  // only backup in the directory is the one the successful edit just made.
  const tempLeftovers = (await readdir(directory)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(tempLeftovers, []);
  const backups = (await readdir(directory)).filter((name) => name.endsWith('.jsonl.bak'));
  assert.deepEqual(backups, [path.basename(result.backupPath)], 'the missing-anchor edit wrote no backup');
});
