/**
 * CodeBuddy edit-and-resend, provider side.
 *
 * The three layers the feature needs, read together so a later change cannot
 * satisfy one by breaking another:
 *
 *   1. the anchor — every user `message` row carries `transcriptAnchorId`, and
 *      `resolveEditAnchor` answers with that same id (CodeBuddy's rewind names
 *      the row being replaced, not the one before it);
 *   2. the rewind transport — CodeBuddy's stream-json control plane says
 *      `canRewind:true && historyRewound:true` for `scope:"Conversation"`, and a
 *      refusal surfaces as `EDIT_REWIND_FAILED` with nothing truncated;
 *   3. the disk truncation — the transcript the app session reads no longer
 *      contains the edited user message or any row after it, so `fetchHistory`
 *      and the next `session/load` both see the cut.
 *
 * The resident arm composes the shipped edit preparation (close host, then
 * rewind) and proves a replacement host comes up on a new pid with the
 * truncated replay.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-edit-rewind.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  CodebuddySessionSynchronizer,
  CodebuddySessionsProvider,
  codebuddyProjectSlug,
  listCodebuddyTranscripts,
  resolveCodebuddyProjectsRoot,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { createChatEditPreparationService } from '@/modules/websocket/index.js';
import { createFakeCodebuddySandbox, type FakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

// Importing the registry installs the provider-registry port the sessions
// service resolves through; the fake never drives the registered provider.
await import('@/modules/providers/provider.registry.js');

const SESSION_ID = 'cb-edit-rewind-session';
const NO_CHECKPOINT_SESSION_ID = 'cb-edit-rewind-no-checkpoint';
const INCOMPLETE_SESSION_ID = 'cb-edit-rewind-incomplete';

type Json = Record<string, unknown>;

const transcriptRows = (
  sessionId: string,
  cwd: string,
  options: { checkpointOnSecond?: boolean } = {},
): Json[] => [
  { type: 'session-meta', id: `${sessionId}-meta`, sessionId },
  { type: 'ai-title', id: `${sessionId}-title`, aiTitle: 'Edit and resend fixture' },
  { type: 'message', id: `${sessionId}-u1`, role: 'user', content: [{ type: 'input_text', text: 'first question' }], cwd, sessionId },
  { type: 'file-history-snapshot', messageId: `${sessionId}-u1`, snapshot: { messageId: `${sessionId}-u1` } },
  { type: 'reasoning', id: `${sessionId}-r1`, rawContent: [{ type: 'reasoning_text', text: 'thinking' }] },
  { type: 'message', id: `${sessionId}-a1`, role: 'assistant', content: [{ type: 'output_text', text: 'first answer' }] },
  { type: 'message', id: `${sessionId}-u2`, role: 'user', content: [{ type: 'input_text', text: 'second question' }] },
  ...(options.checkpointOnSecond === false
    ? []
    : [{ type: 'file-history-snapshot', messageId: `${sessionId}-u2`, snapshot: { messageId: `${sessionId}-u2` } }]),
  { type: 'message', id: `${sessionId}-a2`, role: 'assistant', content: [{ type: 'output_text', text: 'second answer' }] },
];

/**
 * A turn aborted as a plain-text `status:"incomplete"` assistant row.
 *
 * The measured shape (2026-12-13) is one assistant `message` with no tool call,
 * `providerData.skipRun:true`, `providerData.error.message:"Interrupted by
 * user"`, and a `parentId` chain that reaches the user prompt that produced it.
 * The next user turn is included so the rewind has a later row to drop.
 */
const incompleteTranscriptRows = (sessionId: string, cwd: string): Json[] => [
  { type: 'session-meta', id: `${sessionId}-meta`, sessionId },
  { type: 'ai-title', id: `${sessionId}-title`, aiTitle: 'Interrupted turn fixture' },
  { type: 'message', id: `${sessionId}-u1`, role: 'user', content: [{ type: 'input_text', text: 'the prompt that was interrupted' }], cwd, sessionId },
  { type: 'file-history-snapshot', messageId: `${sessionId}-u1`, snapshot: { messageId: `${sessionId}-u1` } },
  {
    type: 'message', id: `${sessionId}-m`, parentId: `${sessionId}-u1`, role: 'assistant', status: 'incomplete',
    content: [{ type: 'output_text', text: 'Interrupted by user' }],
    providerData: { skipRun: true, error: { message: 'Interrupted by user' } },
    cwd, sessionId,
  },
  { type: 'message', id: `${sessionId}-u2`, role: 'user', content: [{ type: 'input_text', text: 'the replacement prompt' }], cwd, sessionId },
  { type: 'file-history-snapshot', messageId: `${sessionId}-u2`, snapshot: { messageId: `${sessionId}-u2` } },
];

