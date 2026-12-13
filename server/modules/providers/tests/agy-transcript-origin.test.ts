/**
 * agy — a message delivered INTO a session is a transcript row, not a dropped one.
 *
 * WHY THIS FILE EXISTS. Every inbound message reaches a conversation as a
 * `SYSTEM_MESSAGE` transcript row: another session's `send_message`, and a
 * background task's completion receipt. The row vocabulary used to whitelist
 * only `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC`, so `normalizeAgyTranscriptRow`
 * answered `[]` at its first guard and the row never became anything — a reload
 * showed neither the message nor its `origin`, even though the transcript read
 * side renders both.
 *
 * THE FIXTURES are two rows read verbatim out of a real agy transcript
 * (`fa7c8f24-…/transcript_full.jsonl`), `created_at` and the full content
 * included. Their senders state the two causes this reader attributes:
 *
 *  - `sender=<conversation id>` → `cross-session`, carrying that id;
 *  - `sender=<conversation id>/task-<n>` → `background-task`, sender null.
 *
 * The envelope's `timestamp=` — not the row's `created_at` — is the delivery
 * instant: is step 712's row `17:22:11Z` while the envelope says `17:22:08Z`,
 * and the transcript must draw the message when it was delivered.
 *
 * THE NEGATIVE ARM is the discrimination this file exists to pin: a
 * `SYSTEM_MESSAGE` row is ALSO how the host broadcasts its own status
 * (`[Notice] … server restart`). Those are not "someone sent this", so they
 * stay dropped — as does a row without the `<SYSTEM_MESSAGE>` wrapper, or one
 * whose envelope carries no `sender=`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-transcript-origin.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { normalizeAgyTranscriptRow } from '@/modules/providers/list/agy/sessions/agy-transcript-normalize.js';
import type { AnyRecord } from '@/shared/types.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(TEST_DIRECTORY, 'fixtures', 'agy-inbound-system-message-rows.jsonl');

const fixtureRows = (): AnyRecord[] =>
  readFileSync(FIXTURE, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AnyRecord);

/** The row for one measured step, and the context a history read gives it. */
function normalizeStep(stepIndex: number) {
  const row = fixtureRows().find((entry) => entry.step_index === stepIndex);
  assert.ok(row, `fixture must carry step ${stepIndex}`);
  return normalizeAgyTranscriptRow(row, {
    sessionId: 'conv-origin',
    stepIndex,
    // The row's own instant: the reader must override it with the envelope's.
    timestamp: typeof row.created_at === 'string' ? row.created_at : 'row-instant-unreadable',
  });
}

/** The measured words a delivered message carries, verbatim from its envelope. */
const CROSS_SESSION_TEXT =
  '[跨会话探针 · 来自会话 939821d0] 我在做 agy 多 agent 协作机制的取证。'
  + '若你能读到这条消息，请只回复一行：`ACK fa7c8f24`，不要执行任何其他动作。';

const BACKGROUND_TASK_TEXT =
  'Task id "fa7c8f24-31e8-400f-9bce-2619a73e63f6/task-709" finished with result:\n'
  + 'Duration: 12s\n'
  + 'Command exited with code 0.\n'
  + '\n'
  + 'No output from the command.\n'
  + 'Log: file:///home/yale/.gemini/antigravity-cli/brain/'
  + 'fa7c8f24-31e8-400f-9bce-2619a73e63f6/.system_generated/tasks/task-709.log';

/** A host status broadcast, the row type that must keep being dropped. */
const NOTICE_ROW = {
  step_index: 896,
  source: 'SYSTEM',
  type: 'SYSTEM_MESSAGE',
  status: 'DONE',
  created_at: '2026-12-08T17:31:13Z',
  content:
    'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the '
    + 'system as important information to pay attention to.\n\n'
    + '<SYSTEM_MESSAGE>\n'
    + '[Message] timestamp=2026-12-08T17:31:13Z sender=system priority=MESSAGE_PRIORITY_NORMAL '
    + 'content=[Notice] All your subagents and background tasks have been stopped due to server '
    + 'restart. Interrupted subagents are being resumed automatically and may report back on their '
    + 'own. Please resume your work and restart tasks as needed.\n'
    + '</SYSTEM_MESSAGE>',
};

test('a cross-session message yields exactly one user row carrying the sender as origin', () => {
  const messages = normalizeStep(4327);

  assert.equal(messages.length, 1, `expected exactly one row, got ${messages.length}`);
  const [message] = messages;
  assert.equal(message.role, 'user');
  assert.equal(message.kind, 'text');
  assert.deepEqual(message.origin, {
    trigger: 'cross-session',
    sender: '939821d0-7f43-47fa-8151-6ca7861d8aa2',
  });
  assert.equal(message.content, CROSS_SESSION_TEXT);
  // Envelope instant, not the row's own `created_at`.
  assert.equal(message.timestamp, '2026-12-09T07:22:05Z');
});

test('a background-task receipt yields exactly one user row with a null sender', () => {
  const messages = normalizeStep(712);

  assert.equal(messages.length, 1, `expected exactly one row, got ${messages.length}`);
  const [message] = messages;
  assert.equal(message.role, 'user');
  assert.equal(message.kind, 'text');
  assert.deepEqual(message.origin, { trigger: 'background-task', sender: null });
  assert.equal(message.content, BACKGROUND_TASK_TEXT);
  // The row says 17:22:11Z; the message was delivered at 17:22:08Z.
  assert.equal(message.timestamp, '2026-12-08T17:22:08Z');
});

test('a host status broadcast yields no row', () => {
  const messages = normalizeAgyTranscriptRow(NOTICE_ROW, {
    sessionId: 'conv-origin',
    stepIndex: NOTICE_ROW.step_index,
    timestamp: NOTICE_ROW.created_at,
  });

  assert.deepEqual(messages, []);
});

test('a SYSTEM_MESSAGE without the <SYSTEM_MESSAGE> wrapper yields no row', () => {
  const row = fixtureRows().find((entry) => entry.step_index === 4327);
  assert.ok(row);
  // Same envelope, but the row is not wrapped the way a delivery is.
  const content = typeof row.content === 'string' ? row.content : '';
  const body = content.slice(content.lastIndexOf('<SYSTEM_MESSAGE>') + '<SYSTEM_MESSAGE>'.length);
  const unwrapped = { ...row, content: body.replace('</SYSTEM_MESSAGE>', '') };

  assert.deepEqual(
    normalizeAgyTranscriptRow(unwrapped, {
      sessionId: 'conv-origin',
      stepIndex: 4327,
      timestamp: '2026-12-09T07:22:05Z',
    }),
    [],
  );
});

test('a SYSTEM_MESSAGE envelope without sender= yields no row', () => {
  const row = fixtureRows().find((entry) => entry.step_index === 4327);
  assert.ok(row);
  const content = typeof row.content === 'string' ? row.content : '';
  const withoutSender = {
    ...row,
    content: content.replace(
      ' sender=939821d0-7f43-47fa-8151-6ca7861d8aa2',
      '',
    ),
  };

  assert.deepEqual(
    normalizeAgyTranscriptRow(withoutSender, {
      sessionId: 'conv-origin',
      stepIndex: 4327,
      timestamp: '2026-12-09T07:22:05Z',
    }),
    [],
  );
});
