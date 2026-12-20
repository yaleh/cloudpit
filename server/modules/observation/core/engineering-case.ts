/**
 * Engineering case index — the frozen CASE CONTRACT (GOAL-073 / AC-554).
 *
 * A case is a small structured PROJECTION of engineering work: a stable identity, one of five
 * lifecycle states, a bounded structured summary, and source/evidence REFERENCES. It is not a
 * second transcript, a `knowledge_facts` replacement, a Quay task-graph copy or a GOAL-061 report
 * replacement. This module enforces that rather than documenting it:
 *
 *   · identity is the case kind plus its sorted source ADDRESSES — re-summarizing or re-observing
 *     keeps the same `caseKey`; a different source is a different case;
 *   · `verified` is the only state that requires evidence refs; `stale`/`unknown` must say why;
 *     `superseded` must name the replacing case;
 *   · storage is an explicit WHITELIST, so an extra draft property is never copied;
 *   · summary strings/document are bounded and transcript-shaped fields are rejected.
 *
 * OWNER PLACEMENT: `modules/observation/core`, an existing registered directory reached through
 * the module barrels only. `scripts/verify-engineering-case-placement.mjs --check` freezes that.
 */
import { createHash } from 'node:crypto';

import { AppError, isRecord } from '@/shared/utils.js';

/** The three case shapes GOAL-073 indexes. */
export const ENGINEERING_CASE_KINDS = ['verified_solution', 'failed_experiment', 'engineering_decision'] as const;
export type EngineeringCaseKind = (typeof ENGINEERING_CASE_KINDS)[number];

/** The five lifecycle readings; only `verified` asserts a CURRENT conclusion. */
export const ENGINEERING_CASE_STATES = ['verified', 'candidate', 'superseded', 'stale', 'unknown'] as const;
export type EngineeringCaseState = (typeof ENGINEERING_CASE_STATES)[number];

/** One summary string may not exceed this — longer text is a transcript/blob, not a reading. */
export const ENGINEERING_CASE_SUMMARY_MAX_CHARS = 500;
export const ENGINEERING_CASE_SUMMARY_MAX_JSON_CHARS = 4_000; // the whole summary, likewise bounded

/** The source ledgers a case may point at; the case stores the address, never the payload. */
export const ENGINEERING_CASE_SOURCE_KINDS = [
  'observation', 'context-event', 'knowledge-fact', 'quay-task', 'goal', 'commit', 'evidence', 'transcript', 'test',
] as const;
export type EngineeringCaseSourceKind = (typeof ENGINEERING_CASE_SOURCE_KINDS)[number];

const EVIDENCE_REF_KINDS = ['task', 'goal', 'commit', 'test', 'evidence', 'observation'] as const;
export type EngineeringCaseEvidenceKind = (typeof EVIDENCE_REF_KINDS)[number];

/** One source address; `ref` is a bounded single-line address, never a payload. */
export type EngineeringCaseSourceRef = { kind: EngineeringCaseSourceKind; ref: string; revision?: string; fingerprint?: string };
export type EngineeringCaseEvidenceRef = { kind: EngineeringCaseEvidenceKind; ref: string };
export type EngineeringCaseSummary = Record<string, unknown>;

/** What an adapter hands the store. */
export type EngineeringCaseDraft = {
  kind: EngineeringCaseKind;
  title: string;
  state: EngineeringCaseState;
  summary: EngineeringCaseSummary;
  sourceRefs: EngineeringCaseSourceRef[];
  sourceRevision: string;
  sourceFingerprint: string;
  observedAt: number;
  evidenceRefs?: EngineeringCaseEvidenceRef[];
  reason?: string;
  supersededBy?: string;
};

/** The frozen projection the store keeps and hands back. */
export type EngineeringCase = {
  caseKey: string;
  kind: EngineeringCaseKind;
  title: string;
  state: EngineeringCaseState;
  summary: EngineeringCaseSummary;
  sourceRefs: EngineeringCaseSourceRef[];
  sourceRevision: string;
  sourceFingerprint: string;
  observedAt: number;
  evidenceRefs: EngineeringCaseEvidenceRef[];
  reason: string | null;
  supersededBy: string | null;
  ingestedAt: number;
};

export type EngineeringCaseStoreDeps = { now?: () => number; limit?: number };
export type EngineeringCaseStore = {
  ingest(draft: EngineeringCaseDraft): EngineeringCase;
  get(caseKey: string): EngineeringCase | null;
  list(): EngineeringCase[];
};

