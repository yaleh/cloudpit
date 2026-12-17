import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARM_DEFS, ASR_DIRECTIVE, CONTEXT_HEADER, PROMPT_VERSION, RELAY_SYSTEM, RELAY_TASK, buildChatBody,
  loadContextPack, systemPromptFor,
} from './prompt.mjs';
import { normalizeOutput } from './normalize.mjs';
import {
  AUDIO_UNSUPPORTED_REASON, HttpError, assertLocalUrl, audioUnsupported, buildRecord,
  parseArgs, quantOf, verifyAudioSample, verifyModelFiles,
} from './run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function modelFixture(dir) {
  const bytes = Buffer.from('synthetic-gguf-bytes');
  const digest = sha256(bytes);
  mkdirSync(join(dir, 'test-model'));
  writeFileSync(join(dir, 'test-model', 'model-Q4_K_M.gguf'), bytes);
  writeFileSync(join(dir, 'test-model', 'mmproj-model.gguf'), bytes);
  return {
    bytes,
    model: {
      id: 'test-model',
      family: 'test-family',
      revision: 'deadbeef',
      files: [
        { filename: 'model-Q4_K_M.gguf', sha256: digest, bytes: bytes.length },
        { filename: 'mmproj-model.gguf', sha256: digest, bytes: bytes.length },
      ],
    },
  };
}

test('the baseline prompt is the shipping relay prompt, verbatim', () => {
  const source = readFileSync(
    join(REPO_ROOT, 'shared', 'asr', 'list', 'dashscope-omni-relay', 'dashscope-omni-relay.asr-provider.ts'),
    'utf8',
  );
  for (const fragment of [
    'You are a voice relay for a chat composer',
    'EVERYTHING the user says',
    "Keep the user's own words",
    'THE AUDIO IS THE ONLY SOURCE OF CONTENT.',
    'If the audio contains no intelligible speech, return an empty string.',
    '把这段录音整理成要发出去的文字，只输出整理后的文字。',
    '以下是当前 Claude Code 会话的上下文',
    'relay-2026-10-22',
  ]) {
    assert.ok(source.includes(fragment), `shipping relay prompt no longer contains: ${fragment}`);
  }
  assert.ok(RELAY_SYSTEM.includes('Return ONLY the tidied text.'));
  assert.equal(RELAY_TASK, '把这段录音整理成要发出去的文字，只输出整理后的文字。');
  assert.equal(PROMPT_VERSION.startsWith('relay-2026-10-22'), true);
});

test('hotwords go in the system turn; the user turn stays audio-only', () => {
  const noContext = systemPromptFor([]);
  assert.ok(noContext.includes(RELAY_SYSTEM));
  assert.ok(noContext.includes(ASR_DIRECTIVE), 'the ASR language directive must be in both arms');
  assert.ok(!noContext.includes('热词：'));

  const hotwords = ['quay', 'codex'];
  const armed = systemPromptFor(hotwords);
  assert.ok(armed.startsWith(noContext));
  assert.ok(armed.includes(CONTEXT_HEADER));
  assert.ok(armed.includes('热词：quay、codex'));

  const body = buildChatBody({ systemText: armed, audioBase64: 'QUJD', format: 'wav' });
  assert.equal(body.temperature, 0);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[0].content, armed);
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content.length, 1);
  assert.deepEqual(body.messages[1].content[0], {
    type: 'input_audio',
    input_audio: { data: 'QUJD', format: 'wav' },
  });
  assert.ok(!JSON.stringify(body.messages[1]).includes('quay'), 'hotwords must not appear beside the audio');
});

test('context packs are shape-checked and fail closed', (t) => {
  const dataRoot = tempDir(t, 'lfm3-context-');
  mkdirSync(join(dataRoot, 'contexts'));
  writeFileSync(join(dataRoot, 'contexts', 'oracle-hotwords.json'), JSON.stringify({ tier: 'oracle-hotwords', hotwords: ['quay'] }));
  const pack = loadContextPack(dataRoot, 'oracle-hotwords');
  assert.deepEqual(pack.hotwords, ['quay']);
  assert.equal(pack.path, join(dataRoot, 'contexts', 'oracle-hotwords.json'));

  writeFileSync(join(dataRoot, 'contexts', 'no-context.json'), JSON.stringify({ tier: 'oracle-hotwords', hotwords: [] }));
  assert.throws(() => loadContextPack(dataRoot, 'no-context'), /expected no-context/);
  assert.throws(() => loadContextPack(dataRoot, 'project-index-hotwords'), /unreadable/);
  assert.throws(() => loadContextPack(dataRoot, 'nope'), /unknown arm/);
});

test('normalization strips think/speech tokens, wrappers, and normalizes punctuation', () => {
  assert.deepEqual(
    normalizeOutput('<|speech_start|>  你好，世界。 <|speech_end|>'),
    { rawText: '你好，世界。', text: '你好,世界.', empty: false },
  );
  assert.equal(normalizeOutput('```\n你好\n```').text, '你好');
  assert.equal(normalizeOutput('“你好”').text, '你好');
  assert.equal(normalizeOutput('思考<think>hidden</think>答案').rawText, '思考答案');
  assert.equal(normalizeOutput('<|channel>thought\nhidden<channel|>答案').rawText, '答案');
  assert.equal(normalizeOutput('A  B\n C').text, 'A B C');
  assert.equal(normalizeOutput('你好 世界').text, '你好世界');
  assert.equal(normalizeOutput('hello, world!').text, 'hello, world!');
  assert.equal(normalizeOutput('Transcript: 你好').text, '你好');
  assert.equal(normalizeOutput('。！').empty, true);
  assert.equal(normalizeOutput('').empty, true);
  assert.equal(normalizeOutput('   ').empty, true);
});

