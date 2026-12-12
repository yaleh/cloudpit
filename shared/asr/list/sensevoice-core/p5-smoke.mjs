// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * P5 ClaudeCodeUI consumer smoke (GOAL-065 AC-520).
 *
 * Runs ONE real int8 forward through `./index.ts` (which imports only the
 * Apache-2.0 `@falcon/sensevoice` public entrypoints) and prints a JSON
 * reading on stdout.  ClaudeCodeUI is AGPL-3.0-or-later; this file is a
 * consumer-side harness, not part of the Apache-2.0 artifact.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { installSenseVoiceCore, SENSEVOICE_CORE_PROVIDER_ID } from './index.ts';

const MANIFEST = process.env['SENSEVOICE_MANIFEST'] ?? 'MODEL_MANIFEST.json';
const WAV = process.env['SENSEVOICE_WAV'] ??
  '/data/home/yale/work/falcon/experiments_weak_voice/flowavse/visual_ablation/outputs/wav/correct_sync_official_16k.wav';
const THREADS = Number(process.env['SENSEVOICE_THREADS'] ?? '8');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const wavBytes = new Uint8Array(readFileSync(WAV));
const started = performance.now();
const adapter = await installSenseVoiceCore({
  manifestPath: MANIFEST,
  providers: ['cpu'],
  precision: 'int8',
  intraOpNumThreads: THREADS,
  interOpNumThreads: 1,
});
const result = await adapter.transcribe({
  audio: {
    bytes: wavBytes,
    mimeType: 'audio/wav',
    fileName: WAV.split('/').pop() ?? 'audio.wav',
  },
}, { baseUrl: '', apiKey: '', model: '' });
const wallMs = performance.now() - started;

if (!result.ok) {
  process.stdout.write(`${JSON.stringify({ ok: false, code: result.code, message: result.message })}\n`);
  process.exit(1);
}

process.stdout.write(`${JSON.stringify({
  schema: 'falcon-sensevoice-p5-consumer/v1',
  project: 'claudecodeui',
  adapter: 'shared/asr/list/sensevoice-core/index.ts',
  entrypoints: ['@falcon/sensevoice/node-production'],
  providerId: result.providerId,
  provider: SENSEVOICE_CORE_PROVIDER_ID,
  modelPrecision: 'int8',
  manifest: MANIFEST,
  audio: { path: WAV, bytes: wavBytes.byteLength, sha256: sha256(wavBytes) },
  result: {
    text: result.text,
    style: result.style,
    transformations: result.transformations,
    tokens: result.tokens,
    meta: result.meta,
  },
  resultSha256: sha256(new TextEncoder().encode(JSON.stringify({ text: result.text, tokens: result.tokens }))),
  wall_ms: Number(wallMs.toFixed(3)),
  node_version: process.version,
  exit_code: 0,
}, null, 2)}\n`);
