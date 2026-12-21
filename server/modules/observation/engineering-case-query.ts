/**
 * Engineering case READ-ONLY QUERY (GOAL-073 / AC-556): exact/prefix/substring text plus
 * kind/status/task/goal/commit/source-revision/source filters over the case index. Every hit
 * carries the stored `sourceRefs`, `evidenceRefs` and the CURRENT source availability; the
 * function receives already-read rows plus the addresses whose last read succeeded (cursors),
 * writes nothing, and returns fresh objects.
 *
 * FAIL-CLOSED: `verification: 'verified'` requires a `verified` case, an evidence ref, and every
 * source currently `available`. An `unknown`/`stale` case, a source without a successful read,
 * or a `read-error`/missing source yields `unverified` + a reason — a query can never
 * manufacture a verified conclusion from an unreadable source.
 *
 * STABLE ORDERING: score (desc), then verified before unverified, then `caseKey` (asc), so the
 * order never depends on the order the rows were handed in. NO EMBEDDINGS: matching is
 * deterministic string comparison over the bounded summary, reproducible from a committed
 * fixture with no model or vector index.
 */
import { AppError } from '@/shared/utils.js';

import { normalizeEngineeringCaseQueryText } from './engineering-case-query-normalize.js';
import {
  ENGINEERING_CASE_KINDS, ENGINEERING_CASE_STATES,
  type EngineeringCase, type EngineeringCaseEvidenceRef, type EngineeringCaseKind,
  type EngineeringCaseSourceKind, type EngineeringCaseSourceRef, type EngineeringCaseState,
  type EngineeringCaseSummary,
} from './core/index.js';

/** The three deterministic text modes; there is no fuzzy/embedding mode by design. */
export const ENGINEERING_CASE_QUERY_MODES = ['exact', 'prefix', 'substring'] as const;
export type EngineeringCaseQueryMode = (typeof ENGINEERING_CASE_QUERY_MODES)[number];

/** A query is a conjunction of the filters it sets plus the optional text reading. */
export type EngineeringCaseQuery = {
  text?: string;
  mode?: EngineeringCaseQueryMode;
  kind?: EngineeringCaseKind;
  status?: EngineeringCaseState;
  /** A Quay task id, matched against task sources/evidence, `summary.taskId` or a summary value. */
  task?: string;
  /** A goal id, matched against goal sources/evidence, `summary.goalId`/`summary.goalAc` or a value. */
  goal?: string;
  /** A commit prefix, matched against commit sources/evidence and summary values. */
  commit?: string;
  sourceRevision?: string;
  sourceKind?: EngineeringCaseSourceKind;
  /** An exact `kind:ref` source address. */
  source?: string;
  limit?: number;
};

/** Whether a case's sources are readable RIGHT NOW, from the caller's cursor knowledge. */
export type EngineeringCaseSourceAvailability = 'available' | 'missing' | 'unknown';

/** One source address with its current availability, carried on every hit. */
export type EngineeringCaseSourceReading = {
  kind: EngineeringCaseSourceKind;
  ref: string;
  address: string;
  availability: EngineeringCaseSourceAvailability;
};

export type EngineeringCaseQueryVerification = 'verified' | 'unverified';

/** One result: the stored projection plus the query's own score/ordering/provenance readings. */
export type EngineeringCaseQueryHit = {
  caseKey: string;
  kind: EngineeringCaseKind;
  title: string;
  state: EngineeringCaseState;
  score: number;
  matchedFields: string[];
  summary: EngineeringCaseSummary;
  sourceRefs: EngineeringCaseSourceRef[];
  evidenceRefs: EngineeringCaseEvidenceRef[];
  observedAt: number;
  sourceAvailability: EngineeringCaseSourceReading[];
  verification: EngineeringCaseQueryVerification;
  verificationReason: string | null;
};

/** What the caller knows about source reads: the addresses whose last read succeeded. */
export type EngineeringCaseQueryContext = { availableSources?: readonly string[] };

type StringField = { path: string; value: string };

function invalid(message: string): AppError {
  return new AppError(message, { code: 'INVALID_ENGINEERING_CASE_QUERY', statusCode: 400 });
}

