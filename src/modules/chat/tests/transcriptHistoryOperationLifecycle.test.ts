import assert from 'node:assert/strict';

import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import {
  admitOlderPageOperation,
  createEmptySlot,
  createOlderPageOperationLedger,
  createOlderPageOperationLedgerStore,
  isOlderPageOperationLatched,
  isOlderPageReadLatched,
  noteOlderPageAttempt,
  olderPageCursorRevision,
  settleOlderPageOperation,
  type OlderPageFetchResult,
  type OlderPageOperationKey,
} from '@/modules/chat-session';

/**
 * Criterion for the older-history operation lifecycle (ADR-007 dark-axis sibling
 * of the failure latch): one request identity, the bounded retry inside the
 * reader, a cursor-scoped failure latch that passive reads cannot reopen, an
 * explicit Retry that starts a new chain, and an abort that is not an error.
 *
 * Two layers:
 * - the pure ledger — phases, request ids, cursor matching, latch transitions —
 *   replayed without a network or a React render;
 * - the real session store over a mocked `api.providers.sessionMessages`, so the
 *   reader's classified failure and the ledger's latch are asserted together.
 */

const sessionMessages = vi.fn();
const sessionTokenUsage = vi.fn(async (..._args: unknown[]) => ({ ok: false, json: async () => ({}) }));

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      sessionMessages: (...args: unknown[]) => sessionMessages(...args),
      sessionTokenUsage: (...args: unknown[]) => sessionTokenUsage(...args),
    },
  },
}));

const row = (index: number): NormalizedMessage => ({
  id: `m${index}`,
  kind: 'text',
  role: index % 2 === 0 ? 'user' : 'assistant',
  provider: 'claude',
  sessionId: 'session-1',
  content: `message ${index}`,
  timestamp: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
} as NormalizedMessage);

const ok = (data: unknown) => ({ ok: true, json: async () => ({ data }) });

let HISTORY: NormalizedMessage[] = [];

const tailPayload = (limit: number, offset: number) => {
  const end = Math.max(0, HISTORY.length - offset);
  const start = Math.max(0, end - limit);
  return ok({ messages: HISTORY.slice(start, end), total: HISTORY.length, hasMore: start > 0 });
};

/** The default transport: a real tail page for the offset/limit asked for. */
const defaultHistoryImpl = async (...args: unknown[]) => {
  const options = (args[1] ?? {}) as { limit?: number | null; offset?: number };
  return tailPayload(options.limit === null ? HISTORY.length : options.limit ?? 20, options.offset ?? 0);
};

const namedError = (name: string) => Object.assign(new Error(name), { name });

beforeEach(() => {
  HISTORY = Array.from({ length: 200 }, (_, index) => row(index));
  sessionMessages.mockReset();
  sessionMessages.mockImplementation(defaultHistoryImpl);
});

afterEach(() => {
  vi.resetModules();
});

/* ------------------------------------------------------------------ */
/*  Pure ledger                                                        */
/* ------------------------------------------------------------------ */

const keyOf = (cursorRevision: string, sessionId = 'session-1'): OlderPageOperationKey => ({
  sessionId,
  strategy: 'older',
  cursorRevision,
});

describe('the operation ledger gives every accepted read a request identity', () => {
  it('moves accepted → loading → retrying → success and allocates one id per chain', () => {
    let ledger = createOlderPageOperationLedger();
    const first = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    assert.equal(first.admitted, true);
    if (!first.admitted) return;
    assert.equal(first.operation.requestId, 1);
    assert.equal(first.operation.phase, 'accepted');
    ledger = first.ledger;

    ledger = noteOlderPageAttempt(ledger, 1, 1);
    assert.equal(ledger.current?.phase, 'loading');
    assert.equal(ledger.current?.attempts, 1);

    ledger = noteOlderPageAttempt(ledger, 1, 2);
    assert.equal(ledger.current?.phase, 'retrying');
    assert.equal(ledger.current?.attempts, 2);
    assert.equal(ledger.nextRequestId, 2, 'attempts inside a chain never allocate an id');

    ledger = settleOlderPageOperation(ledger, 1, { phase: 'success' });
    assert.equal(ledger.current?.phase, 'success');
    assert.equal(ledger.latch, null);

    const second = admitOlderPageOperation(ledger, keyOf('offset:40:total:200'), 'automatic');
    assert.equal(second.admitted, true);
    if (second.admitted) assert.equal(second.operation.requestId, 2);
  });
});

