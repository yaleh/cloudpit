import assert from 'node:assert/strict';

import { describe, it, vi } from 'vitest';

import type { NormalizedMessage, ServerEvent } from '@/shared/types';
import { computeMerged } from '@/modules/chat-session/store/core/sessionStoreRows';
import { createTranscriptMergeTelemetry } from '@/modules/chat-session/store/core/sessionStoreJoin';
import { unionWindowBack, unionWindowFront } from '@/modules/chat-session/store/session/sessionStoreWindow';
import { createSessionWorkspace } from '@/modules/chat-session/store/workspace/sessionWorkspaceStore';
import { createSessionStreamBuffers } from '@/modules/chat-session/store/workspace/sessionWorkspaceStreams';
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';

/**
 * Idempotence at the two boundaries a replay crosses.
 *
 * The frame ingest drops a `(sessionId, runId, seq)` this connection already
 * consumed. This file pins the layer beneath it — the per-block accumulator and
 * the live/persisted join — so a redelivery that reaches either still contributes
 * its text once, a settled block cannot be reopened, and one persisted row id is
 * one rendered row. The negative controls are the shapes a text-equality join
 * gets wrong: two named blocks that read the same, and two turns that do.
 */

const SID = 'session-replay';
const BLOCK = 'msg-1:0';
const BASE = Date.parse('2026-12-16T10:00:00.000Z');
const at = (offsetMs: number) => new Date(BASE + offsetMs).toISOString();

const delta = (
  content: string,
  seq: number,
  over: Partial<ServerEvent> = {},
): ServerEvent => ({
  kind: 'stream_delta',
  sessionId: SID,
  content,
  blockKey: BLOCK,
  timestamp: at(0),
  runId: 'run-1',
  seq,
  ...over,
});

const streamEnd = (over: Partial<ServerEvent> = {}): ServerEvent => ({
  kind: 'stream_end',
  sessionId: SID,
  blockKey: BLOCK,
  ...over,
});

/** A workspace driven exactly as the socket drives it, with no React in the way. */
function replayWorkspace() {
  const workspace = createSessionWorkspace();
  workspace.bindRuntime({ viewSessionId: SID, provider: 'claude' });
  const apply = (events: ServerEvent[]) => {
    for (const event of events) workspace.ingestFrame(event);
    workspace.flushStreams();
  };
  const transcript = () => workspace.getMessages(SID).map((row) => ({
    id: row.id,
    kind: row.kind,
    role: row.role,
    content: row.content,
    blockKey: row.blockKey,
  }));
  return { workspace, apply, transcript };
}

const msg = (over: Partial<NormalizedMessage>): NormalizedMessage => ({
  provider: 'agy',
  sessionId: SID,
  ...over,
} as NormalizedMessage);

const body = (id: string, content: string, offsetMs: number, blockKey?: string) => msg({
  id,
  kind: 'text',
  role: 'assistant',
  content,
  timestamp: at(offsetMs),
  ...(blockKey ? { blockKey } : {}),
});

describe('applying one event log twice', () => {
  it('the accumulator drops a redelivery that bypassed the connection ledger', () => {
    const updates: string[] = [];
    const store = {
      updateStreaming: (_sessionId: string, text: string) => { updates.push(text); },
      finalizeStreaming: () => undefined,
    } as unknown as SessionStore;
    const buffers = createSessionStreamBuffers(store);

    buffers.accumulateDelta(SID, 'alpha ', BLOCK, undefined, { runId: 'run-1', seq: 1 });
    buffers.accumulateDelta(SID, 'alpha ', BLOCK, undefined, { runId: 'run-1', seq: 1 });
    buffers.flush(SID);

    assert.equal(updates.at(-1), 'alpha ', 'the block boundary is idempotent on its own identity');
  });

  it('leaves the transcript byte-for-byte the same', () => {
    const { apply, transcript } = replayWorkspace();
    const log = [delta('one ', 1), delta('two ', 2), delta('three', 3), streamEnd()];

    apply(log);
    const first = transcript();
    apply(log);
    const second = transcript();

    assert.deepEqual(second, first, 'a replayed log rewrites nothing');
    assert.equal(first.length, 1, 'the reply is one row');
    assert.equal(first[0].content, 'one two three');
  });

  it('a replayed prefix is a no-op and the missed frame still lands', () => {
    const { apply, transcript } = replayWorkspace();

    apply([delta('a', 1), delta('b', 2)]);
    apply([delta('a', 1), delta('b', 2), delta('c', 3)]);
    apply([streamEnd()]);

    const rows = transcript();
    assert.equal(rows.length, 1, 'the reconnect replay neither duplicates nor re-settles a row');
    assert.equal(rows[0].content, 'abc', 'each frame identity contributed once');
    assert.equal(rows[0].kind, 'text', 'the settle still runs for the frame that names the end');
  });

  it('the applied cursor does not regress across the replay', () => {
    const { workspace, apply } = replayWorkspace();

    apply([delta('a', 1), delta('b', 2)]);
    const afterLive = workspace.getReplayCursor(SID) as { runId?: string; seq?: number } | undefined;
    apply([delta('a', 1), delta('b', 2)]);
    const afterReplay = workspace.getReplayCursor(SID) as { runId?: string; seq?: number } | undefined;

    assert.equal(afterLive?.seq, 2);
    assert.deepEqual(afterReplay, afterLive, 'replaying an applied prefix never moves the cursor backwards');
  });
});

