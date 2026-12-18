/**
 * Normalisation shared by the voice-model-validation scorer.
 *
 * PREREG §3 fixes the normal form: full/half width, whitespace, Chinese and Latin punctuation,
 * and numeral spelling are unified BEFORE any distance is computed. Everything here is exported
 * so the tests can pin each axis separately, and so the report can say which normal form it used.
 *
 * The character-distance primitive is borrowed, not invented: `editDistance` comes from
 * `scripts/voice-phase0-report.mjs` (the phase-0 voice reading), and identifier survival comes
 * from the shipped `src/shared/identifierFidelity.ts`. This file only supplies the normal form
 * those two are applied to.
 */

const HALF_WIDTH_ALIASES = new Map([
  ['\u3000', ' '],
  ['，', ','],
  ['。', '.'],
  ['、', ','],
  ['；', ';'],
  ['：', ':'],
  ['？', '?'],
  ['！', '!'],
  ['（', '('],
  ['）', ')'],
  ['【', '['],
  ['】', ']'],
  ['《', '<'],
  ['》', '>'],
  ['「', '"'],
  ['」', '"'],
  ['『', '"'],
  ['』', '"'],
  ['“', '"'],
  ['”', '"'],
  ['‘', "'"],
  ['’', "'"],
  ['—', '-'],
  ['–', '-'],
  ['～', '~'],
  ['…', '...'],
  ['·', '.'],
]);

const HAN_DIGITS = new Map([
  ['零', 0],
  ['〇', 0],
  ['一', 1],
  ['二', 2],
  ['两', 2],
  ['三', 3],
  ['四', 4],
  ['五', 5],
  ['六', 6],
  ['七', 7],
  ['八', 8],
  ['九', 9],
]);

const HAN_UNITS = new Map([
  ['十', 10],
  ['百', 100],
  ['千', 1000],
]);

const HAN_RUN = /[零〇一二三四五六七八九十百千万亿两]+/g;
const HAN_UNIT_MARK = /[十百千万亿]/;

/** Negation markers whose loss PREREG counts as a harmful error. */
export const NEGATIONS = ['不', '没', '无', '别', '勿', '非', '未', '莫', '否'];

/** Full-width -> half-width, whitespace-preserving. NFKC handles width; the CJK marks do not fold. */
export function toHalfWidth(text) {
  return String(text)
    .normalize('NFKC')
    .replace(/[\u3000-\u303f\uff00-\uffef]/g, (ch) => HALF_WIDTH_ALIASES.get(ch) ?? ch);
}

/** Replace the CJK punctuation marks NFKC leaves alone with their half-width equivalents. */
export function normalizePunctuation(text) {
  return String(text).replace(/[\u3000-\u303f\uff00-\uffef]/g, (ch) => HALF_WIDTH_ALIASES.get(ch) ?? ch);
}

/**
 * One run of Han numerals -> its Arabic spelling.
 *
 * A run with a unit mark (十百千万亿) is parsed positionally: `十五` -> 15, `一百二十三` -> 123,
 * `两万` -> 20000. A run of digits with no unit (`二零二六`) is read digit-by-digit -> 2026.
 * PREREG only asks that `十五秒` and `15秒` compare equal; this is that transform.
 */
export function hanNumeralToArabic(run) {
  const text = String(run);
  if (!HAN_UNIT_MARK.test(text)) {
    return Number([...text].map((ch) => HAN_DIGITS.get(ch) ?? 0).join('') || '0');
  }
  let total = 0;
  let section = 0;
  let number = 0;
  for (const ch of text) {
    if (HAN_DIGITS.has(ch)) {
      number = HAN_DIGITS.get(ch);
    } else if (HAN_UNITS.has(ch)) {
      const unit = HAN_UNITS.get(ch);
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
    } else if (ch === '万') {
      section = (section + number) * 10000;
      total += section;
      section = 0;
      number = 0;
    } else if (ch === '亿') {
      total = (total + section + number) * 100000000;
      section = 0;
      number = 0;
    }
  }
  return total + section + number;
}

/** Unify Han/Arabic numerals and thousands separators before distances are measured. */
export function normalizeNumberForms(text) {
  return String(text)
    .replace(HAN_RUN, (run) => (/[十百千万亿]/.test(run) || run.length >= 2 ? String(hanNumeralToArabic(run)) : run))
    .replace(/(?<=\d)[,_](?=\d{3}(?:\D|$))/g, '');
}

/** The one normal form the scorer and the report both name. */
export function normalizeText(text) {
  return normalizeNumberForms(normalizePunctuation(toHalfWidth(text))).replace(/\s+/g, ' ').trim();
}

/** CER units: one unit per character, punctuation and whitespace removed (PREREG §3). */
export function cerUnits(text) {
  return [...normalizeText(text).replace(/[\p{P}\s]/gu, '')];
}

/**
 * WER units: Latin/digit runs are one word; each Han character is one token. Mixed text therefore
 * yields both English words and Han characters, which is what PREREG's "英文 WER 按词" needs
 * without inventing word segmentation for Chinese.
 */
export function wordUnits(text) {
  const spaced = normalizeText(text).replace(/\p{P}/gu, ' ');
  const units = [];
  for (const chunk of spaced.split(/\s+/)) {
    if (chunk === '') continue;
    const tokens = chunk.match(/[A-Za-z]+(?:'[A-Za-z]+)?|\d+(?:\.\d+)?|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/gu);
    if (tokens) units.push(...tokens);
  }
  return units;
}

/** The numerals a reference carried, in normal form, so a lost number can be counted. */
export function numbersIn(text) {
  return normalizeText(text).match(/\d+(?:\.\d+)?/g) ?? [];
}

/** Whether the normal form still carries a negation marker. */
export function hasNegation(text) {
  const normal = normalizeText(text);
  return NEGATIONS.some((marker) => normal.includes(marker));
}

/** Case-insensitive, punctuation- and whitespace-free form used for hotword echo matching. */
export function loose(text) {
  return normalizeText(text).toLowerCase().replace(/[\s\p{P}]/gu, '');
}

/** Nearest-rank percentile over an ascending numeric array; null for an empty array. */
export function percentile(ascending, q) {
  if (!ascending.length) return null;
  const index = Math.min(ascending.length - 1, Math.max(0, Math.ceil(q * ascending.length) - 1));
  return ascending[index];
}