describe('a final failure latches its exact session/strategy/cursor', () => {
  const failedLedger = () => {
    let ledger = createOlderPageOperationLedger();
    const admission = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    if (!admission.admitted) throw new Error('admission failed');
    ledger = noteOlderPageAttempt(admission.ledger, 1, 1);
    ledger = noteOlderPageAttempt(ledger, 1, 2);
    return settleOlderPageOperation(ledger, 1, {
      phase: 'failed',
      failure: { kind: 'http', status: 500, retryable: true, aborted: false },
    });
  };

  it('an automatic read at the same cursor is refused, at a new cursor it is admitted', () => {
    const ledger = failedLedger();
    assert.equal(ledger.latch?.phase, 'failed');
    assert.equal(ledger.latch?.requestId, 1);
    assert.equal(ledger.current?.phase, 'failed');
    assert.equal(ledger.current?.attempts, 2);

    const blocked = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    assert.equal(blocked.admitted, false);
    assert.equal(blocked.ledger.nextRequestId, 2, 'a refused read allocates no id');

    const moved = admitOlderPageOperation(ledger, keyOf('offset:20:total:210'), 'automatic');
    assert.equal(moved.admitted, true, 'a moved window revision is a different cursor');
  });

  it('explicit Retry clears the latch and starts one new chain', () => {
    const ledger = failedLedger();
    const retry = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'explicit');
    assert.equal(retry.admitted, true);
    if (!retry.admitted) return;
    assert.equal(retry.operation.requestId, 2);
    assert.equal(retry.ledger.latch, null);
    assert.equal(retry.ledger.current?.attempts, 0);
  });

  it('a 4xx and a timeout latch after exactly one attempt', () => {
    for (const failure of [
      { kind: 'http' as const, status: 404, retryable: false, aborted: false },
      { kind: 'timeout' as const, status: null, retryable: false, aborted: false },
    ]) {
      let ledger = createOlderPageOperationLedger();
      const admission = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
      if (!admission.admitted) throw new Error('admission failed');
      ledger = noteOlderPageAttempt(admission.ledger, 1, 1);
      const settled = settleOlderPageOperation(ledger, 1, { phase: 'failed', failure });
      assert.equal(settled.current?.attempts, 1);
      assert.equal(settled.latch?.phase, 'failed');
    }
  });

  it('zero progress latches under its own phase', () => {
    let ledger = createOlderPageOperationLedger();
    const admission = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    if (!admission.admitted) throw new Error('admission failed');
    ledger = settleOlderPageOperation(admission.ledger, 1, { phase: 'zero-progress', failure: null });
    assert.equal(ledger.latch?.phase, 'zero-progress');
    assert.equal(ledger.current?.phase, 'zero-progress');
  });
});

describe('abort and session switch are not failures', () => {
  it('an aborted read creates no latch and the next automatic read is admitted', () => {
    let ledger = createOlderPageOperationLedger();
    const admission = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    if (!admission.admitted) throw new Error('admission failed');
    ledger = noteOlderPageAttempt(admission.ledger, 1, 1);
    ledger = settleOlderPageOperation(ledger, 1, { phase: 'aborted' });
    assert.equal(ledger.current?.phase, 'aborted');
    assert.equal(ledger.latch, null);
    assert.equal(isOlderPageOperationLatched(ledger, keyOf('offset:20:total:200')), false);
    assert.equal(
      admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic').admitted,
      true,
    );
  });

  it('a latch for one session does not describe the same cursor in another', () => {
    let ledger = createOlderPageOperationLedger();
    const admission = admitOlderPageOperation(ledger, keyOf('offset:20:total:200', 'session-1'), 'automatic');
    if (!admission.admitted) throw new Error('admission failed');
    ledger = settleOlderPageOperation(admission.ledger, 1, {
      phase: 'failed',
      failure: { kind: 'network', status: null, retryable: true, aborted: false },
    });
    assert.equal(
      admitOlderPageOperation(ledger, keyOf('offset:20:total:200', 'session-2'), 'automatic').admitted,
      true,
    );
  });

  it('a late settle for a superseded request id changes nothing', () => {
    let ledger = createOlderPageOperationLedger();
    const first = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'automatic');
    if (!first.admitted) throw new Error('admission failed');
    ledger = first.ledger;
    const second = admitOlderPageOperation(ledger, keyOf('offset:20:total:200'), 'explicit');
    if (!second.admitted) throw new Error('admission failed');
    ledger = second.ledger;
    const settled = settleOlderPageOperation(ledger, 1, {
      phase: 'failed',
      failure: { kind: 'network', status: null, retryable: true, aborted: false },
    });
    assert.equal(settled, ledger, 'the superseded chain cannot latch the cursor');
  });
});

