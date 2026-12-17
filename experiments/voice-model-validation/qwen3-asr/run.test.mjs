import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { classifyTranscript, detectContextEcho, isEmptyTranscript, NO_SPEECH, parseAsrOutput } from './parse.mjs';
import {
  BASE_INSTRUCTION,
  buildChatRequest,
  buildMessages,
  buildSystemText,
  messageTextParts,
} from './prompt.mjs';
import {
  aggregate,
  planJobs,
  runValidation,
  selectQwenModels,
  sha256File,
  verifyModelWeights,
} from './run.mjs';

const HOTWORDS = ['quay', 'fan-in', 'mcp', 'worktree'];

function makeWav(seconds = 0.05, rate = 16000) {
  const frames = Math.round(seconds * rate);
  const dataSize = frames * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i += 1) buf.writeInt16LE(Math.round(Math.sin(i / 8) * 3000), 44 + i * 2);
  return buf;
}

function makeFixture({ samples = 2, withWeights = true, corruptSha = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qwen3-asr-test-'));
  const dataRoot = join(root, 'data');
  const audioDir = join(dataRoot, 'audio');
  const contextsDir = join(dataRoot, 'contexts');
  mkdirSync(audioDir, { recursive: true });
  mkdirSync(contextsDir, { recursive: true });
  writeFileSync(join(contextsDir, 'no-context.json'), JSON.stringify({ tier: 'no-context', hotwords: [] }));
  writeFileSync(join(contextsDir, 'oracle-hotwords.json'), JSON.stringify({ tier: 'oracle-hotwords', hotwords: HOTWORDS }));

  const manifestSamples = [];
  for (let i = 0; i < samples; i += 1) {
    const id = `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
    const rel = `audio/${id}.wav`;
    const wav = makeWav();
    writeFileSync(join(dataRoot, rel), wav);
    manifestSamples.push({
      id, audio: rel, sha256: sha256File(join(dataRoot, rel)), bytes: wav.length,
      durationSec: 0.05, providerId: 'dashscope-omni-relay', stratum: 'short-instruction', tags: ['short-instruction'],
    });
  }

  const modelsDir = join(root, 'models');
  mkdirSync(modelsDir, { recursive: true });
  const models = [];
  for (const [id, params] of [['qwen3-asr-1.7b', '1.7B'], ['qwen3-asr-0.6b', '0.6B']]) {
    const dir = join(modelsDir, id);
    const filename = id.includes('1.7') ? 'model-00001-of-00002.safetensors' : 'model.safetensors';
    const filePath = join(dir, filename);
    let sha = '0'.repeat(64);
    if (withWeights) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(filePath, Buffer.from(`synthetic-weights-for-${id}`));
      sha = corruptSha ? 'f'.repeat(64) : sha256File(filePath);
    }
    models.push({
      id, family: 'Qwen3-ASR', parameters: params, hfRepo: `Qwen/${id}`, revision: 'ab'.repeat(20),
      runtime: 'transformers', files: [{ filename, sha256: sha, bytes: existsSync(filePath) ? statSync(filePath).size : 4096, externalPath: filePath }],
    });
  }

  const modelsManifestPath = join(root, 'models.json');
  writeFileSync(modelsManifestPath, JSON.stringify({ schemaVersion: 1, models }));
  const manifestPath = join(root, 'voice-corpus.json');
  writeFileSync(manifestPath, JSON.stringify({ schemaVersion: 1, corpusId: 'voice-corpus-0000000000000000', samples: manifestSamples }));

  const opts = {
    manifestPath, modelsManifestPath, modelsDir, dataRoot, contextsDir,
    outPath: join(root, 'out', 'qwen3-asr.jsonl'), hotwordsTier: 'oracle-hotwords',
    python: 'python3', maxNewTokens: 16, limit: 0, hashWeights: true, runtime: 'transformers',
  };
  return { root, opts, models, samples: manifestSamples, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const fakeHost = () => ({ platform: 'test', arch: 'test', cpuModel: 'fixture', cpuCount: 1, totalMemBytes: 1, node: process.version, gpu: false });

function okTransport(calls) {
  return {
    name: 'fake-ok',
    async transcribe({ arm }) {
      calls.transcribes += 1;
      return arm === 'no-context'
        ? { text: '<|zh|>你好，这是一段测试。', language: null, peakRss: 1024 * 1024, promptTokens: 12, audioTokens: 34 }
        : { text: '<|zh|>quay fan-in mcp worktree 都在这里。', language: null, peakRss: 1024 * 1024, promptTokens: 12, audioTokens: 34 };
    },
    async close() {},
  };
}

test('system context placement: hotwords live in the system turn, the user turn is audio-only', () => {
  const audioUrl = 'data:audio/wav;base64,UklGRg==';
  const messages = buildMessages({ arm: 'oracle-hotwords', hotwords: HOTWORDS, audioUrl });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  for (const word of HOTWORDS) assert.ok(messages[0].content.includes(word), `system must carry hotword ${word}`);
  assert.equal(messages[1].role, 'user');
  assert.deepEqual(messages[1].content, [{ type: 'audio_url', audio_url: { url: audioUrl } }]);
  const textParts = messageTextParts(messages);
  assert.equal(textParts.length, 1);
  assert.equal(textParts[0].role, 'system');

  const noContext = buildMessages({ arm: 'no-context', hotwords: HOTWORDS, audioUrl });
  assert.equal(noContext[0].content, BASE_INSTRUCTION);
  for (const word of HOTWORDS) assert.ok(!noContext[0].content.includes(word));
  assert.equal(buildSystemText({ arm: 'no-context', hotwords: HOTWORDS }), BASE_INSTRUCTION);

  const request = buildChatRequest({ model: 'Qwen/Qwen3-ASR-0.6B', arm: 'oracle-hotwords', hotwords: HOTWORDS, audioUrl, maxTokens: 64 });
  assert.equal(request.temperature, 0);
  assert.equal(request.messages[0].role, 'system');
  assert.ok(HOTWORDS.every((word) => request.messages[0].content.includes(word)));
});

test('parse_asr_output strips language markers and keeps plain text', () => {
  assert.deepEqual(parseAsrOutput('<|zh|>你好。'), { language: 'zh', text: '你好。' });
  assert.deepEqual(parseAsrOutput('<|en|>hello world'), { language: 'en', text: 'hello world' });
  assert.deepEqual(parseAsrOutput('language Chinese<asr_text>你好。'), { language: 'Chinese', text: '你好。' });
  assert.deepEqual(parseAsrOutput('hello world'), { language: null, text: 'hello world' });
  assert.deepEqual(parseAsrOutput('   '), { language: null, text: '' });
});

test('empty or punctuation-only output is NO_SPEECH, not success', () => {
  assert.equal(isEmptyTranscript(''), true);
  assert.equal(isEmptyTranscript('  。，！？ '), true);
  assert.equal(isEmptyTranscript('你好'), false);
  assert.deepEqual(classifyTranscript('<|zh|>。。。'), { text: NO_SPEECH, emptyOutput: true, rawText: '。。。' });
  assert.equal(classifyTranscript('你好。').emptyOutput, false);
});

test('context echo: repeated instruction or >=3 hotwords is echo, a single hit is not', () => {
  const three = detectContextEcho('quay fan-in mcp', { hotwords: HOTWORDS, instruction: BASE_INSTRUCTION });
  assert.equal(three.echo, true);
  assert.deepEqual(three.echoedHotwords, ['quay', 'fan-in', 'mcp']);
  const single = detectContextEcho('我用 quay 检查了一下', { hotwords: HOTWORDS, instruction: BASE_INSTRUCTION });
  assert.equal(single.echo, false);
  const instruction = detectContextEcho(BASE_INSTRUCTION, { hotwords: [], instruction: BASE_INSTRUCTION });
  assert.equal(instruction.instructionEcho, true);
  assert.equal(instruction.echo, true);
});

test('planJobs covers samples x models x arms (48 x 2 x 2 = 192)', () => {
  const samples = Array.from({ length: 48 }, (_, i) => ({ id: `s${i}` }));
  const models = [{ id: 'qwen3-asr-1.7b' }, { id: 'qwen3-asr-0.6b' }];
  const arms = [{ arm: 'no-context', hotwords: [] }, { arm: 'oracle-hotwords', hotwords: HOTWORDS }];
  const jobs = planJobs(samples, models, arms);
  assert.equal(jobs.length, 192);
  assert.equal(jobs[0].model.id, 'qwen3-asr-1.7b');
  assert.equal(jobs[0].arm, 'no-context');
  assert.equal(jobs[1].sample.id, 's1');
});

test('models selection and weight verification fail closed on missing or mismatching weights', (t) => {
  const fixture = makeFixture({ withWeights: false });
  t.after(fixture.cleanup);
  const selected = selectQwenModels({ models: fixture.models });
  assert.equal(selected.length, 2);
  const missing = verifyModelWeights(selected[0], { modelsDir: fixture.opts.modelsDir });
  assert.equal(missing.ok, false);
  assert.match(missing.problems[0], /weights missing/);
  assert.equal(missing.files[0].present, false);

  const corrupt = makeFixture({ withWeights: true, corruptSha: true });
  t.after(corrupt.cleanup);
  const mismatch = verifyModelWeights(selectQwenModels({ models: corrupt.models })[0], { modelsDir: corrupt.opts.modelsDir });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.problems[0], /sha256 mismatch/);

  const good = makeFixture({ withWeights: true });
  t.after(good.cleanup);
  assert.equal(verifyModelWeights(selectQwenModels({ models: good.models })[0], { modelsDir: good.opts.modelsDir }).ok, true);
});

test('missing runtime marks every arm not-evaluated with the required blockers and never builds a transport', async (t) => {
  const fixture = makeFixture({ withWeights: false });
  t.after(fixture.cleanup);
  const calls = { transports: 0, transcribes: 0 };
  const { rows, report } = await runValidation(fixture.opts, {
    probeRuntime: async () => ({ kind: 'transformers', available: false, reason: 'GPU/runtime unavailable (no torch)' }),
    makeTransport: () => { calls.transports += 1; return okTransport(calls); },
    hostInfo: fakeHost,
  });
  assert.equal(calls.transports, 0, 'fail-closed: no transport may be built for unverified weights');
  assert.equal(calls.transcribes, 0);
  assert.equal(rows.length, 2 * 2 * 2);
  assert.ok(rows.every((row) => row.status === 'not-evaluated'));
  assert.ok(rows[0].error.startsWith('not-evaluated: GPU/runtime unavailable'));
  assert.ok(rows[0].error.includes('weights missing'));
  for (const field of ['revision', 'arm', 'latencyMs', 'peakRss', 'promptTokens', 'audioTokens', 'contextEcho']) {
    assert.ok(field in rows[0], `not-evaluated row must carry ${field}`);
  }
  assert.equal(rows[0].latencyMs, null);
  assert.equal(rows[0].weights[0].sha256.length, 64);
  assert.equal(report.completedArms, 0);
  assert.equal(report.totals.expectedRows, 8);
  assert.equal(report.totals.notEvaluated, 8);
});

test('verified weights + available runtime produce per-sample rows with the required readings', async (t) => {
  const fixture = makeFixture({ withWeights: true });
  t.after(fixture.cleanup);
  const calls = { transports: 0, transcribes: 0 };
  const { rows, report } = await runValidation(fixture.opts, {
    probeRuntime: async () => ({ kind: 'transformers', available: true }),
    makeTransport: () => { calls.transports += 1; return okTransport(calls); },
    hostInfo: fakeHost,
  });
  assert.equal(calls.transports, 2);
  assert.equal(rows.length, 8);
  assert.equal(report.totals.ok, 8);
  assert.equal(report.completedArms, 4);
  const hotwordRow = rows.find((row) => row.arm === 'oracle-hotwords');
  assert.equal(hotwordRow.status, 'ok');
  assert.equal(hotwordRow.text, 'quay fan-in mcp worktree 都在这里。');
  assert.equal(hotwordRow.contextEcho, true);
  assert.equal(typeof hotwordRow.latencyMs, 'number');
  assert.equal(hotwordRow.peakRss, 1024 * 1024);
  assert.equal(hotwordRow.promptTokens, 12);
  assert.equal(hotwordRow.audioTokens, 34);
  assert.equal(hotwordRow.revision.length, 40);
  assert.equal(hotwordRow.weights[0].sha256.length, 64);
  const noContextRow = rows.find((row) => row.arm === 'no-context');
  assert.equal(noContextRow.contextEcho, false);
  assert.equal(noContextRow.hotwordsTier, null);
});

test('empty model output becomes a NO_SPEECH row, and aggregate never counts it as ok', async (t) => {
  const fixture = makeFixture({ samples: 1, withWeights: true });
  t.after(fixture.cleanup);
  const { rows, report } = await runValidation(fixture.opts, {
    probeRuntime: async () => ({ kind: 'transformers', available: true }),
    makeTransport: () => ({ name: 'fake-empty', async transcribe() { return { text: '<|zh|>。。。', language: 'zh', peakRss: 1, promptTokens: null, audioTokens: null }; }, async close() {} }),
    hostInfo: fakeHost,
  });
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.status === 'no-speech'));
  assert.ok(rows.every((row) => row.text === NO_SPEECH));
  assert.equal(report.totals.ok, 0);
  assert.equal(report.totals.noSpeech, 4);
  assert.equal(report.completedArms, 4);
});

test('aggregate marks a partially not-evaluated arm as not completed', () => {
  const models = [{ id: 'm' }];
  const arms = [{ arm: 'no-context' }, { arm: 'oracle-hotwords' }];
  const rows = [
    { model: 'm', arm: 'no-context', status: 'ok' },
    { model: 'm', arm: 'oracle-hotwords', status: 'not-evaluated' },
  ];
  const result = aggregate(rows, models, arms, 2);
  assert.equal(result.completedArms, 1);
  assert.equal(result.arms.find((arm) => arm.arm === 'oracle-hotwords').completed, false);
});
