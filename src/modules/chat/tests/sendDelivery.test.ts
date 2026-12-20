import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat-composer';
import { createSendDelivery, readSendDeliveryTimeoutMs } from '@/modules/chat-session';
import type { LLMProvider, PermissionMode, Project, ProjectSession, ServerEvent } from '@/shared/types';
import { resetUserPreferences } from '@/shared/settings/userSettings';

/**
 * The send path's delivery reading, at the two levels the dock depends on.
 *
 * The pure machine is driven with injected timers so every boundary is exact;
 * the composer is driven through its real submit path so the wiring is covered
 * too — a closed socket fails the send at once (no local "processing" mark, the
 * draft untouched), an open socket that never answers fails at the deadline,
 * a server REFUSAL (`protocol_error`, e.g. RUN_IN_PROGRESS) is settled
 * `refused` — not the `failed` state the dock labels "server not responding" —
 * and an acknowledged send is the positive control that clears the draft: the
 * "failed sends keep the draft" claim is only meaningful if a delivered one
 * still clears it.
 */

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};

const SESSION: ProjectSession = { id: 'session-1' };

const baseProps = () => ({
  selectedProject: PROJECT,
  selectedSession: SESSION,
  currentSessionId: SESSION.id,
  provider: 'claude' as LLMProvider,
  permissionMode: 'default' as PermissionMode,
  cyclePermissionMode: () => undefined,
  resolvePermissionModeForProvider: () => 'default' as PermissionMode,
  currentProviderModel: 'test-model',
  currentProviderEffort: 'medium',
  isLoading: false,
  canAbortSession: false,
  tokenBudget: null,
  sendMessage: () => undefined,
  scrollToBottom: () => undefined,
  setIsUserScrolledUp: () => undefined,
  setPendingPermissionRequests: () => undefined,
});

const THE_DEADLINE_MS = 1_234;

const injectedDeps = (extra: { timeoutMs?: number; onSettle?: (phase: 'delivered' | 'refused' | 'failed') => void } = {}) => ({
  now: () => Date.now(),
  setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms),
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  ...extra,
});

beforeEach(() => {
  // The composer's slash-command hook fetches commands and skills on mount.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })),
  );
  resetUserPreferences();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetUserPreferences();
  localStorage.clear();
});

describe('the send-delivery machine', () => {
  test('stays sending one millisecond before the deadline and fails at it', () => {
    vi.useFakeTimers();
    const delivery = createSendDelivery(injectedDeps({ timeoutMs: THE_DEADLINE_MS }));

    delivery.begin();
    assert.equal(delivery.getPhase(), 'sending', 'a begun send is sending');

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS - 1);
    });
    assert.equal(
      delivery.getPhase(),
      'sending',
      'one millisecond before the deadline nothing has failed yet',
    );

    act(() => {
      vi.advanceTimersByTime(1);
    });
    assert.equal(delivery.getPhase(), 'failed', 'the deadline itself fails the send');
  });

  test('an acknowledgement settles delivered and disarms the deadline', () => {
    vi.useFakeTimers();
    const settled: string[] = [];
    const delivery = createSendDelivery(injectedDeps({
      timeoutMs: THE_DEADLINE_MS,
      onSettle: (phase) => settled.push(phase),
    }));

    delivery.begin();
    delivery.ack();
    assert.equal(delivery.getPhase(), 'delivered');

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS * 3);
    });
    assert.equal(delivery.getPhase(), 'delivered', 'a delivered send is never re-failed by its deadline');
    assert.deepEqual(settled, ['delivered'], 'the machine settles exactly once');
  });

  test('a server refusal settles refused, not failed, and disarms the deadline', () => {
    vi.useFakeTimers();
    const settled: Array<'delivered' | 'refused' | 'failed'> = [];
    const delivery = createSendDelivery(injectedDeps({
      timeoutMs: THE_DEADLINE_MS,
      onSettle: (phase) => settled.push(phase),
    }));

    delivery.begin();
    delivery.refuse();
    assert.equal(delivery.getPhase(), 'refused', 'a refusal is the server answering, not a dead server');

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS * 3);
    });
    assert.equal(delivery.getPhase(), 'refused', 'a refused send is never re-failed by its deadline');
    assert.deepEqual(settled, ['refused'], 'the machine settles exactly once');
  });

  test('the shipped deadline is the default when nothing overrides it', () => {
    vi.useFakeTimers();
    const deadline = readSendDeliveryTimeoutMs();
    assert.ok(deadline > 0, 'the shipped deadline must be a positive duration');

    const delivery = createSendDelivery(injectedDeps());
    delivery.begin();
    act(() => {
      vi.advanceTimersByTime(deadline - 1);
    });
    assert.equal(delivery.getPhase(), 'sending', 'the default deadline is not shortened by anything in this run');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    assert.equal(delivery.getPhase(), 'failed');
  });
});

