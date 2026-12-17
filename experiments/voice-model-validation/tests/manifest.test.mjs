import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  audioLevels,
  buildManifest,
  buildReferences,
  classifySample,
  extractIdentifiers,
  parseWavInfo,
  selectSamples,
  sha256Hex,
  validateModelsManifest,
} from '../select-corpus.mjs';
import { findOutputs, findPrecedingOutputs, parsePrereg, sha256File, validatePrereg } from '../check-prereg.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = resolve(HERE, '..');
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');

function makeWav({ seconds = 1, rate = 16000, amplitude = 0.1 } = {}) {
  const samples = Math.round(rate * seconds);
  const dataSize = samples * 2;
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
  for (let i = 0; i < samples; i += 1) buf.writeInt16LE(Math.round(Math.sin(i / 20) * amplitude * 32767), 44 + i * 2);
  return buf;
}

function sample(overrides = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    ts: 1,
    providerId: 'dashscope-omni-relay',
    heard: '检查进展。',
    intent: '检查进展。',
    labels: [],
    sha256: 'a'.repeat(64),
    bytes: 100,
    durationSec: 1.5,
    levels: { rms: 0.2, peak: 0.5 },
    tags: ['short-instruction'],
    stratum: 'short-instruction',
    ...overrides,
  };
}

test('WAV duration and levels are derived from PCM bytes, not metadata', () => {
  const buf = makeWav({ seconds: 1.5 });
  const info = parseWavInfo(buf);
  assert.equal(info.durationSec, 1.5);
  assert.equal(info.dataSize, buf.length - 44);
  const levels = audioLevels(buf, info);
  assert.ok(levels.rms > 0 && levels.rms < 1);
  assert.ok(levels.peak > 0 && levels.peak <= 1);
  assert.throws(() => parseWavInfo(Buffer.from('not a wav')), /RIFF\/WAVE/);
});

test('sha256 recomputes over the same bytes', () => {
  const buf = makeWav({ seconds: 0.25 });
  assert.equal(sha256Hex(buf), createHash('sha256').update(buf).digest('hex'));
  assert.equal(sha256Hex(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('classifySample covers every stratum and identifier extraction is case-stable', () => {
  assert.ok(classifySample('检查进展。').includes('short-instruction'));
  assert.ok(classifySample('使用 MCP 浏览器访问 architecture tab 的 UI').includes('identifier-dense'));
  assert.ok(classifySample('使用 MCP 浏览器访问 architecture tab 的 UI').includes('code-switch'));
  assert.ok(classifySample('不对，我是说把超时改成三十秒。').includes('self-correction'));
  assert.ok(classifySample('长'.repeat(120)).includes('long-dictation'));
  assert.ok(classifySample('嗯', { rms: 0.001, peak: 0.01 }).includes('quiet-noise'));
  assert.deepEqual(extractIdentifiers('quay MCP AC-531 quay'), ['AC-531', 'MCP', 'quay']);
});

test('selectSamples is deterministic, deduplicated and stratum-covering', () => {
  const records = [];
  const tags = ['quiet-noise', 'self-correction', 'identifier-dense', 'long-dictation', 'medium', 'code-switch', 'short-instruction'];
  for (let i = 0; i < 24; i += 1) {
    const tag = tags[i % tags.length];
    records.push(
      sample({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        ts: 1000 + i,
        tags: [tag, 'code-switch'],
        levels: tag === 'quiet-noise' ? { rms: 0.001 + i * 1e-6, peak: 0.01 } : { rms: 0.3, peak: 0.6 },
      }),
    );
  }
  const first = selectSamples(records);
  const second = selectSamples(records);
  assert.deepEqual(first.map((s) => s.id), second.map((s) => s.id));
  assert.equal(new Set(first.map((s) => s.id)).size, first.length);
  for (const spec of ['quiet-noise', 'self-correction', 'identifier-dense', 'long-dictation', 'medium', 'short-instruction']) {
    assert.ok(first.some((s) => s.stratum === spec), `missing stratum ${spec}`);
  }
  const manifestOrder = first.map((s) => s.ts);
  assert.deepEqual(manifestOrder, [...manifestOrder].sort((a, b) => a - b));
});

test('manifest carries hashes/duration/tags and never leaks transcript text', () => {
  const verbatim = 'RAWTRANSKRIPT-ALPHA 检查进展';
  const intent = 'RAWTRANSKRIPT-BETA 意图';
  const entries = [
    sample({ id: '11111111-1111-4111-8111-111111111111', heard: verbatim, intent }),
    sample({ id: '22222222-2222-4222-8222-222222222222', heard: '继续。', intent: '继续。', ts: 2 }),
  ];
  const manifest = buildManifest(entries, { candidates: 2, excluded: { nonRelay: 1 } });
  assert.match(manifest.corpusId, /^voice-corpus-[0-9a-f]{16}$/);
  assert.equal(manifest.samples.length, 2);
  for (const row of manifest.samples) {
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.ok(row.durationSec > 0);
    assert.ok(row.bytes > 0);
    assert.ok(row.tags.length > 0);
    assert.ok(row.audio.startsWith('audio/'));
    assert.equal('text' in row || 'finalText' in row || 'heard' in row || 'intent' in row, false);
  }
  const json = JSON.stringify(manifest);
  assert.ok(!json.includes('RAWTRANSKRIPT'));
  assert.ok(!/[\u3400-\u9fff]/u.test(json), 'manifest must not carry transcript text');
  assert.deepEqual(buildManifest(entries, { candidates: 2, excluded: { nonRelay: 1 } }), manifest);
});

test('references keep the two layers apart and second-pass 20% deterministically', () => {
  const samples = Array.from({ length: 10 }, (_, i) =>
    sample({
      id: `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`,
      heard: `heard ${i} quay MCP`,
      intent: `intent ${i} quay`,
    }),
  );
  const references = buildReferences(samples, 'voice-corpus-0123456789abcdef');
  assert.equal(references.corpusId, 'voice-corpus-0123456789abcdef');
  assert.deepEqual(references.secondPass.sampleIds, [samples[0].id, samples[5].id]);
  assert.equal(references.entries[samples[0].id].verbatimKind.includes('not an independent verbatim gold'), true);
  assert.deepEqual(references.entries[samples[0].id].identifiersVerbatim, ['MCP', 'quay']);
  assert.equal(references.entries[samples[1].id].secondPass, undefined);
});

test('model manifest pins absolute external paths and real hashes', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'manifest', 'models.json'), 'utf8'));
  const verdict = validateModelsManifest(manifest, { repoRoot: REPO_ROOT });
  assert.deepEqual(verdict.errors, []);
  assert.ok(manifest.models.some((m) => m.family === 'Qwen3-ASR'));
  assert.ok(manifest.models.some((m) => m.family === 'LFM3-Omni'));
  assert.ok(manifest.models.some((m) => m.family === 'MOSS-Transcribe-Diarize'));
  for (const model of manifest.models) {
    for (const file of model.files) {
      assert.equal(file.status, 'not-downloaded');
      assert.ok(file.externalPath.startsWith(manifest.modelsDir + '/'));
    }
  }
  const insideRepo = structuredClone(manifest);
  insideRepo.models[0].files[0].externalPath = join(REPO_ROOT, 'tmp', 'weights.gguf');
  assert.ok(validateModelsManifest(insideRepo, { repoRoot: REPO_ROOT }).errors.some((e) => e.includes('inside the repo')));
  const badHash = structuredClone(manifest);
  badHash.models[0].files[0].sha256 = 'not-a-hash';
  assert.ok(validateModelsManifest(badHash, { repoRoot: REPO_ROOT }).errors.some((e) => e.includes('64 hex')));
});

