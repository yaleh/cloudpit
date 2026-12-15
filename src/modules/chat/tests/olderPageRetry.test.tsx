import assert from 'node:assert/strict';

import { render, renderHook, act } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

import type { NormalizedMessage, Project, ProjectSession } from '@/shared/types';
import OlderHistoryBar from '@/modules/chat/transcript/OlderHistoryBar';
import { selectOlderHistory, useChatSessionState, type SessionStore } from '@/modules/chat-session';
import enChat from '@/modules/i18n/locales/en/chat.json';

/**
 * Criterion for the bounded older-page retry and its visible failure state.
 *
 * Three layers, because each owns one half of the contract:
 * - the store's read classifies a failure and retries only the transient arms
 *   (network, 5xx, 429) once — 4xx, timeout and abort take exactly one attempt;
 * - the controller turns a classified failure, and a zero-progress page, into
 *   the bar's `error` state instead of the old silent `return false`;
 * - `Load all` failures do not leak `allMessagesLoaded` and surface Retry.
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

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const SESSION = { id: 'session-1' } as ProjectSession;
const PROJECT = { projectId: 'project-1', path: '/repo', fullPath: '/repo' } as Project;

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

const namedError = (name: string) => Object.assign(new Error(name), { name });

beforeEach(() => {
  HISTORY = Array.from({ length: 200 }, (_, index) => row(index));
  sessionMessages.mockReset();
  sessionMessages.mockImplementation(async (...args: unknown[]) => {
    const options = (args[1] ?? {}) as { limit?: number | null; offset?: number };
    return tailPayload(options.limit === null ? HISTORY.length : options.limit ?? 20, options.offset ?? 0);
  });
  // The fresh-open fill steps on animation frames; keeping frames inert leaves
  // the press under test as the only older-page read in the controller cases.
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function loadTailStore() {
  const { useSessionStore } = await import('@/modules/chat-session');
  const view = renderHook(() => useSessionStore());
  await act(async () => {
    await view.result.current.fetchFromServer('session-1', { limit: 20, offset: 0 });
  });
  return view;
}

/** The store's older-read outcome, as the criterion reads it. */
type FetchMoreOutcome = {
  slot: { hasMore: boolean };
  prependedCount: number;
  failure: { kind: string; status: number | null; retryable: boolean; aborted: boolean } | null;
  aborted: boolean;
};

/** Runs one older read and returns its outcome with the attempts it made. */
async function readOlder(view: Awaited<ReturnType<typeof loadTailStore>>): Promise<{
  result: FetchMoreOutcome;
  attempts: number;
}> {
  const before = sessionMessages.mock.calls.length;
  let result!: FetchMoreOutcome;
  await act(async () => {
    result = await view.result.current.fetchMore('session-1', { limit: 20, retryDelayMs: 0 });
  });
  return { result, attempts: sessionMessages.mock.calls.length - before };
}

const selectorInput = (overrides: Record<string, unknown> = {}) => ({
  isLoadingMoreMessages: false,
  isLoadingAllMessages: false,
  hasMoreMessages: true,
  allMessagesLoaded: false,
  heldMessageCount: 20,
  drawnMessageCount: 20,
  totalMessages: 200,
  ...overrides,
});

const renderBar = (overrides: Record<string, unknown> = {}) =>
  render(
    <OlderHistoryBar
      olderHistory={selectOlderHistory(selectorInput(overrides) as never)}
      isLoadingAllMessages={false}
      loadAllJustFinished={false}
      onLoadOlderPage={() => undefined}
      onLoadAllMessages={() => undefined}
      onRetry={() => undefined}
      onShowEarlier={() => undefined}
      onShowAll={() => undefined}
    />,
  );

const markerOf = (view: { container: HTMLElement }) =>
  view.container.querySelector('[data-older-history]')?.getAttribute('data-older-history') ?? 'missing';

const retryButtonOf = (view: { container: HTMLElement }) =>
  Array.from(view.container.querySelectorAll('button')).find((button) => button.textContent === 'Retry') ?? null;