describe('the composer send path', () => {
  test('a closed socket fails at once, makes no processing mark, and leaves the draft', async () => {
    const onSessionProcessing = vi.fn();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: false,
      onSessionProcessing,
      sendMessage,
      addMessage: () => 'local_1',
    }));

    act(() => {
      view.result.current.setInput('the draft that must survive');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    assert.equal(view.result.current.sendFailed, true, 'a closed socket means the send failed');
    assert.equal(onSessionProcessing.mock.calls.length, 0, 'no local turn is claimed for a send that cannot leave');
    assert.equal(sendMessage.mock.calls.length, 0, 'nothing is handed to a socket that is not open');
    assert.equal(
      view.result.current.input,
      'the draft that must survive',
      'the draft is exactly what the user typed, not cleared and not rewritten',
    );
  });

  test('a closed socket on the first message of a new conversation allocates no session and opens nothing', async () => {
    const onSessionProcessing = vi.fn();
    const onSessionEstablished = vi.fn();
    const addMessage = vi.fn(() => 'local_1');
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      // A brand-new conversation: no row exists yet, so the first send is the
      // one that would allocate it through POST /api/providers/sessions.
      selectedSession: null,
      currentSessionId: null,
      isConnected: false,
      onSessionProcessing,
      onSessionEstablished,
      sendMessage,
      addMessage,
    }));

    act(() => {
      view.result.current.setInput('a draft that cannot leave this browser');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    const sessionWrites = vi.mocked(fetch).mock.calls.filter(([input]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new URL(url, 'http://localhost').pathname === '/api/providers/sessions';
    });
    assert.deepEqual(
      sessionWrites,
      [],
      'a send that cannot leave the browser must not allocate a conversation row on the server',
    );
    assert.equal(
      onSessionEstablished.mock.calls.length,
      0,
      'no session id may be established, so the client never navigates to a conversation it did not start',
    );
    assert.equal(addMessage.mock.calls.length, 0, 'no optimistic row is added to a transcript that does not exist');
    assert.equal(onSessionProcessing.mock.calls.length, 0, 'no local turn is claimed for a send that cannot leave');
    assert.equal(sendMessage.mock.calls.length, 0, 'nothing is handed to a socket that is not open');
    assert.equal(view.result.current.sendFailed, true, 'a closed socket means the send failed');
    assert.equal(
      view.result.current.input,
      'a draft that cannot leave this browser',
      'the draft is exactly what the user typed, not cleared and not rewritten',
    );
  });

  test('an open socket that never answers fails at the deadline and keeps the draft', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_SEND_DELIVERY_TIMEOUT_MS', String(THE_DEADLINE_MS));
    const markUserTurnUndelivered = vi.fn();
    const onSessionIdle = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: () => () => undefined,
      onSessionIdle,
      markUserTurnUndelivered,
      addMessage: () => 'local_1',
    }));

    act(() => {
      view.result.current.setInput('still here after the deadline');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    assert.equal(view.result.current.sendFailed, false, 'the send is still open before its deadline');
    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS - 1);
    });
    assert.equal(view.result.current.sendFailed, false, 'one millisecond before the deadline, still sending');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    assert.equal(view.result.current.sendFailed, true, 'the deadline with no answer fails the send');
    assert.equal(
      view.result.current.input,
      'still here after the deadline',
      'a failed send leaves the draft in the box',
    );
    assert.equal(onSessionIdle.mock.calls.length, 1, 'the local turn mark is taken back');
    assert.deepEqual(
      markUserTurnUndelivered.mock.calls.map((call) => call[0]),
      ['local_1'],
      'the optimistic row the failed send added is withdrawn',
    );
  });

  test('a server refusal keeps the draft and never claims an unreachable server', async () => {
    const listeners = new Set<(event: ServerEvent) => void>();
    const subscribe = (listener: (event: ServerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const markUserTurnUndelivered = vi.fn();
    const onSessionIdle = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe,
      onSessionIdle,
      markUserTurnUndelivered,
      addMessage: () => 'local_1',
    }));

    act(() => {
      view.result.current.setInput('refused because a turn is already running');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    assert.ok(listeners.size > 0, 'the send path must be listening for the answer it awaits');

    act(() => {
      for (const listener of [...listeners]) {
        listener({
          kind: 'protocol_error',
          code: 'RUN_IN_PROGRESS',
          error: 'Session "session-1" already has a run in progress.',
          sessionId: SESSION.id,
          timestamp: new Date().toISOString(),
        });
      }
    });

    assert.equal(
      view.result.current.sendFailed,
      false,
      'a refusal is the server ANSWERING; the dock must not say "server not responding"',
    );
    assert.equal(
      view.result.current.input,
      'refused because a turn is already running',
      'a refused send keeps the draft in the box',
    );
    assert.equal(onSessionIdle.mock.calls.length, 1, 'the local turn mark is taken back');
    assert.deepEqual(
      markUserTurnUndelivered.mock.calls.map((call) => call[0]),
      ['local_1'],
      'the optimistic row the refused send added is withdrawn so a retry re-shows it',
    );
  });

  test('an acknowledged send clears the draft (positive control)', async () => {
    const listeners = new Set<(event: ServerEvent) => void>();
    const subscribe = (listener: (event: ServerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const markUserTurnUndelivered = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered,
      addMessage: () => 'local_1',
    }));

    act(() => {
      view.result.current.setInput('acknowledged by the server');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    assert.equal(
      view.result.current.input,
      'acknowledged by the server',
      'the draft waits until the server has taken the message',
    );
    assert.ok(listeners.size > 0, 'the send path must be listening for the answer it awaits');

    act(() => {
      for (const listener of [...listeners]) {
        listener({ kind: 'status', sessionId: SESSION.id, text: 'working', timestamp: new Date().toISOString() });
      }
    });

    assert.equal(
      view.result.current.input,
      '',
      'a delivered send clears the draft — the control that keeps "failed sends keep it" from being "nothing clears it"',
    );
    assert.equal(view.result.current.sendFailed, false, 'a delivered send is not a failed one');
    assert.equal(markUserTurnUndelivered.mock.calls.length, 0, 'a delivered send never withdraws its row');
  });
});

