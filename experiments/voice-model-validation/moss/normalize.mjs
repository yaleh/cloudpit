/**
 * Output normalization for the MOSS-Transcribe-Diarize harness.
 *
 * MOSS-Transcribe-Diarize emits diarized transcriptions by default: a timestamp range and a
 * speaker label in front of every segment, e.g.
 *
 *   [00:00:00.000 - 00:00:02.400] [S01] 你好，今天聊一下 fan-in。
 *   [00:00:02.400 - 00:00:05.100] [S02] 好的，quay 的那个 task 我看过了。
 *
 * The scoring task consumes clean text, so this module keeps both readings:
 *  - `rawText`        — the model's answer with only outer whitespace trimmed (audit trail);
 *  - `normalizedText` — the same text after timestamps, speaker labels and repeated whitespace
 *                       are removed. Body text and identifiers are preserved verbatim; this module
 *                       never does CER/WER-style punctuation rewriting (the scoring task owns it).
 *
 * `normalizedText` is guaranteed not to match `[S0N]` or a timestamp range; `run.mjs` re-asserts
 * that on every row it writes (fail-closed), and `run.test.mjs` pins the stripping rules.
 */

/** Clock stamp: 00:12, 00:12.345, 00:00:12.345, and whole/decimal seconds (12.3, 12.3s). */
const STAMP = String.raw`(?:\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?|\d+(?:\.\d+)?s?)`;

/** `[00:00:00.000 - 00:00:02.400]`, `[0.00 - 2.40]`, `[00:00:01 ~ 00:00:02]`, `[.. to ..]`. */
const BRACKET_RANGE = new RegExp(String.raw`\[\s*${STAMP}\s*(?:-|–|—|~|to|至)\s*${STAMP}\s*\]`, 'gi');

/** `[00:00:02.400]` — a lone bracketed timestamp. */
const BRACKET_STAMP = new RegExp(String.raw`\[\s*${STAMP}\s*\]`, 'gi');

/** `(00:00:02.400)` — a lone parenthesised timestamp. */
const PAREN_STAMP = new RegExp(String.raw`\(\s*${STAMP}\s*\)`, 'gi');

/** SRT timecode cue: `00:00:00,000 --> 00:00:02,400`. */
const SRT_CUE = /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/g;

/** Diarization speaker label: `[S01]`, `[S1]`, `[S 01]`. */
const SPEAKER_LABEL = /\[\s*S\s*\d+\s*\]/gi;

/** Line-leading speaker tag: `S01:`, `Speaker 1:`, `说话人 1：`. */
const SPEAKER_PREFIX = /(^|\n)\s*(?:S\s*\d+|Speaker\s*\d+|说话人\s*\d+)\s*[:：]\s*/gi;

/** True when a string carries no letters or digits (empty, whitespace, or punctuation only). */
export function isEmptyAnswer(text) {
  return !/[\p{L}\p{N}]/u.test(String(text ?? ''));
}

/** Remove timestamps, speaker labels and repeated whitespace; keep the spoken body verbatim. */
export function stripDiarization(text) {
  let out = String(text ?? '');
  out = out.replace(SRT_CUE, ' ');
  out = out.replace(BRACKET_RANGE, ' ');
  out = out.replace(BRACKET_STAMP, ' ');
  out = out.replace(PAREN_STAMP, ' ');
  out = out.replace(SPEAKER_LABEL, ' ');
  out = out.replace(SPEAKER_PREFIX, '$1');
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

/** Detection copies: stateless (no `g` flag) so repeated calls cannot leak `lastIndex`. */
const SPEAKER_LABEL_ONLY = /\[\s*S\s*\d+\s*\]/i;
const BRACKET_RANGE_ONLY = new RegExp(String.raw`\[\s*${STAMP}\s*(?:-|–|—|~|to|至)\s*${STAMP}\s*\]`, 'i');
const BRACKET_STAMP_ONLY = new RegExp(String.raw`\[\s*${STAMP}\s*\]`);
const SRT_CUE_ONLY = /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/;

/** True when the text still contains a speaker label or a timestamp cue. */
export function hasDiarizationArtifacts(text) {
  const value = String(text ?? '');
  if (SPEAKER_LABEL_ONLY.test(value)) return true;
  if (BRACKET_RANGE_ONLY.test(value)) return true;
  if (BRACKET_STAMP_ONLY.test(value)) return true;
  if (SRT_CUE_ONLY.test(value)) return true;
  return false;
}

/** Full normalization: keep the raw answer, return the de-diarized body and emptiness flag. */
export function normalizeOutput(raw) {
  const rawText = String(raw ?? '').trim();
  const normalizedText = stripDiarization(rawText);
  return { rawText, normalizedText, empty: isEmptyAnswer(normalizedText) };
}
