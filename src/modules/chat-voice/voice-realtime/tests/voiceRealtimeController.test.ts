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

vi.mock('@/modules/chat-voice/voice-realtime/soundCue', () => ({
  playVoiceAttentionCue: () => undefined,
  playVoiceEnterCue: () => undefined,
  playVoiceExitCue: () => undefined,
}));

const audioSource = () => ({
  start: async () => undefined,
  stop: () => undefined,
});

vi.mock('@/modules/chat-voice/voice-realtime/audioSource', () => ({
  microphoneAudioSource: audioSource,
  fileAudioSource: audioSource,
  pacedFileAudioSource: audioSource,
  warmMicrophoneSource: () => undefined,
  releaseWarmMicrophoneSource: () => undefined,
}));

const { createVoiceRealtimeController } = await import(
  '@/modules/chat-voice/voice-realtime/voiceRealtimeController'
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