describe('the join is by identity', () => {
  it('two distinct named blocks with identical text remain two rows', () => {
    const merged = computeMerged([
      body('srv-1', 'same words', 100, 'agy-1-1'),
      body('srv-2', 'same words', 200, 'agy-1-2'),
    ], []);
    assert.equal(merged.length, 2, 'two block identities are two rows however alike they read');
  });

  it('two turns with identical text remain two rows', () => {
    const merged = computeMerged([
      msg({ id: 'u1', kind: 'text', role: 'user', content: 'prompt', timestamp: at(0) }),
      body('srv-1', 'same words', 100),
      msg({ id: 'u2', kind: 'text', role: 'user', content: 'prompt', timestamp: at(200) }),
      body('srv-2', 'same words', 300),
    ], []);
    assert.equal(merged.length, 4, 'a turn boundary is not a text-equality fold');
  });

  it('counts a keyed join as identity and never as text equality', () => {
    const telemetry = createTranscriptMergeTelemetry();
    const merged = computeMerged(
      [body('srv-1', 'reply', 100, BLOCK)],
      [msg({ id: 'live:1', kind: 'stream_delta', content: 'reply', blockKey: BLOCK, timestamp: at(200) })],
      0,
      telemetry,
    );

    assert.equal(merged.length, 1, 'the live copy and the persisted row are one block');
    assert.ok(telemetry.keyedIdentityJoins >= 1, 'the block identity made the join');
    assert.equal(telemetry.unkeyedTextEqualityJoins, 0, 'text equality was not consulted');
  });

  it('counts the unkeyed fallback explicitly, as the scheduled legacy path', () => {
    const telemetry = createTranscriptMergeTelemetry();
    const merged = computeMerged(
      [body('srv-1', 'reply', 100)],
      [msg({ id: 'live:1', kind: 'text', role: 'assistant', content: 'reply', timestamp: at(200) })],
      0,
      telemetry,
    );

    assert.equal(merged.length, 1, 'an unkeyed provider still draws its reply once');
    assert.ok(telemetry.unkeyedTextEqualityJoins >= 1, 'the text fallback is counted');
    assert.equal(telemetry.keyedIdentityJoins, 0, 'there was no block identity to join on');
  });
});

describe('duplicate server rows and pagination boundaries', () => {
  it('rejects a repeated server row id in dev and renders it once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const telemetry = createTranscriptMergeTelemetry();
      const row = body('srv-dup', 'reply', 100, BLOCK);
      const merged = computeMerged([row, row], [], 0, telemetry);

      assert.equal(merged.length, 1, 'one id is one row');
      assert.equal(telemetry.duplicateServerRowIds, 1, 'the drop is a reading');
      assert.ok(
        warn.mock.calls.some((call) => String(call[0]).includes('duplicate server row id srv-dup')),
        'dev names the duplicate id',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('unions a page boundary by id, not by equal text', () => {
    const cached = [body('cached-boundary', 'same words', 200), body('cached-tail', 'later', 300)];

    const sameTextDifferentId = [body('page-other', 'later', 300), body('page-2', 'after', 400)];
    assert.equal(
      unionWindowBack(cached, sameTextDifferentId).length,
      4,
      'a boundary that merely reads the same is not the same row',
    );

    const sameId = [body('cached-tail', 'stale words', 300), body('page-2', 'after', 400)];
    assert.deepEqual(
      unionWindowBack(cached, sameId).map((row) => row.id),
      ['cached-boundary', 'cached-tail', 'page-2'],
      'the shared id is the overlap, whatever its cached text says',
    );

    assert.equal(
      unionWindowFront(cached, [body('page-0', 'before', 100), body('cached-boundary', 'same words', 200)]).length,
      3,
      'the front boundary is an id comparison too',
    );
  });
});
