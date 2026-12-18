/**
 * Portable Voxt-style revision harness.
 *
 * IMPORTANT: this is not native Voxt and not MLX. It reconstructs the decoupled
 * recognition -> revision mechanism on Linux CPU with local models.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROMPT_VERSION = 'voxt-portable-revision-v1';
export const REVISION_MODEL_ID = 'qwen3-4b-instruct-2507-q4_k_m';
export const REVISION_MODEL_REPO = 'unsloth/Qwen3-4B-Instruct-2507-GGUF';
export const REVISION_MODEL_FILE = 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf';
export const REVISION_MODEL_SHA256 = '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597';

export const ASR_MODELS = [
  { id: 'qwen3-asr-1.7b', family: 'Qwen3-ASR', revision: '7278e1e70fe206f11671096ffdd38061171dd6e5' },
  { id: 'qwen3-asr-0.6b', family: 'Qwen3-ASR', revision: '5eb144179a02acc5e5ba31e748d22b0cf3e303b0' },
  { id: 'moss-transcribe-diarize-0.9b', family: 'MOSS-Transcribe-Diarize', revision: '10304d926740cf5a5cee05a268086e3265197910' },
];

export const ASR_CONTEXTS = ['no-context', 'project-index-hotwords', 'oracle-hotwords'];
export const REVISION_MODES = ['raw', 'no-dict', 'project-index', 'oracle'];

export const REVISION_DICTIONARY_TIER = {
  'no-dict': 'no-context',
  'project-index': 'project-index-hotwords',
  oracle: 'oracle-hotwords',
};

export const BASE_REVISION_INSTRUCTION = [
  '你是一个语音输入的修订器。请在不改变说话人语言和意图的前提下，删除口头填充词和已自我更正的片段，补上标点，保留全部事实、数字、否定和专有名词。',
  '不要翻译，不要总结，不要回答，不要解释，不要添加原文没有的内容。只输出修订后的文本。',
].join('\n');

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** Voxt's revision sees the transcript plus a static dictionary; build that system text. */
export function buildRevisionSystemText({ dictionary = [] } = {}) {
  if (!Array.isArray(dictionary) || dictionary.some((word) => typeof word !== 'string' || word.length === 0)) {
    throw new Error('dictionary must be an array of non-empty strings');
  }
  if (dictionary.length === 0) return BASE_REVISION_INSTRUCTION;
  return `${BASE_REVISION_INSTRUCTION}\n\n词典（必须按原样书写）：${dictionary.join('、')}`;
}

/** User turn carries only the ASR transcript; dictionary stays in the system turn. */
export function buildRevisionUserText(transcript) {
  if (typeof transcript !== 'string' || transcript.trim() === '') throw new Error('transcript must be non-empty');
  return `转写：${transcript.trim()}`;
}

/** Remove common code fences/prefixes and reject empty or degenerate output. */
export function parseRevisionOutput(raw) {
  if (typeof raw !== 'string') throw new Error('revision output is not a string');
  let text = raw.trim();
  text = text.replace(/^```(?:\w+)?\s*/i, '').replace(/\s*```$/, '').trim();
  text = text.replace(/^(?:修订|润色|最终文本|revised|revision)\s*[:：]\s*/i, '').trim();
  if (text === '') throw new Error('revision output is empty');
  const tokens = text.split(/\s+/).filter(Boolean);
  const ngrams = new Map();
  for (let i = 0; i + 8 <= tokens.length; i += 1) {
    const key = tokens.slice(i, i + 8).join(' ');
    ngrams.set(key, (ngrams.get(key) || 0) + 1);
  }
  if ([...ngrams.values()].some((count) => count >= 6)) throw new Error('revision output is degenerate repetition');
  return text;
}

export function configKey(asrModel, asrContext, revisionMode) {
  return `${asrModel}/${asrContext}/${revisionMode}`;
}

/** 3 ASR models x 3 ASR contexts x 4 revision modes = 36. */
export function buildConfigs({ limit = 0 } = {}) {
  const configs = [];
  for (const model of ASR_MODELS) {
    for (const context of ASR_CONTEXTS) {
      for (const mode of REVISION_MODES) {
        configs.push({
          id: configKey(model.id, context, mode),
          asrModel: model.id,
          asrFamily: model.family,
          asrRevision: model.revision,
          asrContext: context,
          revisionMode: mode,
          dictionaryTier: REVISION_DICTIONARY_TIER[mode] ?? null,
        });
      }
    }
  }
  return limit > 0 ? configs.slice(0, limit) : configs;
}

export function readJsonl(path) {
  return readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line, index) => {
    try { return JSON.parse(line); } catch (error) { throw new Error(`${path}:${index + 1} is not JSON: ${error.message}`); }
  });
}

export function loadContexts(dataRoot) {
  const contexts = {};
  for (const tier of ['no-context', 'project-index-hotwords', 'oracle-hotwords']) {
    const path = join(dataRoot, 'contexts', `${tier}.json`);
    if (!existsSync(path)) throw new Error(`missing context pack ${path}`);
    const pack = JSON.parse(readFileSync(path, 'utf8'));
    if (pack.tier !== tier) throw new Error(`context pack ${path} has tier ${pack.tier}`);
    if (!Array.isArray(pack.hotwords)) throw new Error(`context pack ${path} has no hotwords`);
    contexts[tier] = pack.hotwords.map(String);
  }
  return contexts;
}

const ASR_FILES = [
  { model: 'qwen3-asr-1.7b', file: 'qwen3-asr.jsonl', arms: { 'no-context': 'no-context', 'oracle-hotwords': 'oracle-hotwords' } },
  { model: 'qwen3-asr-1.7b', file: 'qwen3-asr-project-index.jsonl', arms: { 'project-index-hotwords': 'project-index-hotwords' } },
  { model: 'qwen3-asr-0.6b', file: 'qwen3-asr.jsonl', arms: { 'no-context': 'no-context', 'oracle-hotwords': 'oracle-hotwords' } },
  { model: 'qwen3-asr-0.6b', file: 'qwen3-asr-project-index.jsonl', arms: { 'project-index-hotwords': 'project-index-hotwords' } },
  { model: 'moss-transcribe-diarize-0.9b', file: 'moss.jsonl', arms: { 'no-context': 'no-hotwords', 'oracle-hotwords': 'hotwords' } },
  { model: 'moss-transcribe-diarize-0.9b', file: 'moss-project-index.jsonl', arms: { 'project-index-hotwords': 'hotwords' } },
];

/** Load the GOAL-066 final ASR outputs into model|context|sampleId -> row. */
export function loadAsrOutputs(dataRoot) {
  const map = new Map();
  for (const spec of ASR_FILES) {
    const path = join(dataRoot, 'out-final', spec.file);
    if (!existsSync(path)) throw new Error(`missing ASR output ${path}`);
    for (const row of readJsonl(path)) {
      const model = row.modelId ?? row.model;
      if (model !== spec.model) continue;
      const context = spec.arms[row.arm];
      if (!context) continue;
      const key = `${model}|${context}|${row.sampleId}`;
      if (map.has(key)) throw new Error(`duplicate ASR row ${key}`);
      map.set(key, row);
    }
  }
  return map;
}

export function asrText(row) {
  return row.normalizedText ?? row.text ?? '';
}
