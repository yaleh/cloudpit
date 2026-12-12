/**
 * agy — the FIRST prompt is an edit anchor that restarts, without forking.
 *
 * WHY THIS FILE EXISTS. Phase 1 of edit-and-resend replaced the first prompt by
 * detaching the session and letting the next run open a fresh `session/new`.
 * Phase 2 generalises editing to any typed prompt by forking at the previous
 * turn (see `agy-edit-fork.test.ts`); the FIRST prompt keeps the empty-binding
 * path because forking at `step-0` would keep turn 1, not empty the
 * conversation. This file pins that first-prompt contract AND the Phase 2 anchor
 * stamping:
 *
 *  1. `fetchHistory` stamps `transcriptAnchorId` on every typed `USER_INPUT`
 *     row; an inbound `SYSTEM_MESSAGE` row (the other thing that draws a user
 *     bubble) is never an anchor.
 *  2. `resolveEditAnchor` answers `{found:true, resumeThroughId:null}` for the
 *     first prompt (start over) and `step-<previousUserStep>` for a later one.
 *  3. `rewindSession(sessionId, null)` detaches the session from its old
 *     conversation in one transaction: `provider_session_id` and `jsonl_path`
 *     are cleared and the old provider id is recorded as superseded, so the
 *     next run opens a fresh `session/new` and the indexer cannot re-index the
 *     edited-away transcript. A non-step cut point is refused before any write.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-edit-first-message.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { AgySessionsProvider } from '@/modules/providers/list/agy/sessions/agy-sessions.provider.js';
import type { AgyEditForkService } from '@/modules/providers/list/agy/host/agy-edit-fork.service.js';
import type { NormalizedMessage } from '@/shared/types.js';

const SESSION_ID = 'conv-edit-first';
const OTHER_SESSION = '11111111-1111-1111-1111-111111111111';

/**
 * The capability answer this file's criteria need. Phase 2 makes every typed
 * prompt an anchor, and the non-first path asks the fork service whether the
 * build advertises `session/fork`; the first-prompt path never forks. A single
 * `true` reading keeps the non-first anchor assertions deterministic without a
 * process (the fork itself is covered by agy-edit-fork.test.ts).
 */
const fakeEditFork: AgyEditForkService = {
  advertisesFork: async () => true,
  fork: async () => {
    throw new Error('the first-message criteria never fork');
  },
};

const newProvider = (): AgySessionsProvider => new AgySessionsProvider({ editFork: fakeEditFork });

/**
 * A transcript with an inbound message before the first typed prompt, then three
 * user turns. The inbound row is deliberate: it is the other row type that
 * renders as a user bubble, so the test can prove the anchor skips it and lands
 * on the first `USER_INPUT` instead of the first user-looking row.
 */
const TRANSCRIPT_ROWS = [
  {
    type: 'SYSTEM_MESSAGE',
    step_index: 0,
    created_at: '2026-08-23T09:59:59.000Z',
    content:
      'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n'
      + '<SYSTEM_MESSAGE>\n'
      + `[Message] timestamp=2026-08-23T09:59:59.000Z sender=${OTHER_SESSION} priority=normal content=hello from another session\n`
      + '</SYSTEM_MESSAGE>',
  },
  {
    type: 'USER_INPUT',
    step_index: 1,
    created_at: '2026-08-23T10:00:00.000Z',
    content: '<USER_REQUEST>first prompt</USER_REQUEST>',
  },
  {
    type: 'PLANNER_RESPONSE',
    step_index: 2,
    created_at: '2026-08-23T10:00:01.000Z',
    content: 'first answer',
  },
  {
    type: 'USER_INPUT',
    step_index: 3,
    created_at: '2026-08-23T10:00:02.000Z',
    content: '<USER_REQUEST>second prompt</USER_REQUEST>',
  },
  {
    type: 'PLANNER_RESPONSE',
    step_index: 4,
    created_at: '2026-08-23T10:00:03.000Z',
    content: 'second answer',
  },
  {
    type: 'USER_INPUT',
    step_index: 5,
    created_at: '2026-08-23T10:00:04.000Z',
    content: '<USER_REQUEST>third prompt</USER_REQUEST>',
  },
  {
    type: 'PLANNER_RESPONSE',
    step_index: 6,
    created_at: '2026-08-23T10:00:05.000Z',
    content: 'third answer',
  },
];

