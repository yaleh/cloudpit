/**
 * The sensevoice-core adapter, driven with an INJECTED engine (GOAL-065 P5 /
 * AC-520). This test is the adapter's always-on half beside the P5 smoke.
 *
 * WHY IT IMPORTS THE SHIPPING MODULE BY ITS `@shared` SPECIFIER. The engine
 * package (`@falcon/sensevoice/node-production`) is unpublished and NOT
 * installed in this repository, so the module under test must load with that
 * package absent. Importing `@shared/asr/list/sensevoice-core/index` here
 * proves the module's evaluation does not require it: the package is resolved
 * only inside `installSenseVoiceCore`, at call time, and its absence is a
 * readable rejection rather than an import failure.
 *
 * The engine itself is a structural stand-in — the contract `index.ts` declares
 * (`status.precision`, `modelSha256`, `infer`) is what the adapter wraps, and a
 * real model would make this test pay the quarter-gigabyte load cost to assert
 * three fields. The failure path at the bottom does exercise the real package
 * resolution, because that is the one behaviour a fake cannot show.
 */
import { describe, expect, it } from 'vitest';

import {
  SENSEVOICE_CORE_CAPABILITIES,
  SENSEVOICE_CORE_PROVIDER_ID,
  createSenseVoiceCoreAdapter,
  installSenseVoiceCore,
} from '@shared/asr/list/sensevoice-core/index';
import type { AsrInvocation, AsrRequest } from '@shared/asr/contract/asrContract';

const INVOCATION: AsrInvocation = {
  baseUrl: '',
  apiKey: '',
  model: '',
  timeoutMs: 5_000,
  fetchImpl: fetch,
};

/** Build a RIFF/WAVE file. Defaults are the one shape the adapter accepts. */
function wavFile(options: {
  sampleRate?: number;
  channels?: number;
  bits?: number;
  samples?: number;
} = {}): Uint8Array {
  const { sampleRate = 16_000, channels = 1, bits = 16, samples = 32 } = options;
  const bytesPerSample = bits / 8;
  const dataLength = samples * channels * bytesPerSample;
  const buffer = new Uint8Array(44 + dataLength);
  const view = new DataView(buffer.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) buffer[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true); // byte rate
  view.setUint16(32, channels * bytesPerSample, true); // block align
  view.setUint16(34, bits, true);
  ascii(36, 'data');
  view.setUint32(40, dataLength, true);
  return buffer;
}

function requestFor(bytes: Uint8Array): AsrRequest {
  return { audio: { bytes, mimeType: 'audio/wav', fileName: 'clip.wav' } };
}

type FakeEngine = Parameters<typeof createSenseVoiceCoreAdapter>[0];

/** A structural stand-in for a loaded int8 engine. */
function fakeEngine(overrides: { precision?: 'int8' | 'fp32' } = {}): FakeEngine {
  const { precision = 'int8' } = overrides;
  return {
    status: {
      engine_kind: 'node-ort',
      ready: true,
      precision,
      model_sha256: 'a'.repeat(64),
      tokens_sha256: 'b'.repeat(64),
    },
    modelSha256: 'c'.repeat(64),
    tokensSha256: 'd'.repeat(64),
    async infer() {
      return {
        result: {
          text: 'hello world',
          tokens: [
            { text: 'hello', confidence: 0.91, startMs: 0 },
            { text: 'world', confidence: 0.88, startMs: 120 },
          ],
        },
        meta: { provider: 'cpu', latency_ms: 12.6 },
      };
    },
    async close() {
      /* no resources in the stand-in */
    },
  };
}

describe('sensevoice-core adapter', () => {
  it('declares the proxy-only, hint-free capabilities it accepts', () => {
    expect(SENSEVOICE_CORE_CAPABILITIES.transport).toBe('proxy-only');
    expect(SENSEVOICE_CORE_CAPABILITIES.honors).toEqual({
      prompt: false,
      language: false,
      context: false,
    });
  });

  it('rejects audio that is not 16 kHz mono 16-bit PCM', async () => {
    const adapter = createSenseVoiceCoreAdapter(fakeEngine());
    const wrongRate = await adapter.transcribe(requestFor(wavFile({ sampleRate: 8_000 })), INVOCATION);
    const stereo = await adapter.transcribe(requestFor(wavFile({ channels: 2 })), INVOCATION);
    const eightBit = await adapter.transcribe(requestFor(wavFile({ bits: 8 })), INVOCATION);
    for (const result of [wrongRate, stereo, eightBit]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('AUDIO_REJECTED');
    }
  });

  it('transcribes through an injected int8 engine and reports its build', async () => {
    const adapter = createSenseVoiceCoreAdapter(fakeEngine());
    const result = await adapter.transcribe(requestFor(wavFile()), INVOCATION);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.providerId).toBe(SENSEVOICE_CORE_PROVIDER_ID);
    expect(result.text).toBe('hello world');
    expect(result.tokens).toEqual([
      { text: 'hello', confidence: 0.91, startMs: 0 },
      { text: 'world', confidence: 0.88, startMs: 120 },
    ]);
    expect(result.meta?.buildId).toBe(`sensevoice-node-ort-int8-${'c'.repeat(12)}`);
  });

  it('refuses an engine that is not int8', () => {
    expect(() => createSenseVoiceCoreAdapter(fakeEngine({ precision: 'fp32' }))).toThrow(/int8/);
  });

  it('rejects with a readable error when the optional engine package is absent', async () => {
    // `@falcon/sensevoice` is unpublished and not installed here, so this is the
    // real resolution path — not a mock of installSenseVoiceCore.
    await expect(
      installSenseVoiceCore({ manifestPath: '/nonexistent/MODEL_MANIFEST.json' }),
    ).rejects.toThrow(/@falcon\/sensevoice\/node-production.*not installed in this deployment/s);
  });
});