describe('the cursor revision describes the window a read consumed', () => {
  it('uses offset/total for a tail page and start/first-id for an id-anchored window', () => {
    const slot = createEmptySlot();
    slot.offset = 20;
    slot.total = 200;
    slot.startIndex = 180;
    slot.serverMessages = [row(180), row(181)];
    assert.equal(olderPageCursorRevision(slot, 'older'), 'offset:20:total:200');
    assert.equal(olderPageCursorRevision(slot, 'window'), 'start:180:m180');
    slot.serverMessages = [row(181), row(182)];
    assert.notEqual(olderPageCursorRevision(slot, 'window'), 'start:180:m180');
  });

  it('the ledger store reports a latch only for the slot it describes', () => {
    const store = createOlderPageOperationLedgerStore();
    const slot = createEmptySlot();
    slot.offset = 20;
    slot.total = 200;
    assert.equal(isOlderPageReadLatched(store, 'session-1', slot), false);
    let ledger = store.read('session-1');
    const admission = admitOlderPageOperation(
      ledger,
      { sessionId: 'session-1', strategy: 'older', cursorRevision: olderPageCursorRevision(slot, 'older') },
      'automatic',
    );
    if (!admission.admitted) throw new Error('admission failed');
    ledger = settleOlderPageOperation(admission.ledger, 1, {
      phase: 'failed',
      failure: { kind: 'network', status: null, retryable: true, aborted: false },
    });
    store.write('session-1', ledger);
    assert.equal(isOlderPageReadLatched(store, 'session-1', slot), true);
    slot.total = 210;
    assert.equal(isOlderPageReadLatched(store, 'session-1', slot), false);
  });
});

/* ------------------------------------------------------------------ */
/*  The real store: classification, latch, explicit Retry, abort       */
/* ------------------------------------------------------------------ */

type StoreView = Awaited<ReturnType<typeof loadTailStore>>;

async function loadTailStore(sessionId = 'session-1') {
  const { useSessionStore } = await import('@/modules/chat-session');
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    await view.result.current.fetchFromServer(sessionId, { limit: 20, offset: 0 });
  });
  return view;
}

const readOlder = async (view: StoreView, origin?: 'automatic' | 'explicit', sessionId = 'session-1') => {
  const before = sessionMessages.mock.calls.length;
  let result!: OlderPageFetchResult;
  await act(async () => {
    result = await view.result.current.fetchMore(sessionId, { limit: 20, retryDelayMs: 0, origin });
  });
  return { result, attempts: sessionMessages.mock.calls.length - before };
};