const MAX_DEPTH = 6;
const MAX_ITEMS = 50;
/** Transcript-shaped summary keys: a case stores structured readings, never a message archive. */
const BANNED_SUMMARY_KEYS = new Set([
  'transcript', 'transcripttext', 'rawtranscript', 'transcriptjson', 'messages', 'turns', 'conversation',
  'toolcalls', 'tool_calls',
]);

function invalid(message: string): AppError {
  return new AppError(message, { code: 'INVALID_ENGINEERING_CASE', statusCode: 400 });
}

function text(value: unknown, field: string, maxChars: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') throw invalid(`\`${field}\` must be a non-empty string`);
  if (trimmed.length > maxChars) throw invalid(`\`${field}\` exceeds ${maxChars} characters`);
  return trimmed;
}

/**
 * Copies JSON-safe structured data into a fresh projection, rejecting transcript-shaped keys,
 * oversized strings, deep/wide structures and non-JSON values.
 */
function sanitizeProjection(value: unknown, depth: number, path: string): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid(`\`summary.${path}\` must be a finite number`);
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > ENGINEERING_CASE_SUMMARY_MAX_CHARS) {
      throw invalid(`\`summary.${path}\` holds ${value.length} chars — summary strings must stay \u2264 ${ENGINEERING_CASE_SUMMARY_MAX_CHARS}`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) throw invalid(`\`summary.${path}\` is nested too deeply`);
    if (value.length > MAX_ITEMS) throw invalid(`\`summary.${path}\` holds more than ${MAX_ITEMS} items`);
    return value.map((item, index) => sanitizeProjection(item, depth + 1, `${path}[${index}].`));
  }
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) throw invalid(`\`summary.${path}\` is nested too deeply`);
    const keys = Object.keys(value);
    if (keys.length > MAX_ITEMS) throw invalid(`\`summary.${path}\` holds more than ${MAX_ITEMS} fields`);
    const projection: Record<string, unknown> = {};
    for (const key of keys) {
      if (BANNED_SUMMARY_KEYS.has(key.toLowerCase())) {
        throw invalid(`\`summary.${path}${key}\` is transcript-shaped — a case stores a structured summary and source references, never a provider transcript payload`);
      }
      projection[key] = sanitizeProjection(value[key], depth + 1, `${path}${key}.`);
    }
    return projection;
  }
  throw invalid(`\`summary.${path}\` must be JSON data (string, finite number, boolean, null, array, object)`);
}

function normalizeSummary(value: unknown): EngineeringCaseSummary {
  if (!isRecord(value)) throw invalid('`summary` must be a structured object');
  const sanitized = sanitizeProjection(value, 0, '');
  if (!isRecord(sanitized)) throw invalid('`summary` must be a structured object');
  const json = JSON.stringify(sanitized);
  if (json.length > ENGINEERING_CASE_SUMMARY_MAX_JSON_CHARS) {
    throw invalid(`\`summary\` is ${json.length} JSON chars, over the ${ENGINEERING_CASE_SUMMARY_MAX_JSON_CHARS} bound`);
  }
  return sanitized;
}

function normalizeSourceRefs(value: unknown): EngineeringCaseSourceRef[] {
  if (!Array.isArray(value) || value.length === 0) throw invalid('`sourceRefs` must be a non-empty array');
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalid(`\`sourceRefs[${index}]\` must be an object`);
    const kind = entry.kind;
    if (typeof kind !== 'string' || !(ENGINEERING_CASE_SOURCE_KINDS as readonly string[]).includes(kind)) {
      throw invalid(`\`sourceRefs[${index}].kind\` must be one of ${ENGINEERING_CASE_SOURCE_KINDS.join(', ')}`);
    }
    const ref = text(entry.ref, `sourceRefs[${index}].ref`, 512);
    if (ref.includes('\n') || ref.includes('\r')) throw invalid(`\`sourceRefs[${index}].ref\` must be a single-line address`);
    const revision = entry.revision === undefined ? undefined : text(entry.revision, `sourceRefs[${index}].revision`, 256);
    const fingerprint = entry.fingerprint === undefined ? undefined : text(entry.fingerprint, `sourceRefs[${index}].fingerprint`, 256);
    if (revision === undefined && fingerprint === undefined) {
      throw invalid(`\`sourceRefs[${index}]\` must carry a \`revision\` or a \`fingerprint\` — provenance must be re-checkable`);
    }
    const normalized: EngineeringCaseSourceRef = { kind: kind as EngineeringCaseSourceKind, ref };
    if (revision !== undefined) normalized.revision = revision;
    if (fingerprint !== undefined) normalized.fingerprint = fingerprint;
    return normalized;
  });
}

