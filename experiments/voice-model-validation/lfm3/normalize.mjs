/**
 * Output normalization for the LFM3 harness.
 *
 * Two readings are kept apart on purpose:
 *  - `rawText`  — the model's answer with only think/speech tokens and wrappers removed;
 *  - `text`     — the same text after NFKC, whitespace and punctuation normalization.
 *
 * The downstream scoring task owns CER/WER normalization (PREREG §3). This module's `text` is the
 * harness-level tidying the task Plan asks for, so a reader can compare models without every
 * punctuation variant counting as a different string. `rawText` stays available for audits.
 */

const SPECIAL_TOKEN = /<\|[a-z0-9_\-/:. ]+\|>/gi;
const THINK_BLOCKS = [
  /<\|channel>thought[\s\S]*?<channel\|>/gi,
  /<think\b[^>]*>[\s\S]*?<\/think>/gi,
  /<\|think(?:ing)?\|>[\s\S]*?<\|\/think(?:ing)?\|>/gi,
  /<\|reasoning\|>[\s\S]*?<\|\/reasoning\|>/gi,
];

/** Remove reasoning blocks; the model is a non-reasoning build, but a template can still emit them. */
export function stripThink(text) {
  let out = String(text ?? '');
  for (const pattern of THINK_BLOCKS) out = out.replace(pattern, '');
  return out;
}

/** Remove chat/speech control tokens such as `<|speech_start|>` or `<|im_end|>`. */
export function stripSpecialTokens(text) {
  return String(text ?? '').replace(SPECIAL_TOKEN, '');
}

/** Remove a markdown fence, matching surrounding quotes, and a leading `Transcript:` label. */
export function stripWrapper(text) {
  let out = String(text ?? '').trim();
  const fence = out.match(/^```[a-z0-9_-]*\s*\n?([\s\S]*?)\n?```$/i);
  if (fence) out = fence[1].trim();
  const pairs = [['"', '"'], ["'", "'"], ['“', '”'], ['「', '」'], ['『', '』']];
  for (const [open, close] of pairs) {
    if (out.length >= 2 && out.startsWith(open) && out.endsWith(close)) {
      out = out.slice(open.length, out.length - close.length).trim();
      break;
    }
  }
  out = out.replace(/^(?:transcript|transcription|text|转写|整理后(?:的)?文字)\s*[:：]\s*/i, '');
  return out.trim();
}

/** NFKC + punctuation/space normalization. Full-width CJK punctuation becomes ASCII. */
export function normalizePunctuation(text) {
  let out = String(text ?? '').normalize('NFKC');
  out = out.replace(/[\u200b-\u200d\ufeff]/g, '');
  out = out.replace(/[“”„‟]/g, '"').replace(/[‘’‚‛]/g, "'");
  const map = {
    '，': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ':',
    '（': '(', '）': ')', '【': '[', '】': ']', '、': ',',
    '「': '"', '」': '"', '『': '"', '』': '"', '《': '"', '》': '"',
    '—': '-', '–': '-', '…': '...',
  };
  out = out.replace(/[，。！？；：（）【】、「」『』《》—–…]/g, (ch) => map[ch] ?? ch);
  out = out.replace(/\s+/g, ' ').trim();
  // A space between two CJK characters is a formatting artifact, not a word boundary.
  let previous;
  do {
    previous = out;
    out = out.replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '');
  } while (out !== previous);
  // Drop spaces around ASCII punctuation so `你好 , 世界` reads `你好,世界`.
  out = out.replace(/\s+([,.;:!?)\]])/g, '$1').replace(/([(\[])\s+/g, '$1');
  return out.trim();
}

/** True when the answer carries no letters or digits (empty, whitespace, or punctuation only). */
export function isEmptyAnswer(text) {
  return !/[\p{L}\p{N}]/u.test(String(text ?? ''));
}

/** Full normalization: tokens/think/wrapper stripped first, then punctuation/space normalized. */
export function normalizeOutput(raw) {
  const rawText = stripWrapper(stripSpecialTokens(stripThink(raw)));
  const text = normalizePunctuation(rawText);
  return { rawText, text, empty: isEmptyAnswer(text) };
}
