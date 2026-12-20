/**
 * Criterion for the React-free Live Voice owner.
 *
 * No React import: the controller is created directly, with the microphone and
 * the wire faked. The arms pin the connection boundary the bar renders from —
 * `start` enters `connecting` and opens exactly one socket for the session,
 * `end` releases it back to `idle` — without mounting a component.
 *
 * Run: npx vitest run src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts
 */
import assert from 'node:assert/strict';

import { beforeEach, test, vi } from 'vitest';

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

vi.stubGlobal('WebSocket', FakeWebSocket);

vi.mock('@/shared/api', () => ({
  voiceRealtimeSocketUrl: (_token: string, sessionId: string) => `ws://voice.test/${sessionId}`,
}));

vi.mock('@/modules/chat-voice/voice-realtime/audio/soundCue', () => ({
  playVoiceAttentionCue: () => undefined,
  playVoiceEnterCue: () => undefined,
  playVoiceExitCue: () => undefined,
}));

const audioSource = () => ({
  start: async () => undefined,
  stop: () => undefined,
});

vi.mock('@/modules/chat-voice/voice-realtime/audio/audioSource', () => ({
  microphoneAudioSource: audioSource,
  fileAudioSource: audioSource,
  pacedFileAudioSource: audioSource,
  warmMicrophoneSource: () => undefined,
  releaseWarmMicrophoneSource: () => undefined,
}));

const { createVoiceRealtimeController } = await import(
  '@/modules/chat-voice/voice-realtime/controllers/voiceRealtimeController'
);

beforeEach(() => {
  FakeWebSocket.instances.length = 0;
});

test('start enters connecting on one session socket; end returns to idle', () => {
  const controller = createVoiceRealtimeController({ sessionId: 'session-1', token: 'jwt' });
  assert.equal(controller.getSnapshot().phase, 'idle');
  assert.deepEqual(controller.getSnapshot().captions, []);

  controller.mount();
  controller.getSnapshot().start();

  assert.equal(controller.getSnapshot().phase, 'connecting');
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(FakeWebSocket.instances[0]!.url, 'ws://voice.test/session-1');

  controller.getSnapshot().end();
  assert.equal(controller.getSnapshot().phase, 'idle');
  controller.dispose();
});

test('a start without a token fails the precondition instead of opening a socket', () => {
  const controller = createVoiceRealtimeController({ sessionId: 'session-1', token: null });
  controller.mount();
  controller.getSnapshot().start();

  assert.equal(FakeWebSocket.instances.length, 0);
  assert.equal(controller.getSnapshot().phase, 'failed');
  assert.ok(controller.getSnapshot().error);
  controller.dispose();
});

/**
 * The reconnect bookkeeping on a controlled clock: one timer per drop, none
 * after a deliberate end, and none after the owner is unmounted.
 */
function openedConnection(controller: ReturnType<typeof createVoiceRealtimeController>): FakeWebSocket {
  controller.mount();
  controller.getSnapshot().start();
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.onopen?.();
  socket.onmessage?.({ data: JSON.stringify({ type: 'state', state: 'open' }) });
  return socket;
}

function drop(socket: FakeWebSocket): void {
  socket.readyState = 3;
  socket.onclose?.();
}

test('repeated onclose for one dropped socket schedules exactly one reconnect', () => {
  vi.useFakeTimers();
  try {
    const controller = createVoiceRealtimeController({ sessionId: 'session-1', token: 'jwt' });
    const socket = openedConnection(controller);
    drop(socket);
    // The handler already cleared socketRef; a repeat close is not a second drop.
    socket.onclose?.();
    assert.deepEqual(controller.getSnapshot().reconnecting, { attempt: 1, of: 5 });

    vi.advanceTimersByTime(500);
    assert.equal(FakeWebSocket.instances.length, 2);
    controller.dispose();
  } finally {
    vi.useRealTimers();
  }
});

test('a deliberate end clears the pending reconnect and opens no new socket', () => {
  vi.useFakeTimers();
  try {
    const controller = createVoiceRealtimeController({ sessionId: 'session-1', token: 'jwt' });
    const socket = openedConnection(controller);
    drop(socket);
    assert.deepEqual(controller.getSnapshot().reconnecting, { attempt: 1, of: 5 });

    controller.getSnapshot().end();
    vi.advanceTimersByTime(60_000);
    assert.equal(FakeWebSocket.instances.length, 1);
    assert.equal(controller.getSnapshot().reconnecting, null);
    assert.equal(controller.getSnapshot().phase, 'idle');
    controller.dispose();
  } finally {
    vi.useRealTimers();
  }
});

test('a callback that lands after unmount writes no state and opens no socket', () => {
  vi.useFakeTimers();
  try {
    const controller = createVoiceRealtimeController({ sessionId: 'session-1', token: 'jwt' });
    const socket = openedConnection(controller);
    drop(socket);
    // The unmount cleanup ends the session, cancelling the armed reconnect.
    controller.unmount();
    const afterUnmount = controller.getSnapshot();

    vi.advanceTimersByTime(60_000);
    assert.equal(FakeWebSocket.instances.length, 1);
    assert.equal(controller.getSnapshot(), afterUnmount);
    controller.dispose();
  } finally {
    vi.useRealTimers();
  }
});
