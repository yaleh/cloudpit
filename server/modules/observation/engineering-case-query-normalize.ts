/**
 * Engineering case QUERY comparison form (GOAL-073 CJK retrieval gap).
 *
 * Every text/filter comparison in `engineering-case-query.ts` runs BOTH sides through this one
 * function, so a query and a stored reading that differ only in presentation still meet:
 *
 *   · NFKC folds full-width Latin (`Ｃａｓｅ` → `Case`) and full-width punctuation (`：` → `:`);
 *   · dash variants (`‐‑‒–—―−﹣－`) fold to `-`, since Chinese titles mix ASCII and CJK dashes;
 *   · C0/C1 controls become a separator and invisible format characters are dropped;
 *   · any run of whitespace collapses to one space (doubled spaces, ideographic/tab/newline);
 *   · case folds last, so mixed-case ASCII reads the same.
 *
 * The STORE never calls this: case keys and fingerprints are derived from the raw source bytes
 * (`core/engineering-case.ts`, `engineering-case-adapters.ts`), so normalization can only widen
 * query matching — it can never merge two sources, move a `caseKey` or rewrite a fingerprint.
 */
const DASH_VARIANTS = /[\u2010-\u2015\u2043\u2212\uFE58\uFE63\uFF0D]/g;
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/g;
const INVISIBLE_FORMAT = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/** The single comparison form: normalized, whitespace-collapsed, trimmed and case-folded. */
export function normalizeEngineeringCaseQueryText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(DASH_VARIANTS, '-')
    .replace(INVISIBLE_FORMAT, '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