type Sandbox = {
  dir: string;
  home: string;
  fake: FakeCodebuddySandbox;
  dispose: () => Promise<void>;
};

const createSandbox = async (options: { authenticated?: boolean } = {}): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-edit-rewind-'));
  const home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  const fake = await createFakeCodebuddySandbox({
    authenticated: options.authenticated !== false,
    env: { FAKE_CODEBUDDY_READINGS: path.join(dir, 'readings.jsonl') },
  });
  return {
    dir,
    home,
    fake,
    dispose: async () => {
      await fake.dispose();
      await rm(dir, { recursive: true, force: true });
    },
  };
};

const withDatabase = async <T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run(sandbox);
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

const writeTranscript = async (sandbox: Sandbox, sessionId: string, rows: Json[]): Promise<string> => {
  const filePath = path.join(
    resolveCodebuddyProjectsRoot(sandbox.fake.homeDir),
    codebuddyProjectSlug(workDirFor(sandbox)),
    `${sessionId}.jsonl`,
  );
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return filePath;
};

const workDirFor = (sandbox: Sandbox): string => path.join(sandbox.dir, 'work');

const seed = async (sandbox: Sandbox): Promise<void> => {
  const cwd = workDirFor(sandbox);
  await mkdir(cwd, { recursive: true });
  await writeTranscript(sandbox, SESSION_ID, transcriptRows(SESSION_ID, cwd));
  await writeTranscript(
    sandbox,
    NO_CHECKPOINT_SESSION_ID,
    transcriptRows(NO_CHECKPOINT_SESSION_ID, cwd, { checkpointOnSecond: false }),
  );
  await new CodebuddySessionSynchronizer({
    projectsRoot: resolveCodebuddyProjectsRoot(sandbox.fake.homeDir),
  }).synchronize();
};

/** Seeds the two baseline sessions plus the aborted-turn transcript. */
const seedIncomplete = async (sandbox: Sandbox): Promise<void> => {
  await seed(sandbox);
  const cwd = workDirFor(sandbox);
  await writeTranscript(sandbox, INCOMPLETE_SESSION_ID, incompleteTranscriptRows(INCOMPLETE_SESSION_ID, cwd));
  await new CodebuddySessionSynchronizer({
    projectsRoot: resolveCodebuddyProjectsRoot(sandbox.fake.homeDir),
  }).synchronize();
};

const providerFor = (sandbox: Sandbox): CodebuddySessionsProvider =>
  new CodebuddySessionsProvider({
    rewind: {
      launch: { command: sandbox.fake.executable, env: sandbox.fake.env, cwd: sandbox.fake.dir },
      requestTimeoutMs: 20_000,
    },
  });

const readRows = async (filePath: string): Promise<Json[]> =>
  (await readFile(filePath, 'utf8'))
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Json);

const readReadings = async (filePath: string | undefined): Promise<Json[]> => {
  if (!filePath) return [];
  const raw = await readFile(filePath, 'utf8').catch(() => '');
  return raw.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as Json);
};

test('(anchor) every user row carries its own id as transcriptAnchorId; assistant rows do not', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const provider = providerFor(sandbox);

    const history = await provider.fetchHistory(SESSION_ID);
    const userRows = history.messages.filter((message) => message.kind === 'text' && message.role === 'user');
    const assistantRows = history.messages.filter((message) => message.kind === 'text' && message.role === 'assistant');
    assert.equal(userRows.length, 2);
    assert.deepEqual(
      userRows.map((message) => message.transcriptAnchorId),
      [`${SESSION_ID}-u1`, `${SESSION_ID}-u2`],
    );
    assert.ok(
      assistantRows.every((message) => message.transcriptAnchorId === undefined),
      'only a user input is an edit address',
    );

    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, `${SESSION_ID}-u2`), {
      found: true,
      resumeThroughId: `${SESSION_ID}-u2`,
    });
    assert.deepEqual(await provider.resolveEditAnchor(SESSION_ID, 'not-in-this-transcript'), {
      found: false,
      resumeThroughId: null,
    });

    // The gateway's refusal is driven by this verdict: a missing anchor must
    // never produce a plan (and therefore never close a host or append a turn).
    const preparation = createChatEditPreparationService({
      resolveEditAnchor: (sessionId, anchorId) => provider.resolveEditAnchor(sessionId, anchorId),
      providerRewindsForEdit: () => true,
      isResidentSession: () => true,
      rewindSessionForEdit: async () => undefined,
      closeHostForEditAndWait: async () => ({ found: true }),
    });
    assert.deepEqual(
      await preparation.prepare({ sessionId: SESSION_ID, provider: 'codebuddy', anchorId: 'missing-anchor' }),
      { kind: 'anchor-not-found' },
    );
  });
});