describe('the store retries only transient older-page failures', () => {
  it('fail-once: one automatic retry lands the page with no error', async () => {
    const view = await loadTailStore();
    sessionMessages.mockRejectedValueOnce(new TypeError('network down'));
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 2, 'a transient failure gets exactly one retry (2 attempts)');
    assert.equal(result.failure, null, 'the retried read succeeded');
    assert.ok(result.prependedCount > 0, 'the page actually advanced');
    assert.equal(markerOf(renderBar({ olderPageError: null })), 'page');
  });

  it('fail-twice: the second refusal surfaces error + Retry', async () => {
    const view = await loadTailStore();
    sessionMessages
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockRejectedValueOnce(new TypeError('network still down'));
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 2, 'the retry budget is one, not unbounded');
    assert.equal(result.failure?.kind, 'network');
    assert.equal(result.failure?.retryable, true);
    const bar = renderBar({ olderPageError: 'failed' });
    assert.equal(markerOf(bar), 'error');
    assert.ok(retryButtonOf(bar), 'the failed bar must offer a manual Retry');
  });

  it('a 4xx is the server answering and is not retried', async () => {
    const view = await loadTailStore();
    sessionMessages.mockResolvedValueOnce({ ok: false, status: 404 });
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 1, '401/403/404 must take exactly one attempt');
    assert.equal(result.failure?.status, 404);
    assert.equal(result.failure?.retryable, false);
  });

  it('the 30 s timeout takes one attempt and is an error, not an abort', async () => {
    const view = await loadTailStore();
    sessionMessages.mockRejectedValueOnce(namedError('TimeoutError'));
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 1, 'a timeout is not retried');
    assert.equal(result.failure?.kind, 'timeout');
    assert.equal(result.failure?.aborted, false);
  });

  it('an abort is superseded work, never a user-visible error', async () => {
    const view = await loadTailStore();
    sessionMessages.mockRejectedValueOnce(namedError('AbortError'));
    const { result, attempts } = await readOlder(view);
    assert.equal(attempts, 1);
    assert.equal(result.aborted, true);
    assert.equal(result.failure, null, 'an abort must not become the bar error');
    assert.notEqual(markerOf(renderBar({ olderPageError: null })), 'error');
  });

  it('Load all reads once and reports the failed slot', async () => {
    const view = await loadTailStore();
    const before = sessionMessages.mock.calls.length;
    sessionMessages.mockResolvedValueOnce({ ok: false, status: 500 });
    await act(async () => {
      await view.result.current.fetchFromServer('session-1', { limit: null, offset: 0 });
    });
    assert.equal(sessionMessages.mock.calls.length - before, 1, 'Load all takes no automatic retry');
    assert.equal(view.result.current.getSessionSlot('session-1')!.status, 'error');
  });
});

/* ------------------------------------------------------------------ */
/*  Controller: the failure becomes the bar's state, not a silent revert */
/* ------------------------------------------------------------------ */

const baseMessage = row(0);

function makeSlot(overrides: Record<string, unknown> = {}) {
  return {
    fetchedAt: 1,
    status: 'idle' as const,
    total: 200,
    hasMore: true,
    offset: 20,
    startIndex: 180,
    endIndex: 200,
    attached: true,
    serverMessages: [baseMessage],
    realtimeMessages: [],
    deliveryRows: [],
    ...overrides,
  };
}

function controllerStore(options: {
  fetchMoreResult?: unknown;
  fullReadSlot?: unknown;
} = {}) {
  const slot = makeSlot();
  /** Mirrors the real store's per-session failure map (the controller only reads it). */
  const failures = new Map<string, { code: 'failed' | 'zero-progress'; source: 'older' | 'all' }>();
  const recordFetchMore = (sessionId: string, result: {
    slot: { hasMore: boolean };
    prependedCount: number;
    failure: unknown;
    aborted: boolean;
  }) => {
    if (result.aborted) {
      failures.delete(sessionId);
    } else if (result.failure) {
      failures.set(sessionId, { code: 'failed', source: 'older' });
    } else if (result.prependedCount === 0 && result.slot.hasMore) {
      failures.set(sessionId, { code: 'zero-progress', source: 'older' });
    }
  };
  return {
    setActiveSession: vi.fn(),
    getMessages: vi.fn(() => [baseMessage]),
    getSessionSlot: vi.fn(() => slot),
    getTurnInterrupted: vi.fn(() => null),
    isStale: vi.fn(() => false),
    getOlderPageFailure: vi.fn((sessionId: string) => failures.get(sessionId)?.code ?? null),
    getOlderPageFailureSource: vi.fn((sessionId: string) => failures.get(sessionId)?.source ?? 'older'),
    setOlderPageFailure: vi.fn((sessionId: string, source: 'older' | 'all', code: 'failed' | 'zero-progress') => {
      failures.set(sessionId, { code, source });
    }),
    clearOlderPageFailure: vi.fn((sessionId: string) => {
      failures.delete(sessionId);
    }),
    fetchFromServer: vi.fn(async (
      sessionId: string,
      opts: { limit?: number | null; trackOlderPageFailure?: boolean } = {},
    ) => {
      const result = (opts.limit === null && options.fullReadSlot ? options.fullReadSlot : slot) as {
        status?: string;
      };
      if (opts.trackOlderPageFailure) {
        if (result.status === 'error') failures.set(sessionId, { code: 'failed', source: 'all' });
        else failures.delete(sessionId);
      }
      return result;
    }),
    fetchMore: vi.fn(async (sessionId: string) => {
      const result = (options.fetchMoreResult ?? { slot, prependedCount: 20, failure: null, aborted: false }) as {
        slot: { hasMore: boolean };
        prependedCount: number;
        failure: unknown;
        aborted: boolean;
      };
      recordFetchMore(sessionId, result);
      return result;
    }),
    refreshLatestFromServer: vi.fn(async () => ({ slot, applied: true, changed: false, deferred: false })),
    appendRealtime: vi.fn(),
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
  } as unknown as SessionStore;
}

