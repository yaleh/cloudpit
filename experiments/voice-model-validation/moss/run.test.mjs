import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ARMS, DEFAULT_TRANSCRIBE_PROMPT, HOTWORD_PREFIX, assertHotwordsInPrompt, buildPrompt,
  loadContextPack, resolveArmTier,
} from './prompt.mjs';
import { hasDiarizationArtifacts, isEmptyAnswer, normalizeOutput } from './normalize.mjs';
import {
  DEFAULT_MODEL_ID, RUNTIME_UNAVAILABLE_PREFIX, assertLocalUrl, assertRecordShape, parseArgs,
  sha256Hex, verifyModelFiles, runExperiment,
} from './run.mjs';

const MODEL_ID = DEFAULT_MODEL_ID;
const MODEL_FILE = 'model-00000-of-00001.safetensors';
const ORACLE_HOTWORDS = ['quay', 'codex', 'AC-531'];
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Build a fully synthetic workspace: one sample, one model file, the three context packs.
 * Nothing here touches the real corpus, weights, network or repo.
 */
function workspace(t, { modelBytes = Buffer.from('synthetic-safetensors-bytes'), writeModel = true, writtenBytes = null } = {}) {
  const root = tempDir(t, 'moss-workspace-');
  const manifestDir = join(root, 'manifest');
  const modelsDir = join(root, 'models');
  const dataRoot = join(root, 'data');
  const modelDir = join(modelsDir, MODEL_ID);
  mkdirSync(manifestDir, { recursive: true });
  mkdirSync(join(dataRoot, 'audio'), { recursive: true });
  mkdirSync(join(dataRoot, 'contexts'), { recursive: true });
  mkdirSync(modelDir, { recursive: true });

  const audioBytes = Buffer.from('RIFF-synthetic-wav-bytes');
  writeFileSync(join(dataRoot, 'audio', 's1.wav'), audioBytes);
  if (writeModel) writeFileSync(join(modelDir, MODEL_FILE), writtenBytes ?? modelBytes);

  const model = {
    id: MODEL_ID,
    family: 'MOSS-Transcribe-Diarize',
    parameters: '0.9B',
    revision: 'deadbeefdeadbeef',
    runtime: 'transformers / vLLM (safetensors)',
    files: [{ filename: MODEL_FILE, sha256: sha256(modelBytes), bytes: modelBytes.length }],
  };
  writeFileSync(join(manifestDir, 'models.json'), JSON.stringify({ schemaVersion: 1, models: [model] }));
  writeFileSync(join(manifestDir, 'voice-corpus.json'), JSON.stringify({
    schemaVersion: 1,
    corpusId: 'voice-corpus-test000000000000',
    samples: [{
      id: 's1',
      audio: 'audio/s1.wav',
      sha256: sha256(audioBytes),
      bytes: audioBytes.length,
      durationSec: 1.5,
      stratum: 'short-instruction',
      tags: [],
    }],
  }));
  writeFileSync(join(dataRoot, 'contexts', 'no-context.json'), JSON.stringify({ tier: 'no-context', hotwords: [] }));
  writeFileSync(join(dataRoot, 'contexts', 'oracle-hotwords.json'), JSON.stringify({ tier: 'oracle-hotwords', hotwords: ORACLE_HOTWORDS }));
  writeFileSync(join(dataRoot, 'contexts', 'project-index-hotwords.json'), JSON.stringify({ tier: 'project-index-hotwords', hotwords: ['quay', 'server'] }));

  return {
    root,
    manifestDir,
    modelsDir,
    dataRoot,
    model,
    out: join(root, 'out', 'moss.jsonl'),
    baseOpts: {
      manifest: join(manifestDir, 'voice-corpus.json'),
      models: modelsDir,
      dataRoot,
      out: join(root, 'out', 'moss.jsonl'),
      arms: [...DEFAULT_ARMS],
      hotwordsTier: 'oracle-hotwords',
      noContextHashCheck: true,
      timeoutMs: 10000,
    },
  };
}