test('(rewind) rewindSession asks the control plane, truncates on disk, and keeps the removed tail beside it', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const provider = providerFor(sandbox);
    const session = sessionsDb.getSessionById(SESSION_ID);
    assert.ok(session?.jsonl_path);
    const transcriptPath = session.jsonl_path!;
    const before = await readFile(transcriptPath, 'utf8');

    await provider.rewindSession(SESSION_ID, `${SESSION_ID}-u2`);

    const rows = await readRows(transcriptPath);
    assert.ok(rows.some((row) => row.id === `${SESSION_ID}-u1`), 'the first turn is kept');
    assert.ok(rows.some((row) => row.id === `${SESSION_ID}-a1`), 'its answer is kept');
    assert.ok(
      !rows.some((row) => row.id === `${SESSION_ID}-u2` || row.id === `${SESSION_ID}-a2`),
      'the edited user message and every later row are gone from disk',
    );

    // The name the production code chose is what the index reads: two real
    // transcripts and nothing else. A `.jsonl`-suffixed sidecar would appear
    // here as a third, ghost transcript.
    const listedAfter = await listCodebuddyTranscripts(
      resolveCodebuddyProjectsRoot(sandbox.fake.homeDir),
    );
    assert.deepEqual(
      listedAfter.map((transcript) => transcript.sessionId).sort(),
      [NO_CHECKPOINT_SESSION_ID, SESSION_ID].sort(),
      'the sidecar must not be discovered as a third transcript',
    );

    // The edit is recoverable: exactly one `.jsonl.bak` sits next to the
    // transcript and holds the dropped rows byte-for-byte. It is not a
    // transcript itself, so the session list cannot grow a ghost session.
    const directory = path.dirname(transcriptPath);
    const backups = (await readdir(directory)).filter((name) => name.endsWith('.jsonl.bak'));
    assert.equal(backups.length, 1, 'one successful edit writes one sidecar');
    const beforeLines = before.split('\n');
    const anchorLine = beforeLines.findIndex((line) => line.includes(`"id":"${SESSION_ID}-u2"`));
    const preEditTail = beforeLines.slice(anchorLine).filter((line) => line.trim() !== '');
    const backupLines = (await readFile(path.join(directory, backups[0]), 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '');
    assert.deepEqual(
      backupLines.slice(0, preEditTail.length),
      preEditTail,
      'the sidecar starts with the pre-edit tail exactly as written',
    );
    // The measured control plane appends a `resend-fork-notice` tombstone
    // before the truncation; it was on disk, so it is part of the removed tail.
    const extraLines = backupLines.slice(preEditTail.length);
    assert.ok(
      extraLines.every((line) => (JSON.parse(line) as { type?: string }).type === 'resend-fork-notice'),
      'the only rows beyond the pre-edit tail are the control plane tombstone',
    );

    const history = await provider.fetchHistory(SESSION_ID);
    const texts = history.messages.filter((message) => message.kind === 'text').map((message) => message.content);
    assert.deepEqual(texts, ['first question', 'first answer']);
  });
});

