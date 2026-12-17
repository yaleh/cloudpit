/**
 * Output parsing and echo detection for Qwen3-ASR (PREREG §3).
 *
 * Raw model output carries a language marker before the transcript, e.g.
 *   `<|zh|>你好。`
 *   `language Chinese<asr_text>你好。`
 * `parseAsrOutput` is the local equivalent of `qwen_asr.parse_asr_output`: it returns the
 * detected language and the transcript, with the marker removed. Plain text passes through
 * unchanged so a runtime that already stripped the marker is not mangled.
 *
 * Empty/whitespace/punctuation-only output is NOT silence-as-success: it becomes the
 * explicit `NO_SPEECH` reading (PREREG §3 harmful-error axis; Plan step 4).
 */

export const NO_SPEECH = 'NO_SPEECH';

const LANGUAGE_TAG = /^\s*<\|([A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?)\|>\s*/;
const LANGUAGE_WORD = /^\s*(?:language|Language|LANGUAGE|lang)\s*[:：]?\s*([A-Za-z][A-Za-z_-]{1,30}?)\s*(?=<asr_text>|[:：\n]|$)/;
const TRAILING_SPECIAL = /(?:<\|endoftext\|>|<\|im_end\|>|<\/asr_text>)\s*$/g;

function cleanText(text) {
  let out = String(text ?? '').replace(TRAILING_SPECIAL, '');
  out = out.replace(/[ \t\r\f\v]+/g, ' ').replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

function normalizeLanguage(value) {
  if (typeof value !== 'string') return null;
  const token = value.trim();
  if (!token) return null;
  return token.length <= 3 ? token.toLowerCase() : token;
}

function stripLanguageMarker(text) {
  let rest = String(text ?? '');
  let language = null;

  const tag = rest.match(LANGUAGE_TAG);
  if (tag) {
    language = normalizeLanguage(tag[1]);
    rest = rest.slice(tag[0].length);
  } else {
    const word = rest.match(LANGUAGE_WORD);
    if (word) {
      language = normalizeLanguage(word[1]);
      rest = rest.slice(word[0].length);
    }
  }
  return { language, rest };
}

export function parseAsrOutput(raw) {
  const source = typeof raw === 'string' ? raw : '';
  const markerIndex = source.indexOf('<asr_text>');
  if (markerIndex >= 0) {
    const head = source.slice(0, markerIndex);
    const body = source.slice(markerIndex + '<asr_text>'.length);
    const { language } = stripLanguageMarker(head);
    return { language, text: cleanText(body) };
  }
  const { language, rest } = stripLanguageMarker(source);
  return { language, text: cleanText(rest) };
}

/** True when the transcript carries no lexical content (only whitespace / punctuation / symbols). */
export function isEmptyTranscript(text) {
  const stripped = String(text ?? '').replace(/[\p{P}\p{S}\s]/gu, '');
  return stripped.length === 0;
}

/** Map a raw model output to the record's reading: empty output is `NO_SPEECH`, not success. */
export function classifyTranscript(rawOutput) {
  const { text } = parseAsrOutput(rawOutput);
  if (isEmptyTranscript(text)) return { text: NO_SPEECH, emptyOutput: true, rawText: text };
  return { text, emptyOutput: false, rawText: text };
}

const norm = (value) => String(value ?? '').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');

/**
 * Context echo: the output repeating the system instruction or the system hotword list
 * (PREREG §3 "上下文回声"). A single hotword hit is a legitimate identifier match, so echo
 * needs at least three hotwords, or two in the system's order. `instructionEcho` is reported
 * separately because a repeated instruction is unambiguously echo, never a correct hit.
 */
export function detectContextEcho(text, { hotwords = [], instruction = '' } = {}) {
  const haystack = norm(text);
  if (!haystack) return { echo: false, instructionEcho: false, echoedHotwords: [] };

  const instructionEcho = norm(instruction).length >= 10 && haystack.includes(norm(instruction));

  const echoedHotwords = [];
  let lastIndex = -1;
  let run = 0;
  let maxRun = 0;
  for (const word of hotwords) {
    const needle = norm(word);
    if (!needle) continue;
    const at = haystack.indexOf(needle);
    if (at < 0) continue;
    echoedHotwords.push(word);
    if (at > lastIndex) {
      run += 1;
      maxRun = Math.max(maxRun, run);
      lastIndex = at;
    } else {
      run = 0;
    }
  }
  const echo = instructionEcho || echoedHotwords.length >= 3 || maxRun >= 2;
  return { echo, instructionEcho, echoedHotwords };
}
