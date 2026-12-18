import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConfigs,
  buildRevisionSystemText,
  buildRevisionUserText,
  configKey,
  loadAsrOutputs,
  parseRevisionOutput,
  REVISION_MODES,
  ASR_CONTEXTS,
  ASR_MODELS,
} from '../lib/revision.mjs';
import { assertLoopback } from '../lib/llama.mjs';

test('36-configuration matrix covers every ASR model/context/revision combination', () => {
  const configs = buildConfigs();
  assert.equal(configs.length, 36);
  assert.equal(ASR_MODELS.length * ASR_CONTEXTS.length * REVISION_MODES.length, 36);
  assert.equal(new Set(configs.map((c) => c.id)).size, 36);
  assert.ok(configs.some((c) => c.id === 'qwen3-asr-1.7b/no-context/raw'));
  assert.ok(configs.some((c) => c.id === 'moss-transcribe-diarize-0.9b/oracle-hotwords/oracle'));
});

test('revision system text carries the dictionary; no-dict carries none', () => {
  const none = buildRevisionSystemText({ dictionary: [] });
  const dict = buildRevisionSystemText({ dictionary: ['quay', 'Qwen3-ASR'] });
  assert.ok(!none.includes('quay'));
  assert.ok(dict.includes('quay'));
  assert.ok(dict.includes('Qwen3-ASR'));
  assert.ok(dict.includes('词典'));
});

test('revision user turn is transcript-only', () => {
  const user = buildRevisionUserText('  嗯，我们下周二，呃不对，下周三开会。 ');
  assert.ok(user.startsWith('转写：'));
  assert.ok(user.includes('下周三开会'));
  assert.ok(!user.includes('词典'));
});

test('parseRevisionOutput strips fences/labels and rejects empty or degenerate output', () => {
  assert.equal(parseRevisionOutput('```text\n修订：我们下周三开会。\n```'), '我们下周三开会。');
  assert.throws(() => parseRevisionOutput('   '), /empty/);
  assert.throws(() => parseRevisionOutput(Array(20).fill('重复').join(' ')), /degenerate/);
});

test('configKey is stable', () => {
  assert.equal(configKey('qwen3-asr-1.7b', 'oracle-hotwords', 'project-index'), 'qwen3-asr-1.7b/oracle-hotwords/project-index');
});

test('revision server is loopback-only', () => {
  assert.equal(assertLoopback('http://127.0.0.1:18081'), 'http://127.0.0.1:18081');
  assert.throws(() => assertLoopback('https://example.com'), /loopback/);
});

test('ASR loader maps MOSS native arm labels to all three contexts', () => {
  const map = loadAsrOutputs('/data/home/yale/voice-validation-data');
  for (const context of ['no-context', 'project-index-hotwords', 'oracle-hotwords']) {
    const keys = [...map.keys()].filter((key) => key.startsWith(`moss-transcribe-diarize-0.9b|${context}|`));
    assert.equal(keys.length, 48, `${context} should have 48 MOSS rows`);
  }
});