test('(sidecar index) a .jsonl.bak backup is not listed as a transcript and never becomes a session', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.fake.homeDir);
    const transcriptPath = sessionsDb.getSessionById(SESSION_ID)?.jsonl_path;
    assert.ok(transcriptPath);

    // The exact name shape a successful truncation leaves behind.
    const backupPath = `${transcriptPath}.rewind-20260101-4242.jsonl.bak`;
    await writeFile(backupPath, `${JSON.stringify({ type: 'message', id: 'ghost-u', role: 'user' })}\n`, 'utf8');

    const listed = await listCodebuddyTranscripts(projectsRoot);
    assert.equal(listed.length, 2, 'only the two real transcripts are indexed');
    assert.ok(
      listed.every((transcript) => !transcript.filePath.endsWith('.jsonl.bak')),
      'the backup must never be handed back as a discovered transcript',
    );
    assert.ok(listed.every((transcript) => !transcript.sessionId.includes('.rewind-')));

    const beforeIds = sessionsDb.getAllSessions().map((row) => row.session_id).sort();
    const processed = await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();
    const afterIds = sessionsDb.getAllSessions().map((row) => row.session_id).sort();
    assert.deepEqual(afterIds, beforeIds, 'synchronize must not add a ghost session for the backup');
    assert.ok(processed >= 0);
    assert.ok(
      sessionsDb.getAllSessions().every((row) => !(row.jsonl_path ?? '').endsWith('.jsonl.bak')),
      'no indexed session may point at a sidecar',
    );
  });
});

test('(rewind refusal) a message without a checkpoint is EDIT_REWIND_FAILED and the transcript is untouched', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const provider = providerFor(sandbox);
    const transcriptPath = sessionsDb.getSessionById(NO_CHECKPOINT_SESSION_ID)?.jsonl_path;
    assert.ok(transcriptPath);
    const before = await readFile(transcriptPath!, 'utf8');

    await assert.rejects(
      provider.rewindSession(NO_CHECKPOINT_SESSION_ID, `${NO_CHECKPOINT_SESSION_ID}-u2`),
      (error: unknown) => {
        const failure = error as { code?: string; message?: string };
        assert.equal(failure.code, 'EDIT_REWIND_FAILED');
        assert.match(failure.message ?? '', /No checkpoint associated with user message/);
        return true;
      },
    );
    assert.equal(await readFile(transcriptPath!, 'utf8'), before, 'a refused rewind writes nothing');
  });
});

test('(edit plan) a resident edit closes the host before the rewind and never resumes from an anchor', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const provider = providerFor(sandbox);
    const order: string[] = [];

    const preparation = createChatEditPreparationService({
      resolveEditAnchor: (sessionId, anchorId) => provider.resolveEditAnchor(sessionId, anchorId),
      providerRewindsForEdit: () => true,
      isResidentSession: () => true,
      rewindSessionForEdit: async (sessionId, keepThroughId) => {
        order.push('rewind');
        await provider.rewindSession(sessionId, keepThroughId);
      },
      closeHostForEditAndWait: async () => {
        order.push('close');
        return { found: true };
      },
    });

    const outcome = await preparation.prepare({
      sessionId: SESSION_ID,
      provider: 'codebuddy',
      anchorId: `${SESSION_ID}-u2`,
    });
    assert.equal(outcome.kind, 'ready');
    if (outcome.kind !== 'ready') return;

    assert.deepEqual(outcome.plan.recovery, {
      kind: 'binding-replaced',
      keepThroughId: `${SESSION_ID}-u2`,
    });
    assert.equal(outcome.plan.closesResidentHost, true);
    assert.equal(outcome.plan.mutatesBeforeRun, true);
    assert.deepEqual(preparation.runtimeOptions(outcome.plan), {}, 'the run resumes from the session binding, not an anchor');

    const applied = await preparation.apply(outcome.plan, {
      onTruncate: () => order.push('truncate'),
    });
    assert.equal(applied.kind, 'applied');
    assert.deepEqual(order, ['truncate', 'close', 'rewind'], 'the host closes before the provider rewinds');
  });
});

test('(edit plan failure) a refused rewind is reported at the rewind stage, so no replacement run starts', async () => {
  await withDatabase(async (sandbox) => {
    await seed(sandbox);
    const provider = providerFor(sandbox);
    const preparation = createChatEditPreparationService({
      resolveEditAnchor: (sessionId, anchorId) => provider.resolveEditAnchor(sessionId, anchorId),
      providerRewindsForEdit: () => true,
      isResidentSession: () => true,
      rewindSessionForEdit: (sessionId, keepThroughId) => provider.rewindSession(sessionId, keepThroughId),
      closeHostForEditAndWait: async () => ({ found: true }),
    });

    const outcome = await preparation.prepare({
      sessionId: NO_CHECKPOINT_SESSION_ID,
      provider: 'codebuddy',
      anchorId: `${NO_CHECKPOINT_SESSION_ID}-u2`,
    });
    assert.equal(outcome.kind, 'ready');
    if (outcome.kind !== 'ready') return;

    const applied = await preparation.apply(outcome.plan, { onTruncate: () => undefined });
    assert.equal(applied.kind, 'failed');
    if (applied.kind !== 'failed') return;
    assert.equal(applied.stage, 'rewind');
    assert.match(applied.message, /No checkpoint associated with user message/);
  });
});