test('PREREG validator requires every frozen section, samples and context hashes', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`);
  const text = [
    '# PREREG',
    'corpusId: `voice-corpus-0123456789abcdef`',
    '## 1. 语料与样本 (corpus & samples)',
    '本次语料说明'.repeat(10),
    '<!-- sample-ids:begin -->',
    ...ids,
    '<!-- sample-ids:end -->',
    '## 2. 臂 (arms)',
    '三个臂的说明'.repeat(10),
    '| tier | file | sha256 |',
    '| --- | --- | --- |',
    `| no-context | contexts/no-context.json | ${'a'.repeat(64)} |`,
    `| oracle-hotwords | contexts/oracle-hotwords.json | ${'b'.repeat(64)} |`,
    `| project-index-hotwords | contexts/project-index-hotwords.json | ${'c'.repeat(64)} |`,
    '## 3. 指标 (metrics)',
    '指标说明'.repeat(10),
    '## 4. 门槛 (thresholds)',
    '门槛说明'.repeat(10),
    '## 5. 排除规则 (exclusions)',
    '排除说明'.repeat(10),
    '## 6. not-evaluated 规则',
    '缺资源说明'.repeat(10),
  ].join('\n');
  const verdict = validatePrereg(text);
  assert.deepEqual(verdict.errors, []);
  assert.equal(parsePrereg(text).sampleIds.length, 40);
  assert.equal(parsePrereg(text).contexts.length, 3);
  assert.ok(validatePrereg(text.replace('## 4. 门槛 (thresholds)', '## 4. other')).errors.some((e) => e.includes('thresholds')));
  assert.ok(validatePrereg(text.replace('44444444-4444-4444-8444-000000000000', '')).errors.some((e) => e.includes('at least 40')));
});

test('model outputs that predate the freeze are detected; absent out-root is "no output yet"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-prereg-'));
  try {
    const out = join(dir, 'out');
    mkdirSync(out);
    const oldFile = join(out, 'old.jsonl');
    const newFile = join(out, 'scores.json');
    writeFileSync(oldFile, '{}\n');
    writeFileSync(newFile, '{}\n');
    utimesSync(oldFile, new Date(1_000_000 * 1000), new Date(1_000_000 * 1000));
    utimesSync(newFile, new Date(2_000_000 * 1000), new Date(2_000_000 * 1000));
    assert.deepEqual(findOutputs(out).map((e) => e.file), [oldFile, newFile]);
    const preceding = findPrecedingOutputs(out, 1_500_000);
    assert.deepEqual(preceding.map((e) => e.file), [oldFile]);
    assert.equal(sha256File(newFile), createHash('sha256').update(readFileSync(newFile)).digest('hex'));
    assert.deepEqual(findOutputs(join(dir, 'absent')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