const baseInputs = (store: SessionStore) => ({
  isActive: true,
  selectedProject: PROJECT,
  selectedSession: SESSION,
  ws: null,
  sendMessage: vi.fn(),
  externalMessageUpdate: 0,
  newSessionTrigger: 0,
  resetStreamingState: vi.fn(),
  statusCheckSentAtRef: { current: new Map<string, number>() },
  lastSeqRef: { current: new Map() },
  sessionStore: store,
});

function paneElement() {
  const pane = document.createElement('div');
  let top = 0;
  Object.defineProperties(pane, {
    scrollHeight: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 400 },
    scrollTop: { configurable: true, get: () => top, set: (next: number) => { top = next; } },
  });
  document.body.appendChild(pane);
  return pane;
}

/** Mounts the public hook over a fake store and waits for its first page. */
async function mountState(store: SessionStore) {
  const inputs = baseInputs(store);
  const view = renderHook(() => useChatSessionState(inputs));
  const pane = paneElement();
  (view.result.current.scrollContainerRef as { current: HTMLDivElement | null }).current = pane;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  assert.equal(view.result.current.hasMoreMessages, true, 'the first page must land before the press');
  return { view, pane };
}

describe('a failed older-page read becomes the visible error state', () => {
  it('a failure that outlived its retry shows error + Retry and keeps the count', async () => {
    const slot = makeSlot();
    const store = controllerStore({
      fetchMoreResult: {
        slot,
        prependedCount: 0,
        failure: { kind: 'network', status: null, retryable: true, aborted: false },
        aborted: false,
      },
    });
    const { view, pane } = await mountState(store);
    await act(async () => {
      view.result.current.loadOlderPage();
    });
    await act(async () => {
      await vi.waitFor(() => assert.equal(view.result.current.olderPageError, 'failed'));
    });
    const snapshot = view.result.current;
    const bar = renderBar({
      hasMoreMessages: snapshot.hasMoreMessages,
      totalMessages: snapshot.totalMessages,
      olderPageError: snapshot.olderPageError,
    });
    assert.equal(markerOf(bar), 'error');
    assert.ok(retryButtonOf(bar));
    assert.equal(bar.container.querySelector('[data-older-history-shown]')?.getAttribute('data-older-history-shown'), '20');
    view.unmount();
    pane.remove();
  });

  it('zero progress is an error, not a silent page revert', async () => {
    const slot = makeSlot();
    const store = controllerStore({
      fetchMoreResult: { slot, prependedCount: 0, failure: null, aborted: false },
    });
    const { view, pane } = await mountState(store);
    await act(async () => {
      view.result.current.loadOlderPage();
    });
    await act(async () => {
      await vi.waitFor(() => assert.equal(view.result.current.olderPageError, 'zero-progress'));
    });
    const bar = renderBar({ olderPageError: view.result.current.olderPageError });
    assert.equal(markerOf(bar), 'error');
    assert.equal(bar.container.querySelector('[data-older-history-error]')?.getAttribute('data-older-history-error'), 'zero-progress');
    assert.ok(retryButtonOf(bar));
    view.unmount();
    pane.remove();
  });

  it('a superseded read draws no error', async () => {
    const slot = makeSlot();
    const store = controllerStore({
      fetchMoreResult: { slot, prependedCount: 0, failure: null, aborted: true },
    });
    const { view, pane } = await mountState(store);
    await act(async () => {
      view.result.current.loadOlderPage();
    });
    await act(async () => {
      await vi.waitFor(() => assert.equal((store.fetchMore as ReturnType<typeof vi.fn>).mock.calls.length, 1));
      await Promise.resolve();
    });
    assert.equal(view.result.current.olderPageError, null);
    view.unmount();
    pane.remove();
  });

  it('Load all failure shows error + Retry without leaking allMessagesLoaded', async () => {
    const store = controllerStore({ fullReadSlot: makeSlot({ status: 'error' }) });
    const { view, pane } = await mountState(store);
    await act(async () => {
      view.result.current.loadAllMessages();
    });
    await act(async () => {
      await vi.waitFor(() => assert.equal(view.result.current.olderPageError, 'failed'));
    });
    const snapshot = view.result.current;
    assert.equal(snapshot.allMessagesLoaded, false, 'a failed full read must not claim everything loaded');
    assert.equal(snapshot.hasMoreMessages, true, 'the older page is still there for Retry');
    assert.ok(retryButtonOf(renderBar({
      hasMoreMessages: snapshot.hasMoreMessages,
      totalMessages: snapshot.totalMessages,
      olderPageError: snapshot.olderPageError,
    })));
    view.unmount();
    pane.remove();
  });
});