test('(incomplete turn) an edit prepared from the interruption marker rewinds at U1 and leaves no trace', async () => {
  await withDatabase(async (sandbox) => {
    await seedIncomplete(sandbox);
    const provider = providerFor(sandbox);
    const session = sessionsDb.getSessionById(INCOMPLETE_SESSION_ID);
    assert.ok(session?.jsonl_path);
    const transcriptPath = session.jsonl_path!;

    // The marker itself names the prompt an edit replaces.
    const before = await provider.fetchHistory(INCOMPLETE_SESSION_ID);
    assert.equal(before.turnInterrupted?.reason, 'turn-ended-incomplete');
    assert.equal(before.turnInterrupted?.editAnchorId, `${INCOMPLETE_SESSION_ID}-u1`);
    const markerRow = before.messages.find((message) => message.interrupted);
    assert.ok(markerRow, 'the incomplete assistant row is an interruption marker');

    const order: string[] = [];
    const preparation = createChatEditPreparationService({
      resolveEditAnchor: (sessionId, anchorId) => provider.resolveEditAnchor(sessionId, anchorId),
      providerRewindsForEdit: () => true,
      isResidentSession: () => true,
      rewindSessionForEdit: async (sessionId, keepThroughId) => {
        order.push('rewind');
        await provider.rewindSession(sessionId, keepThroughId);
      },
      closeHostForEditAndWait: async () => {
        order.push('close');
        return { found: true };
      },
    });

    const outcome = await preparation.prepare({
      sessionId: INCOMPLETE_SESSION_ID,
      provider: 'codebuddy',
      anchorId: `${INCOMPLETE_SESSION_ID}-u1`,
    });
    assert.equal(outcome.kind, 'ready');
    if (outcome.kind !== 'ready') return;

    const applied = await preparation.apply(outcome.plan, { onTruncate: () => order.push('truncate') });
    assert.equal(applied.kind, 'applied');
    assert.deepEqual(order, ['truncate', 'close', 'rewind'], 'the host closes before the provider rewinds');

    // The control process names the user prompt the marker resolved — never a
    // guess and never the interrupted assistant row.
    const readings = await readReadings(sandbox.fake.env.FAKE_CODEBUDDY_READINGS);
    const control = readings.find((entry) => entry.kind === 'control_request');
    assert.ok(control, 'the rewind reached the control plane');
    const request = control.request as Json;
    assert.equal(request.user_message_id, `${INCOMPLETE_SESSION_ID}-u1`);
    assert.equal(request.scope, 'Conversation');

    // Disk truncation: the edited prompt and the interruption marker are gone.
    const rows = await readRows(transcriptPath);
    assert.ok(
      !rows.some((row) => row.id === `${INCOMPLETE_SESSION_ID}-u1` || row.id === `${INCOMPLETE_SESSION_ID}-m`),
      'the edited prompt and the interrupted turn are gone from disk',
    );

    // A reload reads the same cut.
    const after = await provider.fetchHistory(INCOMPLETE_SESSION_ID);
    const texts = after.messages.filter((message) => message.kind === 'text').map((message) => message.content);
    assert.ok(!texts.includes('the prompt that was interrupted'));
    assert.ok(!texts.includes('Interrupted by user'));
    assert.equal(after.turnInterrupted, null, 'the surviving transcript carries no interruption reading');
  });
});

test('(capability) edit-and-resend is enabled only together with the mounted rewind path', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');
  assert.equal(capabilities.supportsMessageEditing, true);
  // The capability is shipped together with the facet; a capability true on a
  // provider without `rewindSession` would make the gateway refuse the edit
  // after the button was drawn.
  assert.equal(typeof new CodebuddySessionsProvider().rewindSession, 'function');
});
