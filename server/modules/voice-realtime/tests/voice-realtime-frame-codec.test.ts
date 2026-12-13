/**
 * The PURE voice frame codec's contract — `gap-voice-realtime-frame-codec-seam`.
 *
 * This criterion drives the one module the connection cluster now emits and ingests through. It
 * needs no socket, no connection and no bridge: every case is a pure call over the wire unions.
 * The four required families are named on the tests below:
 *
 *   · round-trip      — encode/decode preserve the frame (both directions);
 *   · malformed       — a non-string, non-JSON or non-object payload is `null`, never a throw;
 *   · unknown event    — a well-formed object with an unknown `type` is `null`;
 *   · ordering        — a stream of frames decodes in the order it arrived.
 *
 * Plus the journal contract (`describe`) and the shipped port (`createVoiceRealtimeFrameCodec`),
 * because the connection's `send` now calls exactly those two functions.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createVoiceRealtimeFrameCodec,
  decodeVoiceRealtimeFrame,
  describeVoiceRealtimeFrame,
  encodeVoiceRealtimeFrame,
  type EncodedVoiceFrame,
} from '../connection/contracts/voice-realtime-frame-codec.js';
import { readVoiceRealtimeInboundFrame } from '../connection/trunk/voice-realtime-trunk-step-handlers.js';

//----------------- round-trip ------------

test('round-trip: every outbound frame is exactly what encode writes', () => {
  const outbound = [
    { type: 'state', state: 'open' },
    { type: 'caption', itemId: 'item-1', text: '你好', final: true, seq: 2 },
    { type: 'queued', depth: 2, bytes: 12 },
    { type: 'refused', reason: 'queue-full', depth: 3, bytes: 9 },
    { type: 'stopped', aborted: true, depth: 0, runId: 'run-1' },
    { type: 'narrator_speak', utteranceId: 'u-1', text: 'talking' },
    { type: 'error', code: 'TRANSPORT', message: 'lost', recoverable: true },
    { type: 'turn_unanswered', seconds: 8 },
    { type: 'heard_not_forwarded' },
  ] as const;

  for (const frame of outbound) {
    const encoded: EncodedVoiceFrame = encodeVoiceRealtimeFrame(frame);
    assert.equal(typeof encoded, 'string');
    assert.deepEqual(JSON.parse(encoded), frame, `encode must be a lossless JSON projection of ${frame.type}`);
  }
});

test('round-trip: every inbound wire frame decodes to itself', () => {
  const inbound = [
    { type: 'hello', protocol: 'segmented-v1' },
    { type: 'segment_start', seq: 0, startedAtMs: 1234 },
    { type: 'audio', audio: 'AAAA', seq: 0, sourceRate: 16000 },
    { type: 'audio', audio: 'BBBB' },
    { type: 'segment_end', seq: 0, durationMs: 4000, reason: 'gap' },
    { type: 'context', text: '用户：hi', chars: 6, rows: 1 },
    { type: 'narrator_done', utteranceId: 'u-1' },
    { type: 'run_output', requestId: 'r-1', text: 'done' },
    { type: 'close' },
  ] as const;

  for (const frame of inbound) {
    assert.deepEqual(decodeVoiceRealtimeFrame(JSON.stringify(frame)), frame, `decode must preserve ${frame.type}`);
  }
});

//----------------- malformed ------------

test('malformed: a non-string, non-JSON or non-object payload is null (never a throw)', () => {
  const malformed: unknown[] = [
    42,
    null,
    undefined,
    { type: 'close' }, // the reader takes the RAW socket payload, not an already-parsed object
    '',
    'not json at all',
    '{',
    'null',
    '"just a string"',
    '123',
    '[]',
    '{}',
    '{"no":"type"}',
  ];
  for (const raw of malformed) {
    assert.equal(decodeVoiceRealtimeFrame(raw), null, `must refuse ${JSON.stringify(raw)}`);
  }
});

test('malformed: a known type with a missing required field is null, not a coerced frame', () => {
  assert.equal(decodeVoiceRealtimeFrame('{"type":"hello"}'), null, 'hello needs a protocol string');
  assert.equal(decodeVoiceRealtimeFrame('{"type":"audio"}'), null, 'audio needs the audio string');
  assert.equal(decodeVoiceRealtimeFrame('{"type":"audio","audio":"AA","seq":1.5}'), null, 'a non-integer seq is refused');
  assert.equal(decodeVoiceRealtimeFrame('{"type":"segment_start"}'), null, 'segment_start needs an integer seq');
  assert.equal(decodeVoiceRealtimeFrame('{"type":"narrator_done"}'), null, 'narrator_done needs an utteranceId');
  assert.equal(decodeVoiceRealtimeFrame('{"type":"run_output","requestId":"r"}'), null, 'run_output needs text too');
});

test('malformed: an absent context accounting is defaulted from the text, exactly as before', () => {
  assert.deepEqual(decodeVoiceRealtimeFrame('{"type":"context","text":"abc"}'), {
    type: 'context',
    text: 'abc',
    chars: 3,
    rows: 0,
  });
});

//----------------- unknown event ------------

test('unknown event: a well-formed object whose type this server does not implement is null', () => {
  assert.equal(decodeVoiceRealtimeFrame(JSON.stringify({ type: 'response_created', id: 'x' })), null);
  assert.equal(decodeVoiceRealtimeFrame(JSON.stringify({ type: 'audio.delta', delta: 'AA' })), null);
  assert.equal(decodeVoiceRealtimeFrame(JSON.stringify({ type: 'CLOSE' })), null, 'the type is case-sensitive');
});

//----------------- ordering ------------

test('ordering: a stream decodes in arrival order, dropping only the unusable frames', () => {
  const wire = [
    { type: 'hello', protocol: 'segmented-v1' },
    'garbage',
    { type: 'segment_start', seq: 0 },
    { type: 'audio', audio: 'AA', seq: 0 },
    { type: 'audio', audio: 'BB', seq: 0 },
    { type: 'bogus' },
    { type: 'segment_end', seq: 0, reason: 'gap' },
  ];

  const decoded = wire
    .map((raw) => decodeVoiceRealtimeFrame(typeof raw === 'string' ? raw : JSON.stringify(raw)))
    .filter((frame): frame is NonNullable<ReturnType<typeof decodeVoiceRealtimeFrame>> => frame !== null);

  assert.deepEqual(
    decoded.map((frame) => frame.type),
    ['hello', 'segment_start', 'audio', 'audio', 'segment_end'],
    'the surviving frames keep the order they arrived in',
  );
  assert.deepEqual(
    decoded.flatMap((frame) => (frame.type === 'audio' ? [frame.audio] : [])),
    ['AA', 'BB'],
    'audio slices stay in order',
  );
});

//----------------- the journal line (`describe`) ------------

test('describe: the journal line is the same reading the inline `send` used to compose', () => {
  assert.equal(describeVoiceRealtimeFrame({ type: 'state', state: 'open' }), 'to-browser state open');
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'error', code: 'TRANSPORT', message: 'lost', recoverable: true }),
    'to-browser error TRANSPORT (recoverable): lost',
  );
  assert.equal(describeVoiceRealtimeFrame({ type: 'queued', depth: 2, bytes: 12 }), 'to-browser queued depth=2');
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'queue_reconcile', queuedMessageUuids: ['a', 'b'] }),
    'to-browser queue_reconcile held=2',
  );
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'narrator_speak', utteranceId: 'u-1', text: 'x' }),
    'to-browser narrator_speak utterance=u-1',
  );
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'caption', itemId: 'i', text: 'hi', final: true, seq: 0 }),
    'to-browser caption "hi"',
  );
});

test('describe: non-final captions and every tts_audio slice are deliberately unlogged', () => {
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'caption', itemId: 'i', text: 'interim', final: false, seq: 0 }),
    null,
    'interim captions would bury the utterance-level readings',
  );
  assert.equal(
    describeVoiceRealtimeFrame({ type: 'tts_audio', utteranceId: 'u', seq: 0, audio: 'AA', format: 'wav', sampleRate: 24000 }),
    null,
    'one journal line per audio slice is a stream, not a reading',
  );
});

//----------------- the shipped port ------------

test('the port exposes the same three pure functions the lifecycle calls', () => {
  const codec = createVoiceRealtimeFrameCodec();
  assert.equal(codec.encode, encodeVoiceRealtimeFrame);
  assert.equal(codec.describe, describeVoiceRealtimeFrame);
  assert.equal(codec.decode, decodeVoiceRealtimeFrame);
});

test('the trunk step delegates to the one reader — there is no second inbound parser', () => {
  assert.equal(readVoiceRealtimeInboundFrame, decodeVoiceRealtimeFrame, 'the historical name is an alias, not a copy');
});