function normalizeEvidenceRefs(value: unknown): EngineeringCaseEvidenceRef[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid('`evidenceRefs` must be an array');
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw invalid(`\`evidenceRefs[${index}]\` must be an object`);
    const kind = entry.kind;
    if (typeof kind !== 'string' || !(EVIDENCE_REF_KINDS as readonly string[]).includes(kind)) {
      throw invalid(`\`evidenceRefs[${index}].kind\` must be one of ${EVIDENCE_REF_KINDS.join(', ')}`);
    }
    return { kind: kind as EngineeringCaseEvidenceKind, ref: text(entry.ref, `evidenceRefs[${index}].ref`, 512) };
  });
}

/**
 * The stable identity: kind + sorted source ADDRESSES, so title, summary, state, observedAt and
 * source revision/fingerprint never move it.
 */
export function deriveEngineeringCaseKey(input: Pick<EngineeringCaseDraft, 'kind' | 'sourceRefs'>): string {
  const addresses = [...new Set(input.sourceRefs.map((source) => `${source.kind}:${source.ref}`))].sort();
  return `engcase:${createHash('sha256').update(`${input.kind}\n${addresses.join('\n')}`).digest('hex').slice(0, 32)}`;
}

export function createEngineeringCaseStore(deps: EngineeringCaseStoreDeps = {}): EngineeringCaseStore {
  const now = deps.now ?? (() => Date.now());
  const limit = deps.limit ?? 10_000;
  if (!Number.isInteger(limit) || limit <= 0) throw invalid('`limit` must be a positive integer');
  const cases = new Map<string, EngineeringCase>();

  return {
    ingest(draft) {
      if (!isRecord(draft)) throw invalid('a case draft must be an object');
      const kind = draft.kind;
      if (typeof kind !== 'string' || !(ENGINEERING_CASE_KINDS as readonly string[]).includes(kind)) {
        throw invalid(`\`kind\` must be one of ${ENGINEERING_CASE_KINDS.join(', ')}`);
      }
      const state = draft.state;
      if (typeof state !== 'string' || !(ENGINEERING_CASE_STATES as readonly string[]).includes(state)) {
        throw invalid(`\`state\` must be one of ${ENGINEERING_CASE_STATES.join(', ')}`);
      }
      const summary = normalizeSummary(draft.summary);
      const sourceRefs = normalizeSourceRefs(draft.sourceRefs);
      const evidenceRefs = normalizeEvidenceRefs(draft.evidenceRefs);
      const sourceRevision = text(draft.sourceRevision, 'sourceRevision', 256);
      const sourceFingerprint = text(draft.sourceFingerprint, 'sourceFingerprint', 256);
      const observedAt = draft.observedAt;
      if (typeof observedAt !== 'number' || !Number.isFinite(observedAt) || observedAt <= 0) {
        throw invalid('`observedAt` must be a positive finite timestamp');
      }
      const reason = draft.reason === undefined ? null : text(draft.reason, 'reason', 500);
      const supersededBy = draft.supersededBy === undefined ? null : text(draft.supersededBy, 'supersededBy', 512);
      // No state may claim a conclusion its provenance cannot carry.
      if (state === 'verified' && evidenceRefs.length === 0) throw invalid('a `verified` case must carry at least one `evidenceRefs` entry');
      if ((state === 'stale' || state === 'unknown') && reason === null) throw invalid(`a \`${state}\` case must say why (\`reason\`)`);
      if (state === 'superseded' && supersededBy === null) throw invalid('a `superseded` case must name the replacing case (`supersededBy`)');
      // THE WHITELIST: only the fields below are copied; an extra draft property never lands.
      const normalized = {
        kind: kind as EngineeringCaseKind,
        title: text(draft.title, 'title', 200),
        state: state as EngineeringCaseState,
        summary,
        sourceRefs,
        sourceRevision,
        sourceFingerprint,
        observedAt,
        evidenceRefs,
        reason,
        supersededBy,
      };
      const caseKey = deriveEngineeringCaseKey(normalized);
      if (!cases.has(caseKey) && cases.size >= limit) throw invalid(`the case projection reached its ${limit}-row cap`);
      const stored: EngineeringCase = Object.freeze({ ...normalized, caseKey, ingestedAt: now() });
      cases.set(caseKey, stored);
      return stored;
    },

    get(caseKey) {
      return cases.get(caseKey) ?? null;
    },

    list() {
      return [...cases.values()].sort((left, right) => left.caseKey.localeCompare(right.caseKey));
    },
  };
}
