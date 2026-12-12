/**
 * SenseVoice-Small core adapter for ClaudeCodeUI (GOAL-065 P5 / AC-520).
 *
 * This file is the ClaudeCodeUI side of the cross-project package: it imports
 * ONLY the Apache-2.0 `@falcon/sensevoice` public entrypoints plus this
 * repository's own ASR contract types. It does not import anything from the
 * Falcon repository, and it is not a copy of the existing
 * `sensevoice-local` (patched sherpa / Python) or `sensevoice-wasm`
 * (onnxruntime-web) adapters — those stay their own AGPL modules.
 *
 * The engine is injected by the host the same way `sensevoice-local` injects
 * its installable port: `installSenseVoiceCore` pays the model-load cost, and
 * `createSenseVoiceCoreAdapter` wraps an already-loaded engine for tests.
 */
import type {
  AsrAdapter,
  AsrCapabilities,
  AsrInvocation,
  AsrRequest,
  AsrResult,
  AsrSuccess,
  AsrToken,
} from '../../contract/asrContract.js';
import type {
  ProductionEngine,
  ProductionEngineOptions,
} from '@falcon/sensevoice/node-production';

/**
 * The optional engine package's entrypoint, named once. It is NOT imported
 * statically: the package is unpublished and not installed in every
 * deployment, and this module is compiled by both `tsconfig.json` and
 * `server/tsconfig.json` whether or not the engine is present. The import is
 * paid at call time in `installSenseVoiceCore` so that importing this module
 * (and the adapter contract it declares) does not require the engine.
 */
const FALCON_SENSEVOICE_NODE_PRODUCTION = '@falcon/sensevoice/node-production';

interface FalconSenseVoiceNodeProduction {
  loadProductionEngine(options: ProductionEngineOptions): Promise<ProductionEngine>;
}

/**
 * Resolve the optional engine package at call time. The specifier is held in a
 * variable and marked `@vite-ignore` on purpose: the package is absent from
 * this deployment, so a statically analysable specifier would turn the unit
 * suite's transform into "Failed to resolve import" instead of the readable
 * runtime rejection below.
 */
async function importProductionEngine(): Promise<FalconSenseVoiceNodeProduction> {
  try {
    return (await import(/* @vite-ignore */ FALCON_SENSEVOICE_NODE_PRODUCTION)) as FalconSenseVoiceNodeProduction;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `sensevoice-core requires the optional '@falcon/sensevoice/node-production' engine package, ` +
        `which is not installed in this deployment (${reason}). ` +
        'Install it or wrap an already-loaded engine with createSenseVoiceCoreAdapter().',
    );
  }
}

export const SENSEVOICE_CORE_PROVIDER_ID = 'sensevoice-core';

export const SENSEVOICE_CORE_CAPABILITIES: AsrCapabilities = {
  acceptsMime: ['audio/wav', 'audio/x-wav', 'audio/pcm'],
  maxInlineRequestBytes: 25 * 1024 * 1024,
  oversize: 'reject',
  // The package pins language=0 (auto) and text_norm=14; it acknowledges no
  // caller hints, so the adapter must leave them off the "wire" entirely.
  honors: { prompt: false, language: false, context: false },
  billing: 'request',
  pauseCues: 'neutral',
  style: 'verbatim',
  oneShot: true,
  // The engine runs in this server process; a browser cannot address it.
  transport: 'proxy-only',
  tokens: { confidence: true, timestamps: true },
  locality: 'local-server',
};

interface WavPcm {
  pcm: Uint8Array;
  sampleRate: number;
  channels: number;
  bits: number;
}

function parseWav16(buf: Uint8Array): WavPcm {
  if (buf.byteLength < 44 || String.fromCharCode(buf[0]!, buf[1]!, buf[2]!, buf[3]!) !== 'RIFF') {
    throw new Error('not a RIFF/WAVE file');
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  let dataOff = -1;
  let dataLen = 0;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  while (off + 8 <= buf.length) {
    const id = String.fromCharCode(buf[off]!, buf[off + 1]!, buf[off + 2]!, buf[off + 3]!);
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') {
      channels = dv.getUint16(off + 10, true);
      sampleRate = dv.getUint32(off + 12, true);
      bits = dv.getUint16(off + 22, true);
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = size;
      break;
    }
    off += 8 + size + (size & 1);
  }
  if (dataOff < 0) throw new Error('wav: no data chunk');
  return { pcm: buf.subarray(dataOff, dataOff + dataLen), sampleRate, channels, bits };
}

function toAsrTokens(tokens: ReadonlyArray<{ text: string; confidence: number; startMs: number }>): AsrToken[] {
  return tokens.map((token) => ({ text: token.text, confidence: token.confidence, startMs: token.startMs }));
}

/** Wrap an already-loaded int8 production engine as a ClaudeCodeUI adapter. */
export function createSenseVoiceCoreAdapter(engine: ProductionEngine): AsrAdapter {
  if (engine.status.precision !== 'int8') {
    throw new Error(`sensevoice-core adapter requires the int8 engine (got ${engine.status.precision})`);
  }
  const buildId = `sensevoice-node-ort-int8-${engine.modelSha256.slice(0, 12)}`;
  return {
    id: SENSEVOICE_CORE_PROVIDER_ID,
    capabilities: SENSEVOICE_CORE_CAPABILITIES,
    async transcribe(request: AsrRequest, _invocation: AsrInvocation): Promise<AsrResult> {
      let parsed: WavPcm;
      try {
        parsed = parseWav16(request.audio.bytes);
      } catch (error) {
        return {
          ok: false,
          code: 'AUDIO_REJECTED',
          message: `sensevoice-core only accepts 16 kHz mono 16-bit WAV (${String((error as Error).message)})`,
        };
      }
      if (parsed.sampleRate !== 16000 || parsed.channels !== 1 || parsed.bits !== 16) {
        return {
          ok: false,
          code: 'AUDIO_REJECTED',
          message: `sensevoice-core requires 16 kHz mono 16-bit PCM (got ${parsed.sampleRate} Hz, ${parsed.channels} ch, ${parsed.bits}-bit)`,
        };
      }
      const outcome = await engine.infer(parsed.pcm);
      const success: AsrSuccess = {
        ok: true,
        text: outcome.result.text,
        style: 'verbatim',
        transformations: [],
        providerId: SENSEVOICE_CORE_PROVIDER_ID,
        tokens: toAsrTokens(outcome.result.tokens),
        meta: {
          model: `sensevoice-small-int8@${engine.modelSha256.slice(0, 12)}`,
          latencyMs: Math.round(outcome.meta.latency_ms),
          buildId,
        },
      };
      return success;
    },
  };
}

/**
 * Load the package's production engine and return the adapter.  This is the
 * call that pays the quarter-gigabyte model load; the health path must use a
 * cached adapter rather than calling it per request.
 */
export async function installSenseVoiceCore(options: ProductionEngineOptions): Promise<AsrAdapter> {
  const { loadProductionEngine } = await importProductionEngine();
  const engine = await loadProductionEngine(options);
  return createSenseVoiceCoreAdapter(engine);
}