function readRows(out) {
  return readFileSync(out, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

/** Start a loopback OpenAI-compatible transcription endpoint that records what it receives. */
function startFakeTranscriptionServer() {
  return new Promise((resolve, reject) => {
    const requests = [];
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/audio/transcriptions') {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const form = await new Request('http://127.0.0.1/', {
        method: 'POST',
        headers: { 'content-type': req.headers['content-type'] },
        body,
      }).formData();
      const prompt = String(form.get('prompt'));
      const file = form.get('file');
      requests.push({ prompt, model: String(form.get('model')), filename: file?.name ?? null, bytes: file?.size ?? null });
      const text = prompt.includes(HOTWORD_PREFIX)
        ? '[00:00:00.000 - 00:00:01.500] [S01] 你好 quay AC-531'
        : '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text }));
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, requests, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('the hotwords arm appends the documented 热词提示 suffix to the base prompt', () => {
  const plain = buildPrompt([]);
  assert.equal(plain, DEFAULT_TRANSCRIBE_PROMPT);
  assert.ok(!plain.includes(HOTWORD_PREFIX));

  const armed = buildPrompt(ORACLE_HOTWORDS);
  assert.ok(armed.startsWith(DEFAULT_TRANSCRIBE_PROMPT));
  assert.ok(armed.includes(`${HOTWORD_PREFIX}quay, codex, AC-531`));
  assert.doesNotThrow(() => assertHotwordsInPrompt(armed, ORACLE_HOTWORDS));
  assert.throws(() => assertHotwordsInPrompt(plain, ORACLE_HOTWORDS), /missing the 热词提示 suffix/);
  assert.throws(() => assertHotwordsInPrompt(armed, ['not-present']), /missing not-present/);
  assert.throws(() => buildPrompt(['quay', '']), /non-empty strings/);
  assert.throws(() => buildPrompt('quay'), /non-empty strings/);

  assert.equal(resolveArmTier('no-hotwords'), 'no-context');
  assert.equal(resolveArmTier('hotwords'), 'oracle-hotwords');
  assert.equal(resolveArmTier('hotwords', 'project-index-hotwords'), 'project-index-hotwords');
  assert.throws(() => resolveArmTier('hotwords', 'no-context'), /needs oracle-hotwords/);
  assert.throws(() => resolveArmTier('nope'), /unknown arm/);
});

test('context packs are shape-checked and fail closed', (t) => {
  const { dataRoot } = workspace(t);
  const pack = loadContextPack(dataRoot, 'oracle-hotwords');
  assert.deepEqual(pack.hotwords, ORACLE_HOTWORDS);
  assert.equal(pack.path, join(dataRoot, 'contexts', 'oracle-hotwords.json'));

  writeFileSync(join(dataRoot, 'contexts', 'no-context.json'), JSON.stringify({ tier: 'oracle-hotwords', hotwords: [] }));
  assert.throws(() => loadContextPack(dataRoot, 'no-context'), /expected no-context/);
  writeFileSync(join(dataRoot, 'contexts', 'no-context.json'), JSON.stringify({ tier: 'no-context', hotwords: [''] }));
  assert.throws(() => loadContextPack(dataRoot, 'no-context'), /no valid hotwords/);
  assert.throws(() => loadContextPack(dataRoot, 'nope'), /unknown context tier/);
});

test('normalization strips timestamps and speaker labels but keeps rawText and identifiers', () => {
  const raw = '[00:00:00.000 - 00:00:02.400] [S01] 你好，quay。\n[00:00:02.400 - 00:00:05.100] [S02] AC-531 已完成。';
  const normalized = normalizeOutput(raw);
  assert.equal(normalized.rawText, raw.trim());
  assert.equal(normalized.normalizedText, '你好，quay。 AC-531 已完成。');
  assert.ok(normalized.rawText.includes('[S01]'), 'rawText keeps the model output for audit');
  assert.ok(normalized.rawText.includes('00:00:02.400'), 'rawText keeps timestamps');
  assert.equal(hasDiarizationArtifacts(normalized.normalizedText), false);
  assert.equal(normalized.empty, false);

  assert.equal(normalizeOutput('[00:00:02.400] [S1] 单句').normalizedText, '单句');
  assert.equal(normalizeOutput('00:00:00,000 --> 00:00:02,400 [S01] 字幕').normalizedText, '字幕');
  assert.equal(normalizeOutput('S01: 说话人前缀').normalizedText, '说话人前缀');
  assert.equal(normalizeOutput('Speaker 2：English words').normalizedText, 'English words');
  assert.equal(normalizeOutput('[0.00 - 2.40] [S 01] 秒档范围').normalizedText, '秒档范围');
  assert.equal(normalizeOutput('  A   B\n C  ').normalizedText, 'A B C');
});

test('empty output is recognized instead of being recorded as a transcript', () => {
  assert.equal(isEmptyAnswer(''), true);
  assert.equal(isEmptyAnswer('   \n '), true);
  assert.equal(isEmptyAnswer('，。！？'), true);
  assert.equal(isEmptyAnswer('quay'), false);
  assert.equal(normalizeOutput('').normalizedText, '');
  assert.equal(normalizeOutput('').empty, true);
  assert.equal(normalizeOutput('[S01] [00:00:01.000 - 00:00:02.000]').empty, true);
});

test('missing model weights are recorded as not-evaluated arms, never as transcripts', async (t) => {
  const ws = workspace(t, { writeModel: false });
  const summary = await runExperiment({ ...ws.baseOpts });

  assert.equal(summary.ok, true);
  assert.equal(summary.records, 2);
  assert.equal(summary.counts.notEvaluated, 2);
  assert.equal(summary.counts.ok, 0);
  assert.equal(summary.status, 'not-evaluated');
  assert.deepEqual(summary.evaluatedArms, []);
  assert.deepEqual(summary.notEvaluatedArms, ['no-hotwords', 'hotwords']);
  assert.ok(summary.reason.startsWith(RUNTIME_UNAVAILABLE_PREFIX));

  const rows = readRows(ws.out);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, 'not-evaluated');
    assert.ok(row.error.startsWith(RUNTIME_UNAVAILABLE_PREFIX), `unexpected error: ${row.error}`);
    assert.equal(row.rawText, '');
    assert.equal(row.normalizedText, '');
    assert.equal(row.promptSha256, sha256Hex(row.promptText));
  }
  const hotwordRow = rows.find((row) => row.arm === 'hotwords');
  const plainRow = rows.find((row) => row.arm === 'no-hotwords');
  assert.ok(hotwordRow.promptText.includes(`${HOTWORD_PREFIX}quay, codex, AC-531`));
  assert.equal(plainRow.promptText, DEFAULT_TRANSCRIBE_PROMPT);

  const metadata = JSON.parse(readFileSync(`${ws.out}.run.json`, 'utf8'));
  assert.equal(metadata.status, 'not-evaluated');
  assert.equal(metadata.model.status, 'missing');
  assert.equal(metadata.records, 2);
  assert.equal(metadata.expectedRecords, 2);
  assert.deepEqual(metadata.evaluatedArms, []);
  assert.match(readFileSync(`${ws.out}.report.md`, 'utf8'), new RegExp(RUNTIME_UNAVAILABLE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a present-but-corrupt model file fails closed with exit 2 semantics', async (t) => {
  const ws = workspace(t, { writtenBytes: Buffer.from('corrupted-bytes') });
  const verification = verifyModelFiles(ws.model, ws.modelsDir);
  assert.equal(verification.status, 'mismatch');
  assert.equal(verification.ok, false);
  await assert.rejects(() => runExperiment({ ...ws.baseOpts }), /model verification failed \(fail-closed\)/);
});

test('the hotwords prompt reaches the /v1/audio/transcriptions wire and output is normalized', async (t) => {
  const ws = workspace(t);
  const fake = await startFakeTranscriptionServer();
  t.after(() => new Promise((resolve) => fake.server.close(resolve)));

  const summary = await runExperiment({ ...ws.baseOpts, baseUrl: fake.baseUrl });
  assert.equal(summary.status, 'evaluated');
  assert.equal(summary.counts.ok, 1);
  assert.equal(summary.counts.noSpeech, 1);
  assert.equal(summary.counts.notEvaluated, 0);
  assert.deepEqual(summary.evaluatedArms, ['no-hotwords', 'hotwords']);

  assert.equal(fake.requests.length, 2);
  for (const request of fake.requests) {
    assert.equal(request.model, MODEL_ID);
    assert.equal(request.filename, 's1.wav');
    assert.ok(request.bytes > 0);
  }
  const hotwordRequest = fake.requests.find((request) => request.prompt.includes(HOTWORD_PREFIX));
  const plainRequest = fake.requests.find((request) => !request.prompt.includes(HOTWORD_PREFIX));
  assert.ok(hotwordRequest, 'the hotwords arm must send 热词提示 on the wire');
  for (const hotword of ORACLE_HOTWORDS) assert.ok(hotwordRequest.prompt.includes(hotword));
  assert.equal(plainRequest.prompt, DEFAULT_TRANSCRIBE_PROMPT);

  const rows = readRows(ws.out);
  const hotwordRow = rows.find((row) => row.arm === 'hotwords');
  const plainRow = rows.find((row) => row.arm === 'no-hotwords');
  assert.equal(hotwordRow.status, 'ok');
  assert.equal(hotwordRow.rawText, '[00:00:00.000 - 00:00:01.500] [S01] 你好 quay AC-531');
  assert.equal(hotwordRow.normalizedText, '你好 quay AC-531');
  assert.equal(hasDiarizationArtifacts(hotwordRow.normalizedText), false);
  assert.equal(typeof hotwordRow.latencyMs, 'number');
  assert.equal(plainRow.status, 'no-speech');
  assert.equal(plainRow.normalizedText, '');

  assert.doesNotThrow(() => assertRecordShape(hotwordRow));
});

test('only loopback base URLs are accepted', () => {
  assert.equal(assertLocalUrl('http://127.0.0.1:8000').hostname, '127.0.0.1');
  assert.equal(assertLocalUrl('http://localhost:8000').hostname, 'localhost');
  assert.throws(() => assertLocalUrl('https://example.com'), /refusing non-http/);
  assert.throws(() => assertLocalUrl('http://example.com/v1'), /refusing non-local/);
});

test('the default CLI shape is two arms and rejects unknown arms', () => {
  const opts = parseArgs(['--manifest', 'm.json', '--out', 'o.jsonl']);
  assert.deepEqual(opts.arms, ['no-hotwords', 'hotwords']);
  assert.equal(opts.hotwordsTier, 'oracle-hotwords');
  assert.throws(() => parseArgs(['--manifest', 'm.json', '--out', 'o.jsonl', '--arms', 'bogus']), /unknown arm/);
});