describe('the store latches a failed cursor and only explicit Retry reopens it', () => {
  it('persistent 5xx exhausts the bounded retry, records the lifecycle, and latches', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValue({ ok: false, status: 500 });
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 2, 'one automatic retry, then the chain settles');
    assert.equal(result.failure?.status, 500);
    assert.equal(view.result.current.getOlderPageFailure('session-1'), 'failed');
    const operation = view.result.current.getOlderPageOperation?.('session-1');
    assert.equal(operation?.phase, 'failed');
    assert.equal(operation?.attempts, 2);
    assert.equal(operation?.requestId, 1);
    assert.equal(operation?.key.strategy, 'older');
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), true);
  });

  it('an automatic read at the latched cursor issues no transport request', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValue({ ok: false, status: 500 });
    await readOlder(view);
    const afterFailure = sessionMessages.mock.calls.length;
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 0, 'the latched cursor is closed to passive reads');
    assert.equal(sessionMessages.mock.calls.length, afterFailure);
    assert.equal(result.prependedCount, 0);
    assert.equal(result.failure, null);
    assert.equal(result.aborted, false);
    assert.equal(view.result.current.getOlderPageFailure('session-1'), 'failed', 'the error stays visible');
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.requestId, 1, 'no new chain');
  });

  it('explicit Retry starts exactly one new chain and clears the latch on success', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValue({ ok: false, status: 500 });
    await readOlder(view);
    const afterFailure = sessionMessages.mock.calls.length;

    sessionMessages.mockImplementation(async (...args: unknown[]) => {
      const options = (args[1] ?? {}) as { limit?: number | null; offset?: number };
      return tailPayload(options.limit ?? 20, options.offset ?? 0);
    });
    const { result, attempts } = await readOlder(view, 'explicit');
    assert.equal(attempts, 1, 'the retry lands on its first attempt');
    assert.equal(sessionMessages.mock.calls.length, afterFailure + 1);
    assert.ok(result.prependedCount > 0);
    assert.equal(view.result.current.getOlderPageFailure('session-1'), null);
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), false);
    const operation = view.result.current.getOlderPageOperation?.('session-1');
    assert.equal(operation?.requestId, 2, 'the retry is a new request id, not the failed chain');
    assert.equal(operation?.phase, 'success');
    assert.equal(operation?.origin, 'explicit');
  });

  it('an explicit retry that fails again spends one fresh bounded budget', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValue({ ok: false, status: 500 });
    await readOlder(view);
    const afterFailure = sessionMessages.mock.calls.length;
    const { attempts } = await readOlder(view, 'explicit');
    assert.equal(attempts, 2, 'a new chain gets its own single automatic retry');
    assert.equal(sessionMessages.mock.calls.length, afterFailure + 2);
    const operation = view.result.current.getOlderPageOperation?.('session-1');
    assert.equal(operation?.requestId, 2);
    assert.equal(operation?.attempts, 2);
    assert.equal(operation?.phase, 'failed');
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), true);
  });

  it('a 4xx and a timeout each take one attempt and latch', async () => {
    for (const install of [
      () => sessionMessages.mockResolvedValue({ ok: false, status: 404 }),
      () => sessionMessages.mockRejectedValueOnce(namedError('TimeoutError')),
    ]) {
      sessionMessages.mockReset();
      sessionMessages.mockImplementation(defaultHistoryImpl);
      const view = await loadTailStore();
      install();
      const { result, attempts } = await readOlder(view);
      assert.equal(attempts, 1);
      assert.equal(result.failure?.retryable, false);
      assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), true);
    }
  });

  it('zero progress is latched instead of silently reverting', async () => {
    const view = await loadTailStore();
    // An older read that overlaps the cache twice: the tail page keeps coming
    // back, so no row can be prepended while `hasMore` remains true.
    sessionMessages.mockImplementation(async (...args: unknown[]) => {
      const options = (args[1] ?? {}) as { limit?: number | null; offset?: number };
      if ((options.offset ?? 0) > 0) return tailPayload(options.limit ?? 20, 0);
      return tailPayload(options.limit ?? 20, 0);
    });
    const { result } = await readOlder(view);
    assert.equal(result.prependedCount, 0);
    assert.equal(result.slot.hasMore, true);
    assert.equal(view.result.current.getOlderPageFailure('session-1'), 'zero-progress');
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.phase, 'zero-progress');
    const after = sessionMessages.mock.calls.length;
    await readOlder(view);
    assert.equal(sessionMessages.mock.calls.length, after, 'a zero-progress cursor is latched too');
  });

  it('an abort is superseded work: no failure, no latch, the next read is admitted', async () => {
    const view = await loadTailStore();
    sessionMessages.mockRejectedValueOnce(namedError('AbortError'));
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 1);
    assert.equal(result.aborted, true);
    assert.equal(result.failure, null);
    assert.equal(view.result.current.getOlderPageFailure('session-1'), null);
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), false);
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.phase, 'aborted');

    const next = await readOlder(view);
    assert.equal(next.attempts, 1, 'the cursor is not latched by an abort');
    assert.equal(next.result.failure, null);
  });

  it('a session switch does not inherit the other session\'s latch', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValue({ ok: false, status: 500 });
    await readOlder(view);
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-1'), true);

    sessionMessages.mockImplementation(defaultHistoryImpl);
    await act(async () => {
      await view.result.current.fetchFromServer('session-2', { limit: 20, offset: 0 });
    });
    const before = sessionMessages.mock.calls.length;
    await readOlder(view, 'automatic', 'session-2');
    assert.equal(sessionMessages.mock.calls.length - before, 1, 'the other session is not latched');
    assert.equal(view.result.current.isOlderPageCursorLatched?.('session-2'), false);
  });

  it('the ledger exposes loading and retrying while the chain is in flight', async () => {
    const view = await loadTailStore();
    const resolvers: Array<(value: unknown) => void> = [];
    const rejecters: Array<(error: unknown) => void> = [];
    sessionMessages.mockImplementation(() => new Promise((resolve, reject) => {
      resolvers.push(resolve);
      rejecters.push(reject);
    }));

    let pending!: Promise<unknown>;
    act(() => {
      pending = view.result.current.fetchMore('session-1', { limit: 20, retryDelayMs: 0 });
    });
    await vi.waitFor(() => assert.equal(resolvers.length, 1));
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.phase, 'loading');
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.attempts, 1);

    rejecters[0](new TypeError('network down'));
    await vi.waitFor(() => assert.equal(resolvers.length, 2));
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.phase, 'retrying');
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.attempts, 2);

    resolvers[1](tailPayload(20, 20));
    await act(async () => { await pending; });
    assert.equal(view.result.current.getOlderPageOperation?.('session-1')?.phase, 'success');
  });
});
