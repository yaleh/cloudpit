/**
 * Prompt construction for the MOSS-Transcribe-Diarize 0.9B voice-validation harness.
 *
 * SHAPE OF THE MECHANISM. The model card documents hotword conditioning as a suffix on the
 * transcription prompt: `<default transcribe prompt>` followed by `热词提示：热词1, 热词2`.
 * The service shape is `POST /v1/audio/transcriptions` (multipart), NOT chat-audio, so the
 * prompt is carried in the `prompt` form field and the audio in `file`.
 *
 * WHAT IS PINNED HERE. The model card's default prompt text is not shipped with the weights in
 * this repo, and the weights themselves are not downloaded by the harness. Rather than pretend we
 * reproduced an unseen string, the harness pins a neutral Chinese ASR directive as
 * `PROMPT_VERSION` and records the exact prompt text (and its sha256) on every JSONL row. Changing
 * this text is therefore a deliberate re-measurement, visible in the evidence.
 *
 * ARMS. `no-hotwords` uses the frozen `no-context` pack (empty list); `hotwords` uses a frozen
 * hotword pack (`oracle-hotwords` by default, `project-index-hotwords` selectable). The
 * `hotwords` arm's prompt is mechanically asserted to contain every hotword before a request is
 * sent; `run.test.mjs` also asserts it at the HTTP boundary.
 */

import { readFileSync } from 'node:fs';

/** Prompt version recorded on every JSONL row. */
export const PROMPT_VERSION = 'moss-transcribe-diarize-asr-zh-v1';

/** Neutral Chinese ASR directive; the base prompt for both arms. */
export const DEFAULT_TRANSCRIBE_PROMPT =
  '请将这段音频转写为文字，输出完整的说话内容；不要总结、改写或翻译。';

/** The documented hotword suffix prefix (exact separator: full-width colon). */
export const HOTWORD_PREFIX = '热词提示：';

/** The two arms this task runs. */
export const DEFAULT_ARMS = ['no-hotwords', 'hotwords'];

/** Frozen context packs by tier (relative to the external data root). */
export const CONTEXT_PACK_FILES = {
  'no-context': 'contexts/no-context.json',
  'oracle-hotwords': 'contexts/oracle-hotwords.json',
  'project-index-hotwords': 'contexts/project-index-hotwords.json',
};

/** arm -> frozen tier, with the hotword tier selectable for the `hotwords` arm. */
export function resolveArmTier(arm, hotwordsTier = 'oracle-hotwords') {
  if (arm === 'no-hotwords') return 'no-context';
  if (arm === 'hotwords') {
    if (hotwordsTier !== 'oracle-hotwords' && hotwordsTier !== 'project-index-hotwords') {
      throw new Error(`hotwords arm needs oracle-hotwords or project-index-hotwords, got ${hotwordsTier}`);
    }
    return hotwordsTier;
  }
  throw new Error(`unknown arm ${arm}`);
}

/** The prompt for one request: base directive, then the documented hotword suffix. */
export function buildPrompt(hotwords = []) {
  if (!Array.isArray(hotwords) || hotwords.some((word) => typeof word !== 'string' || word.length === 0)) {
    throw new Error('hotwords must be an array of non-empty strings');
  }
  if (hotwords.length === 0) return DEFAULT_TRANSCRIBE_PROMPT;
  return `${DEFAULT_TRANSCRIBE_PROMPT}\n${HOTWORD_PREFIX}${hotwords.join(', ')}`;
}

/** Fail-closed check that every hotword really reached the prompt text. */
export function assertHotwordsInPrompt(promptText, hotwords) {
  if (hotwords.length === 0) return;
  if (!promptText.includes(HOTWORD_PREFIX)) throw new Error('hotword prompt is missing the 热词提示 suffix');
  for (const word of hotwords) {
    if (!promptText.includes(word)) throw new Error(`hotword prompt is missing ${word}`);
  }
}

/** Load and shape-check one frozen context pack. Fail-closed on missing/malformed packs. */
export function loadContextPack(dataRoot, tier) {
  const relative = CONTEXT_PACK_FILES[tier];
  if (!relative) throw new Error(`unknown context tier ${tier}`);
  const path = `${dataRoot}/${relative}`;
  let pack;
  try {
    pack = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`context pack ${path} is unreadable: ${error.message}`);
  }
  if (pack?.tier !== tier) throw new Error(`context pack ${path} has tier ${pack?.tier}, expected ${tier}`);
  if (!Array.isArray(pack.hotwords) || pack.hotwords.some((word) => typeof word !== 'string' || word.length === 0)) {
    throw new Error(`context pack ${path} has no valid hotwords array`);
  }
  return { tier, path, hotwords: pack.hotwords };
}