/**
 * The correlated acknowledgement contract.
 *
 * A server that advertises `sendAck: 'chat.send.accepted'` answers an accepted
 * send with exactly one frame carrying the client's own `deliveryId`; a refusal
 * carries the same id. Every other frame the session emits is liveness or
 * subscription traffic, and settling on one of those is the false-delivery bug
 * this contract exists to remove. The fallback arm keeps a client facing an
 * older server (no capability bit) working.
 *
 * Each arm here is also the falsifier for "any frame is an ack": restoring that
 * heuristic makes the heartbeat/upsert arms deliver a send they should have
 * failed, and the deadline assertion reds.
 */
describe('the correlated send acknowledgement', () => {
  const CAPABLE_HELLO: ServerEvent = {
    kind: 'chat_subscribed',
    sessionId: SESSION.id,
    isProcessing: false,
    sendAck: 'chat.send.accepted',
    timestamp: new Date().toISOString(),
  };

  const createListenerSet = () => {
    const listeners = new Set<(event: ServerEvent) => void>();
    const subscribe = (listener: (event: ServerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    return {
      subscribe,
      emit(event: ServerEvent) {
        act(() => {
          for (const listener of [...listeners]) {
            listener(event);
          }
        });
      },
    };
  };

  /** The delivery id the composer minted for the submit it just made. */
  const sentDeliveryId = (sendMessage: ReturnType<typeof vi.fn>): string => {
    const frame = sendMessage.mock.calls.at(-1)?.[0] as { deliveryId?: unknown } | undefined;
    assert.ok(frame, 'the send must be handed to the socket');
    assert.equal(typeof frame.deliveryId, 'string', 'chat.send must carry a client deliveryId');
    return frame.deliveryId as string;
  };

  test('a heartbeat, a subscribe ack and an upsert never settle a delivery', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_SEND_DELIVERY_TIMEOUT_MS', String(THE_DEADLINE_MS));
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered: vi.fn(),
      addMessage: () => 'local_1',
    }));

    events.emit(CAPABLE_HELLO);
    act(() => {
      view.result.current.setInput('only the real acceptance may clear me');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    const deliveryId = sentDeliveryId(sendMessage);
    events.emit({ kind: 'activity.heartbeat', sessionId: SESSION.id, timestamp: new Date().toISOString() });
    events.emit({ kind: 'chat_subscribed', sessionId: SESSION.id, sendAck: 'chat.send.accepted' });
    events.emit({ kind: 'session_upserted', sessionId: SESSION.id, timestamp: new Date().toISOString() });

    assert.equal(
      view.result.current.input,
      'only the real acceptance may clear me',
      'liveness and subscription frames prove nothing about this send',
    );

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS);
    });
    assert.equal(
      view.result.current.input,
      'only the real acceptance may clear me',
      'with no correlated acceptance the deadline fails the send and the draft stays',
    );
    assert.equal(view.result.current.sendFailed, true);

    events.emit({
      kind: 'chat.send.accepted',
      sessionId: SESSION.id,
      runId: 'run-after-settle',
      deliveryId,
    });
    assert.equal(
      view.result.current.input,
      'only the real acceptance may clear me',
      'a late acceptance cannot resurrect a send the deadline already failed',
    );
  });

  test('the matching accepted frame settles delivered and clears the draft', async () => {
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered: vi.fn(),
      addMessage: () => 'local_1',
    }));

    events.emit(CAPABLE_HELLO);
    act(() => {
      view.result.current.setInput('accepted with the matching id');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    const deliveryId = sentDeliveryId(sendMessage);
    events.emit({
      kind: 'chat.send.accepted',
      sessionId: SESSION.id,
      runId: 'run-1',
      deliveryId,
      timestamp: new Date().toISOString(),
    });

    assert.equal(view.result.current.input, '', 'the matching acceptance clears the draft');
    assert.equal(view.result.current.sendFailed, false);
  });

  test('an accepted frame for another delivery or another session does not settle this send', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_SEND_DELIVERY_TIMEOUT_MS', String(THE_DEADLINE_MS));
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered: vi.fn(),
      addMessage: () => 'local_1',
    }));

    events.emit(CAPABLE_HELLO);
    act(() => {
      view.result.current.setInput('only MY acceptance counts');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    events.emit({
      kind: 'chat.send.accepted',
      sessionId: SESSION.id,
      runId: 'run-other',
      deliveryId: 'some-other-send',
    });
    events.emit({
      kind: 'chat.send.accepted',
      sessionId: 'another-session',
      runId: 'run-other',
      deliveryId: 'some-other-send',
    });

    assert.equal(
      view.result.current.input,
      'only MY acceptance counts',
      'an acceptance addressed to another send or session is not this send’s answer',
    );

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS);
    });
    assert.equal(view.result.current.sendFailed, true, 'no correlated acceptance means the deadline fails it');
  });

  test('a refusal carrying the same deliveryId settles refused, keeps the draft, and never claims an unreachable server', async () => {
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const markUserTurnUndelivered = vi.fn();
    const onSessionIdle = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle,
      markUserTurnUndelivered,
      addMessage: () => 'local_1',
    }));

    events.emit(CAPABLE_HELLO);
    act(() => {
      view.result.current.setInput('refused while a run is in progress');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    const deliveryId = sentDeliveryId(sendMessage);
    events.emit({
      kind: 'protocol_error',
      code: 'RUN_IN_PROGRESS',
      error: 'Session "session-1" already has a run in progress.',
      sessionId: SESSION.id,
      deliveryId,
      timestamp: new Date().toISOString(),
    });

    assert.equal(
      view.result.current.sendFailed,
      false,
      'a refusal is the server answering; the dock must not say "server not responding"',
    );
    assert.equal(view.result.current.input, 'refused while a run is in progress', 'a refused send keeps the draft');
    assert.equal(onSessionIdle.mock.calls.length, 1, 'the local turn mark is taken back');
    assert.deepEqual(
      markUserTurnUndelivered.mock.calls.map((call) => call[0]),
      ['local_1'],
      'the optimistic row is withdrawn so a retry re-shows it',
    );
  });

  test('a protocol error without this send’s deliveryId does not refuse it', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_SEND_DELIVERY_TIMEOUT_MS', String(THE_DEADLINE_MS));
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered: vi.fn(),
      addMessage: () => 'local_1',
    }));

    events.emit(CAPABLE_HELLO);
    act(() => {
      view.result.current.setInput('not refused by an unrelated error');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    events.emit({
      kind: 'protocol_error',
      code: 'SESSION_ID_REQUIRED',
      error: 'another request was malformed',
      sessionId: SESSION.id,
      deliveryId: 'some-other-request',
    });

    assert.equal(view.result.current.input, 'not refused by an unrelated error');

    act(() => {
      vi.advanceTimersByTime(THE_DEADLINE_MS);
    });
    assert.equal(
      view.result.current.sendFailed,
      true,
      'the send is still unanswered, so it fails at its own deadline',
    );
  });

  test('a hello without the capability falls back to the old heuristic', async () => {
    const events = createListenerSet();
    const sendMessage = vi.fn();
    const view = renderHook(() => useChatComposerState({
      ...baseProps(),
      isConnected: true,
      subscribe: events.subscribe,
      sendMessage,
      onSessionIdle: vi.fn(),
      markUserTurnUndelivered: vi.fn(),
      addMessage: () => 'local_1',
    }));

    // An older server: its hello carries no `sendAck`.
    events.emit({
      kind: 'chat_subscribed',
      sessionId: SESSION.id,
      isProcessing: false,
      timestamp: new Date().toISOString(),
    });
    act(() => {
      view.result.current.setInput('old server still answers somehow');
    });
    await act(async () => {
      await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
    });

    events.emit({
      kind: 'status',
      sessionId: SESSION.id,
      text: 'working',
      timestamp: new Date().toISOString(),
    });

    assert.equal(
      view.result.current.input,
      '',
      'without the capability the generic frame keeps its old meaning',
    );
  });
});