type Sandbox = { dir: string; transcriptPath: string; dispose: () => Promise<void> };

async function createSandbox(): Promise<Sandbox> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-edit-first-'));
  const workspace = path.join(dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const transcriptPath = path.join(dir, 'transcript_full.jsonl');
  await writeFile(
    transcriptPath,
    `${TRANSCRIPT_ROWS.map((row) => JSON.stringify(row)).join('\n')}\n`,
    'utf8',
  );
  return {
    dir,
    transcriptPath,
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
}

async function withDatabase<T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await initializeDatabase();

  try {
    const workspace = path.join(sandbox.dir, 'workspace');
    sessionsDb.createSession(
      SESSION_ID,
      'agy',
      workspace,
      'Edit-first session',
      undefined,
      undefined,
      sandbox.transcriptPath,
    );
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await sandbox.dispose();
  }
}

const userRows = (messages: NormalizedMessage[]): NormalizedMessage[] =>
  messages.filter((message) => message.role === 'user');

test('(1) every typed prompt is stamped with a transcript anchor', async () => {
  await withDatabase(async () => {
    const history = await newProvider().fetchHistory(SESSION_ID);
    const prompts = userRows(history.messages);

    // The inbound message renders as a user row but is not addressable.
    assert.equal(prompts.length, 4, 'the inbound message plus three typed prompts');
    assert.equal(prompts[0]?.origin?.trigger, 'cross-session');
    assert.equal(prompts[0]?.transcriptAnchorId, undefined, 'an inbound message is not an anchor');

    const typed = prompts.slice(1);
    assert.deepEqual(
      typed.map((message) => message.id),
      ['agy-user-1', 'agy-user-3', 'agy-user-5'],
    );
    // Phase 2: every typed prompt is edit-and-resend addressable. The row id is
    // stable across reads, which is what an edit anchor needs to survive reload.
    for (const prompt of typed) {
      assert.equal(
        prompt.transcriptAnchorId,
        prompt.id,
        `${prompt.content} must be an edit anchor in Phase 2`,
      );
    }

    // Assistant rows are never user-edit anchors either.
    assert.equal(
      history.messages.some(
        (message) => message.role !== 'user' && message.transcriptAnchorId !== undefined,
      ),
      false,
    );
  });
});

test('(2) resolveEditAnchor keeps the first prompt on the restart path and maps later prompts', async () => {
  await withDatabase(async () => {
    const provider = newProvider();

    // The first typed prompt keeps nothing: the replacement starts over.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-1'), {
      found: true,
      resumeThroughId: null,
    });

    // A later prompt forks at the PREVIOUS turn's user step.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-3'), {
      found: true,
      resumeThroughId: 'step-1',
    });
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-5'), {
      found: true,
      resumeThroughId: 'step-3',
    });

    // The inbound message's row id is not a prompt anchor.
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'agy-user-0'), {
      found: false,
      resumeThroughId: null,
    });
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'not-in-transcript'), {
      found: false,
      resumeThroughId: null,
    });
  });
});

test('(3) rewindSession(null) detaches; a non-step fork point is refused before any write', async () => {
  await withDatabase(async (sandbox) => {
    const before = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(before?.provider_session_id, SESSION_ID);
    assert.equal(before?.jsonl_path, sandbox.transcriptPath);
    assert.equal(sessionsDb.isProviderSessionSuperseded(SESSION_ID, 'agy'), false);

    // A row id is not a provider fork point; the rewind refuses it rather than
    // sending `session/fork` a messageId agy would reject.
    await assert.rejects(
      () => newProvider().rewindSession(SESSION_ID, 'agy-user-3'),
      /provider step id/,
    );
    assert.deepEqual(sessionsDb.getSessionById(SESSION_ID), before);

    await newProvider().rewindSession(SESSION_ID, null);

    const after = sessionsDb.getSessionById(SESSION_ID);
    assert.equal(after?.provider_session_id, null, 'the next run must open a new conversation');
    assert.equal(after?.jsonl_path, null);
    assert.equal(
      sessionsDb.isProviderSessionSuperseded(SESSION_ID, 'agy'),
      true,
      'the old provider conversation is recorded as superseded',
    );
    assert.deepEqual(
      sessionsDb.getSupersededTranscriptPaths(SESSION_ID),
      [sandbox.transcriptPath],
      'the retirement names the transcript it left on disk',
    );
  });
});