test('model verification is fail-closed on missing files, bytes, and sha256', async (t) => {
  const modelsDir = tempDir(t, 'lfm3-models-');
  const { model, bytes } = modelFixture(modelsDir);
  const ok = await verifyModelFiles(model, modelsDir);
  assert.equal(ok.ok, true);
  assert.equal(ok.files.length, 2);
  assert.equal(quantOf(model), 'Q4_K_M');

  const missing = tempDir(t, 'lfm3-missing-');
  const absent = await verifyModelFiles(model, missing);
  assert.equal(absent.ok, false);
  assert.match(absent.errors.join('\n'), /missing/);

  writeFileSync(join(modelsDir, 'test-model', 'model-Q4_K_M.gguf'), Buffer.concat([bytes, Buffer.from('x')]));
  const tampered = await verifyModelFiles(model, modelsDir);
  assert.equal(tampered.ok, false);
  assert.match(tampered.errors.join('\n'), /bytes, expected|sha256/);

  const wrongHash = {
    ...model,
    files: model.files.map((file) => ({ ...file, sha256: 'f'.repeat(64), bytes: bytes.length })),
  };
  const hashMismatch = await verifyModelFiles(wrongHash, modelsDir);
  assert.equal(hashMismatch.ok, false);
  assert.match(hashMismatch.errors.join('\n'), /sha256/);
});

test('audio verification reports mismatches instead of trusting the manifest', async (t) => {
  const dataRoot = tempDir(t, 'lfm3-audio-');
  mkdirSync(join(dataRoot, 'audio'));
  const bytes = Buffer.from('synthetic-wav-bytes');
  writeFileSync(join(dataRoot, 'audio', 's1.wav'), bytes);
  const sample = { id: 's1', audio: 'audio/s1.wav', sha256: sha256(bytes), bytes: bytes.length, durationSec: 1 };
  assert.equal((await verifyAudioSample(sample, dataRoot)).ok, true);
  assert.equal((await verifyAudioSample({ ...sample, bytes: bytes.length + 1 }, dataRoot)).ok, false);
  assert.equal((await verifyAudioSample({ ...sample, sha256: '0'.repeat(64) }, dataRoot)).ok, false);
  assert.equal((await verifyAudioSample({ ...sample, audio: 'audio/nope.wav' }, dataRoot)).ok, false);
});

test('only localhost base URLs are accepted', () => {
  assert.equal(assertLocalUrl('http://127.0.0.1:8099').hostname, '127.0.0.1');
  assert.equal(assertLocalUrl('http://localhost:8099').hostname, 'localhost');
  assert.throws(() => assertLocalUrl('https://huggingface.co'), /non-http/);
  assert.throws(() => assertLocalUrl('http://10.0.0.5:8099'), /non-local/);
});

test('every record carries the AC3 fields, including not-evaluated rows', () => {
  const model = { id: 'lfm3-omni-2b-gguf', family: 'LFM3-Omni', revision: 'abc', files: [{ filename: 'LFM3-Omni-2B-Q4_K_M.gguf' }] };
  const record = buildRecord({ sample: { id: 's1', durationSec: 2.5 }, arm: 'no-context', model, status: 'not-evaluated', error: 'x' });
  for (const key of ['sampleId', 'arm', 'modelRevision', 'quant', 'promptVersion', 'latencyMs', 'peakRss', 'status', 'text', 'error']) {
    assert.ok(key in record, `missing ${key}`);
  }
  assert.equal(record.quant, 'Q4_K_M');
  assert.equal(record.latencyMs, null);
  assert.equal(record.peakRss, null);
});

test('an input_audio rejection is named exactly, and only for that rejection', () => {
  assert.equal(audioUnsupported(new HttpError(400, 'audio input is not supported - hint: mmproj')), true);
  assert.equal(audioUnsupported(new HttpError(500, 'audio input is not supported')), false);
  assert.equal(audioUnsupported(new Error('audio input is not supported')), false);
  assert.equal(AUDIO_UNSUPPORTED_REASON, 'not-evaluated: llama.cpp chat audio field unsupported');
});

test('argument parsing keeps the AC1 defaults and rejects unknown flags', () => {
  const defaults = parseArgs(['--manifest', 'm.json', '--out', 'o.jsonl']);
  assert.equal(defaults.models, '/data/home/yale/models/voice-validation');
  assert.deepEqual(defaults.arms, ['no-context', 'oracle-hotwords']);
  assert.equal(defaults.model, 'lfm3-omni-2b-gguf');
  assert.deepEqual(Object.keys(ARM_DEFS).sort(), ['no-context', 'oracle-hotwords', 'project-index-hotwords']);

  const override = parseArgs(['--manifest=m.json', '--out=o.jsonl', '--arms', 'no-context,project-index-hotwords', '--limit', '2']);
  assert.deepEqual(override.arms, ['no-context', 'project-index-hotwords']);
  assert.equal(override.limit, 2);
  assert.throws(() => parseArgs(['--manifest', 'm.json', '--out', 'o.jsonl', '--bogus', 'x']), /unknown flag/);
  assert.throws(() => parseArgs(['--out', 'o.jsonl']), /--manifest is required/);
  assert.throws(() => parseArgs(['--manifest', 'm.json', '--out', 'o.jsonl', '--arms', 'nope']), /unknown arm/);
});
