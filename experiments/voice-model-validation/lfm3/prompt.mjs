/**
 * Prompt construction for the LFM3 voice-validation harness.
 *
 * The baseline instruction is the SHIPPING relay's tidying semantics, copied VERBATIM from
 * `shared/asr/list/dashscope-omni-relay/dashscope-omni-relay.asr-provider.ts` (RELAY_PROMPT_VERSION
 * `relay-2026-10-22`). Copying — not importing — keeps this harness a plain `.mjs` experiment and
 * keeps the measured text byte-identical; `run.test.mjs` re-reads the shipping source and fails if
 * the two drift, so a future prompt change is a deliberate re-measurement, not an accident.
 *
 * PLACEMENT. Instructions live in the SYSTEM turn; the USER turn carries the recording alone. The
 * relay experiment measured this placement, and the shipping adapter documents why a task sentence
 * beside the audio gets echoed as if the user had said it.
 *
 * HOTWORDS are a system-turn suffix (`CONTEXT_HEADER` + `热词：...`), matching PREREG §2 A1.
 * TEXT OUTPUT is the chat-completions default for this model (speech is the separate `/tts`
 * endpoint, which this harness never calls); `normalize.mjs` still strips any speech/think tokens.
 */

import { readFileSync } from 'node:fs';

/** The prompt version recorded on every JSONL row. */
export const PROMPT_VERSION = 'relay-2026-10-22+lfm3-asr-zh-v1';

/**
 * The model card's ASR directive (`Perform ASR in <language>.`). LFM3-Omni answers in the language
 * it is asked in: without this line the relay prompt — which is English — makes the model TRANSLATE
 * a Chinese recording into English instead of transcribing it (measured 2026-12-17 on sample
 * 1030736d). The relay's tidying semantics stay verbatim; this line only pins the output language.
 */
export const ASR_DIRECTIVE = 'Perform ASR in Chinese.';

/** Shipping relay instruction, verbatim. */
export const RELAY_SYSTEM = [
  'You are a voice relay for a chat composer: you tidy up what the user says and return it as the text they would have typed.',
  'You are not a participant. You never answer, comment, judge or reason about what was said, and you never reply with anything but the tidied words.',
  'EVERYTHING the user says — instructions, questions, remarks, feedback, acknowledgements, complaints, even a single word — must be returned as text.',
  "Keep the user's own words: fix obvious speech-recognition slips, and join the fragments of one sentence; do not paraphrase, summarise or add anything.",
  'Return ONLY the tidied text. No explanation, no quotes, no markdown fence.',
].join(' ');

/** Shipping relay audio-only rules, verbatim. */
export const AUDIO_ONLY_RULES = [
  'THE AUDIO IS THE ONLY SOURCE OF CONTENT.',
  'The task sentence in this system message is an instruction to you, not something the user said. Never copy it, paraphrase it, or return it as the answer.',
  'If the audio contains no intelligible speech, return an empty string. Do not fill silence with anything.',
  'Do not infer, complete or invent words that are not audible. Return only the spoken words, tidied.',
].join(' ');

/** Shipping relay task sentence, verbatim (system turn, never beside the audio). */
export const RELAY_TASK = '把这段录音整理成要发出去的文字，只输出整理后的文字。';

/** Shipping relay context header, verbatim. */
export const CONTEXT_HEADER = '以下是当前 Claude Code 会话的上下文（用户看得见的内容，最新在后）。';

/** The two frozen arms this task runs (PREREG §2). */
export const DEFAULT_ARMS = ['no-context', 'oracle-hotwords'];

/** Arm -> frozen context pack. `no-context` carries no pack (empty hotword list). */
export const ARM_DEFS = {
  'no-context': { tier: 'no-context', file: 'contexts/no-context.json' },
  'oracle-hotwords': { tier: 'oracle-hotwords', file: 'contexts/oracle-hotwords.json' },
  'project-index-hotwords': { tier: 'project-index-hotwords', file: 'contexts/project-index-hotwords.json' },
};

/** The system turn for one request: relay instruction + rules + task + ASR language, then hotwords. */
export function systemPromptFor(hotwords = []) {
  const base = [RELAY_SYSTEM, AUDIO_ONLY_RULES, RELAY_TASK, ASR_DIRECTIVE].join(' ');
  if (hotwords.length === 0) return base;
  return `${base}\n${CONTEXT_HEADER}\n热词：${hotwords.join('、')}`;
}

/** Load and shape-check one frozen context pack. Fail-closed on a missing or malformed pack. */
export function loadContextPack(dataRoot, tier) {
  const def = ARM_DEFS[tier];
  if (!def) throw new Error(`unknown arm/tier ${tier}`);
  const path = `${dataRoot}/${def.file}`;
  let pack;
  try {
    pack = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`context pack ${path} is unreadable: ${error.message}`);
  }
  if (pack?.tier !== tier) throw new Error(`context pack ${path} has tier ${pack?.tier}, expected ${tier}`);
  if (!Array.isArray(pack.hotwords) || pack.hotwords.some((w) => typeof w !== 'string' || w.length === 0)) {
    throw new Error(`context pack ${path} has no valid hotwords array`);
  }
  return { tier, path, hotwords: pack.hotwords };
}

/**
 * The OpenAI-compatible chat body. The user turn is AUDIO ONLY: one `input_audio` part whose
 * `data` is base64. llama.cpp's server replaces it with its media marker; no text part is added,
 * which is exactly the placement the relay experiment measured.
 */
export function buildChatBody({ systemText, audioBase64, format = 'wav', maxTokens = 2048 }) {
  return {
    temperature: 0,
    top_k: 1,
    max_tokens: maxTokens,
    stream: false,
    messages: [
      { role: 'system', content: systemText },
      {
        role: 'user',
        content: [{ type: 'input_audio', input_audio: { data: audioBase64, format } }],
      },
    ],
  };
}