/** Every string leaf of a (bounded) summary, with a dotted path for `matchedFields`. */
function collectStrings(value: unknown, prefix: string, out: StringField[] = []): StringField[] {
  if (typeof value === 'string') {
    out.push({ path: prefix === '' ? 'summary' : `summary.${prefix}`, value });
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${prefix}[${index}]`, out));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) collectStrings(entry, prefix === '' ? key : `${prefix}.${key}`, out);
  }
  return out;
}

function addressOf(ref: { kind: string; ref: string }): string {
  return `${ref.kind}:${ref.ref}`;
}

/** 0 = no match; exact 3, prefix 2, substring 1 (case-insensitive, deterministic). */
function textWeight(haystack: string, needle: string, mode: EngineeringCaseQueryMode): number {
  const hay = normalizeEngineeringCaseQueryText(haystack);
  const term = normalizeEngineeringCaseQueryText(needle);
  if (mode === 'exact') return hay === term ? 3 : 0;
  if (mode === 'prefix') return hay.startsWith(term) ? 2 : 0;
  return hay.includes(term) ? 1 : 0;
}

/** The structured filter arms; kind-aware matching lets a goal reverse-look source/evidence. */
function matchesFilters(entry: EngineeringCase, query: EngineeringCaseQuery): string[] {
  const matched: string[] = [];
  const strings = collectStrings(entry.summary, '');
  const equalValue = (needle: string): string | null => {
    const found = strings.find((field) => normalizeEngineeringCaseQueryText(field.value) === normalizeEngineeringCaseQueryText(needle));
    return found === undefined ? null : found.path;
  };
  type Address = { kind: string; ref: string };
  const hasRef = (refs: readonly Address[], kind: string, wanted: string, prefixOnly: boolean): boolean => refs.some(
    (ref) => ref.kind === kind && (prefixOnly
      ? normalizeEngineeringCaseQueryText(ref.ref).startsWith(normalizeEngineeringCaseQueryText(wanted))
      : normalizeEngineeringCaseQueryText(ref.ref) === normalizeEngineeringCaseQueryText(wanted)),
  );
  const arm = (ok: boolean, field: string): boolean => {
    if (!ok) return false;
    matched.push(field);
    return true;
  };

  if (query.kind !== undefined && !arm(entry.kind === query.kind, 'kind')) return [];
  if (query.status !== undefined && !arm(entry.state === query.status, 'status')) return [];
  if (query.sourceRevision !== undefined && !arm(entry.sourceRevision === query.sourceRevision, 'sourceRevision')) return [];
  if (query.sourceKind !== undefined && !arm(entry.sourceRefs.some((source) => source.kind === query.sourceKind), 'sourceKind')) return [];
  if (query.source !== undefined && !arm(entry.sourceRefs.some((source) => normalizeEngineeringCaseQueryText(addressOf(source)) === normalizeEngineeringCaseQueryText(query.source ?? '')), 'source')) return [];
  // task/goal: source ref, evidence ref, or a summary value (e.g. `summary.goalId`/`summary.goalAc`).
  for (const [key, sourceKind, evidenceKind] of [['task', 'quay-task', 'task'], ['goal', 'goal', 'goal']] as const) {
    const wanted = query[key];
    if (wanted === undefined) continue;
    const field = equalValue(wanted);
    const onEvidence = hasRef(entry.evidenceRefs, evidenceKind, wanted, false);
    if (!hasRef(entry.sourceRefs, sourceKind, wanted, false) && !onEvidence && field === null) return [];
    matched.push(field ?? (onEvidence ? `evidenceRef.${evidenceKind}` : `sourceRef.${sourceKind}`));
  }
  if (query.commit !== undefined) {
    // Commits are long hashes: a prefix is the honest reading (a summary may hold an abbreviated one).
    const commit = query.commit;
    const field = strings.find((reading) => normalizeEngineeringCaseQueryText(reading.value).startsWith(normalizeEngineeringCaseQueryText(commit)));
    const onEvidence = hasRef(entry.evidenceRefs, 'commit', commit, true);
    if (!hasRef(entry.sourceRefs, 'commit', commit, true) && !onEvidence && field === undefined) return [];
    matched.push(field?.path ?? (onEvidence ? 'evidenceRef.commit' : 'sourceRef.commit'));
  }
  return matched;
}

/** The text reading over the title and every structured summary string; 0 when nothing matches. */
function matchesText(entry: EngineeringCase, text: string, mode: EngineeringCaseQueryMode, matched: string[]): number {
  const title = textWeight(entry.title, text, mode);
  if (title > 0) matched.push('title');
  let score = title * 2;
  for (const field of collectStrings(entry.summary, '')) {
    const weight = textWeight(field.value, text, mode);
    if (weight === 0) continue;
    score += weight;
    matched.push(field.path);
  }
  return score;
}

/**
 * Availability is derived from the CURRENT state and the caller's read-success addresses:
 * a stale case lost its source (missing), an unknown case could not read it, and a case whose
 * source has no successful read on record is unknown — never silently "available".
 */
function deriveAvailability(entry: EngineeringCase, available: ReadonlySet<string>): EngineeringCaseSourceReading[] {
  return entry.sourceRefs.map((source) => {
    const address = addressOf(source);
    let availability: EngineeringCaseSourceAvailability = 'unknown';
    if (entry.state === 'stale') availability = 'missing';
    else if (entry.state === 'unknown') availability = 'unknown';
    else if (available.has(address)) availability = 'available';
    return { kind: source.kind, ref: source.ref, address, availability };
  });
}

function verify(entry: EngineeringCase, availability: EngineeringCaseSourceReading[]): Pick<EngineeringCaseQueryHit, 'verification' | 'verificationReason'> {
  if (entry.state !== 'verified') {
    return { verification: 'unverified', verificationReason: `case state is ${entry.state}${entry.reason === null ? '' : `: ${entry.reason}`}` };
  }
  if (entry.evidenceRefs.length === 0) return { verification: 'unverified', verificationReason: 'a verified case must carry at least one evidence ref' };
  const unavailable = availability.find((source) => source.availability !== 'available');
  if (unavailable !== undefined) {
    return { verification: 'unverified', verificationReason: `source ${unavailable.address} is ${unavailable.availability}` };
  }
  return { verification: 'verified', verificationReason: null };
}

function stateRank(state: EngineeringCaseState): number {
  const order: readonly EngineeringCaseState[] = ['verified', 'candidate', 'superseded', 'stale', 'unknown'];
  return order.indexOf(state);
}

function compareHits(left: EngineeringCaseQueryHit, right: EngineeringCaseQueryHit): number {
  if (left.score !== right.score) return right.score - left.score;
  if (left.verification !== right.verification) return left.verification === 'verified' ? -1 : 1;
  const rank = stateRank(left.state) - stateRank(right.state);
  if (rank !== 0) return rank;
  return left.caseKey.localeCompare(right.caseKey);
}

/**
 * Runs one read-only query over already-read rows. Pure: `cases` is not touched, and the
 * returned hits are fresh objects.
 */
export function queryEngineeringCases(
  cases: readonly EngineeringCase[],
  query: EngineeringCaseQuery = {},
  context: EngineeringCaseQueryContext = {},
): EngineeringCaseQueryHit[] {
  const mode = query.mode ?? 'substring';
  if (!ENGINEERING_CASE_QUERY_MODES.includes(mode)) throw invalid(`\`mode\` must be one of ${ENGINEERING_CASE_QUERY_MODES.join(', ')}`);
  if (query.kind !== undefined && !ENGINEERING_CASE_KINDS.includes(query.kind)) throw invalid(`\`kind\` must be one of ${ENGINEERING_CASE_KINDS.join(', ')}`);
  if (query.status !== undefined && !ENGINEERING_CASE_STATES.includes(query.status)) throw invalid(`\`status\` must be one of ${ENGINEERING_CASE_STATES.join(', ')}`);
  if (query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit <= 0)) throw invalid('`limit` must be a positive integer');

  const text = normalizeEngineeringCaseQueryText(query.text ?? '');
  const hasFilters = query.kind !== undefined || query.status !== undefined || query.sourceRevision !== undefined
    || query.sourceKind !== undefined || query.source !== undefined || query.task !== undefined
    || query.goal !== undefined || query.commit !== undefined;
  const available = new Set(context.availableSources ?? []);
  const hits: EngineeringCaseQueryHit[] = [];
  for (const entry of cases) {
    const filterFields = matchesFilters(entry, query);
    if (hasFilters && filterFields.length === 0) continue;
    const textFields: string[] = [];
    const textScore = text === '' ? 0 : matchesText(entry, text, mode, textFields);
    if (text !== '' && textScore === 0) continue;
    const availability = deriveAvailability(entry, available);
    const verification = verify(entry, availability);
    const matchedFields = [...new Set([...filterFields, ...textFields])].sort();
    hits.push({
      caseKey: entry.caseKey, kind: entry.kind, title: entry.title, state: entry.state,
      score: filterFields.length * 5 + textScore, matchedFields, summary: entry.summary,
      sourceRefs: entry.sourceRefs, evidenceRefs: entry.evidenceRefs, observedAt: entry.observedAt,
      sourceAvailability: availability, verification: verification.verification,
      verificationReason: verification.verificationReason,
    });
  }
  hits.sort(compareHits);
  return query.limit === undefined ? hits : hits.slice(0, query.limit);
}
