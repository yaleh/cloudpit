#!/usr/bin/env node
/**
 * task-history-judgments.mjs — the durable, versioned judgment record store for the task-history
 * report (THSR stage 3, goal AC-502).
 *
 * WHY THIS IS A SEPARATE MODULE. Two consumers need the same record shape:
 *
 *   · `task-history-validation.mjs` deterministically CREATES judgment records from a semantic
 *     report plus the frozen input it was generated from;
 *   · `task-history-report.mjs` CONSUMES prior adjudications when a later generation run is asked
 *     to take them into account.
 *
 * Keeping the record shape, the stable id, the store I/O and the scope/expiry selection here means
 * neither consumer imports the other (no cycle), and the rule "only in-scope, non-expired prior
 * decisions are consumed" lives in exactly one place.
 *
 * WHAT A JUDGMENT IS. A semantic report may raise a question it cannot mechanically answer:
 * two themes claim the same task, a done task's DoD scope disagrees with its status, a citation no
 * longer matches the frozen excerpt, … The model must NOT silently resolve those. It records an
 * OPEN judgment: the question, at least two candidate interpretations with evidence for and
 * against each, the claims/themes it impacts, the scope it was raised in, and a status that only a
 * human (or a later, explicit adjudication) may change.
 *
 * WHAT A JUDGMENT IS NOT. It is never written into a Quay task record and never changes a task's
 * status. The only writer in this module targets a caller-named judgment store file.
 *
 * STABLE IDS. `judgmentId` is a hash over the judgment's IDENTITY — trigger kind + key, scope
 * snapshot/input hashes, question and impacted claims/themes. It deliberately excludes
 * `createdAt`, `status` and `resolution`, so re-running the same frozen inputs produces the same
 * ids and an existing human resolution is preserved instead of overwritten.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const JUDGMENT_SCHEMA = 'task-history-judgment/v1';
export const JUDGMENT_STORE_SCHEMA = 'task-history-judgment-store/v1';
export const PRIOR_JUDGMENTS_SCHEMA = 'task-history-prior-judgments/v1';
export const JUDGMENT_VERSION = '1.0.0';

/** Every rule that may raise an open judgment. The validation stage reports one entry per kind. */
export const TRIGGER_KINDS = [
  'schema',
  'task-identity',
  'locator',
  'excerpt-hash',
  'mechanical-conflict',
  'incomplete-input',
  'uncertain-input',
  'ambiguous-theme',
  'completion-scope',
  'ownership',
  'evidence-conflict',
  'insufficient-evidence',
  'invalid-citation',
  'unorderable-time',
  'truncation',
];

export const JUDGMENT_STATUSES = ['open', 'resolved', 'expired'];

/**
 * @param {string} text
 * @returns {string}
 */
export function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Locale-independent ordering.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * @param {string} text
 * @returns {string}
 */
function shortHash(text) {
  return sha256Text(text).slice('sha256:'.length, 'sha256:'.length + 16);
}

/**
 * Canonical JSON (sorted object keys) so a hash is independent of insertion order.
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJson(value) {
  /** @param {unknown} node @returns {unknown} */
  const sortValue = (node) => {
    if (Array.isArray(node)) return node.map(sortValue);
    if (isRecord(node)) {
      /** @type {Record<string, unknown>} */
      const out = {};
      for (const key of Object.keys(node).sort(compareStrings)) out[key] = sortValue(node[key]);
      return out;
    }
    return node;
  };
  return JSON.stringify(sortValue(value));
}

/**
 * @typedef {Object} EvidenceEntry
 * @property {"citation"|"mechanical"|"model"} kind
 * @property {string|null} taskId
 * @property {string|null} section
 * @property {string|null} excerptHash
 * @property {string} detail
 */

/**
 * @typedef {Object} CandidateInterpretation
 * @property {string} id
 * @property {string} interpretation
 * @property {EvidenceEntry[]} evidenceFor
 * @property {EvidenceEntry[]} evidenceAgainst
 */

/**
 * @typedef {Object} JudgmentExpiry
 * @property {"snapshot"|"time"} kind
 * @property {string|null} at
 * @property {string} note
 */

/**
 * @typedef {Object} JudgmentScope
 * @property {string} snapshotHash
 * @property {string} inputHash
 * @property {string[]} taskIds
 * @property {string[]} themeIds
 */

/**
 * @typedef {Object} JudgmentRecord
 * @property {string} schema
 * @property {string} schemaVersion
 * @property {string} judgmentId
 * @property {string} createdAt
 * @property {{ kind: string, key: string, detail: string }} creationTrigger
 * @property {string} question
 * @property {CandidateInterpretation[]} candidateInterpretations
 * @property {EvidenceEntry[]} positiveEvidence
 * @property {EvidenceEntry[]} negativeEvidence
 * @property {string[]} impactedClaims
 * @property {string[]} impactedThemes
 * @property {JudgmentScope} scope
 * @property {"open"|"resolved"|"expired"} status
 * @property {null|{ decision: string, decidedAt: string, decidedBy: string, note: string }} resolution
 * @property {JudgmentExpiry} expiry
 */

/**
 * @typedef {Object} JudgmentStore
 * @property {string} schema
 * @property {string} schemaVersion
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {JudgmentRecord[]} judgments
 */

/**
 * The identity subset hashed into `judgmentId`. Everything that must stay the same for the same
 * question is here; everything a human may change (`status`, `resolution`, `createdAt`) is not.
 * @param {Object} input
 * @param {{ kind: string, key: string }} input.trigger
 * @param {string} input.question
 * @param {JudgmentScope} input.scope
 * @param {string[]} input.impactedClaims
 * @param {string[]} input.impactedThemes
 * @returns {string}
 */
export function judgmentIdFor(input) {
  const identity = {
    schema: JUDGMENT_SCHEMA,
    version: JUDGMENT_VERSION,
    trigger: { kind: input.trigger.kind, key: input.trigger.key },
    question: input.question,
    snapshotHash: input.scope.snapshotHash,
    inputHash: input.scope.inputHash,
    impactedClaims: [...new Set(input.impactedClaims)].sort(compareStrings),
    impactedThemes: [...new Set(input.impactedThemes)].sort(compareStrings),
  };
  return `judgment-${shortHash(canonicalJson(identity))}`;
}

/**
 * Builds one open judgment record. Candidate ids are derived from their interpretation text so a
 * re-run over the same inputs yields the same ids.
 *
 * @param {Object} options
 * @param {string} options.createdAt
 * @param {{ kind: string, key: string, detail: string }} options.trigger
 * @param {string} options.question
 * @param {Array<{ interpretation: string, evidenceFor?: EvidenceEntry[], evidenceAgainst?: EvidenceEntry[] }>} options.candidates
 * @param {EvidenceEntry[]} [options.positiveEvidence]
 * @param {EvidenceEntry[]} [options.negativeEvidence]
 * @param {string[]} [options.impactedClaims]
 * @param {string[]} [options.impactedThemes]
 * @param {JudgmentScope} options.scope
 * @param {JudgmentExpiry} options.expiry
 * @returns {JudgmentRecord}
 */
export function createJudgment(options) {
  const impactedClaims = [...new Set(options.impactedClaims ?? [])].sort(compareStrings);
  const impactedThemes = [...new Set(options.impactedThemes ?? [])].sort(compareStrings);
  const judgmentId = judgmentIdFor({
    trigger: options.trigger,
    question: options.question,
    scope: options.scope,
    impactedClaims,
    impactedThemes,
  });
  const candidates = options.candidates.map((candidate) => ({
    id: `candidate-${shortHash(`${judgmentId}|${candidate.interpretation}`)}`,
    interpretation: candidate.interpretation,
    evidenceFor: candidate.evidenceFor ?? [],
    evidenceAgainst: candidate.evidenceAgainst ?? [],
  }));
  return {
    schema: JUDGMENT_SCHEMA,
    schemaVersion: JUDGMENT_VERSION,
    judgmentId,
    createdAt: options.createdAt,
    creationTrigger: options.trigger,
    question: options.question,
    candidateInterpretations: candidates,
    positiveEvidence: options.positiveEvidence ?? [],
    negativeEvidence: options.negativeEvidence ?? [],
    impactedClaims,
    impactedThemes,
    scope: {
      snapshotHash: options.scope.snapshotHash,
      inputHash: options.scope.inputHash,
      taskIds: [...options.scope.taskIds].sort(compareStrings),
      themeIds: [...options.scope.themeIds].sort(compareStrings),
    },
    status: 'open',
    resolution: null,
    expiry: options.expiry,
  };
}

/**
 * Validates one judgment record (store files are read back from disk, so they are re-checked).
 * @param {unknown} value
 * @returns {value is JudgmentRecord}
 */
export function isJudgmentRecord(value) {
  if (!isRecord(value)) return false;
  if (value.schema !== JUDGMENT_SCHEMA) return false;
  if (typeof value.judgmentId !== 'string' || !/^judgment-[0-9a-f]{16}$/.test(value.judgmentId)) return false;
  if (!isRecord(value.creationTrigger) || typeof value.creationTrigger.kind !== 'string') return false;
  if (typeof value.question !== 'string' || value.question === '') return false;
  if (!Array.isArray(value.candidateInterpretations) || value.candidateInterpretations.length < 2) return false;
  if (!Array.isArray(value.impactedClaims) || !Array.isArray(value.impactedThemes)) return false;
  if (!isRecord(value.scope) || typeof value.scope.snapshotHash !== 'string') return false;
  if (!JUDGMENT_STATUSES.includes(/** @type {string} */ (value.status))) return false;
  return true;
}

/**
 * @param {string} file
 * @returns {JudgmentStore}
 */
export function readJudgmentStore(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(parsed) || parsed.schema !== JUDGMENT_STORE_SCHEMA) {
    throw new Error(`judgment store schema must be ${JUDGMENT_STORE_SCHEMA}`);
  }
  if (!Array.isArray(parsed.judgments) || !parsed.judgments.every(isJudgmentRecord)) {
    throw new Error('judgment store contains malformed judgment records');
  }
  return {
    schema: JUDGMENT_STORE_SCHEMA,
    schemaVersion: String(parsed.schemaVersion ?? JUDGMENT_VERSION),
    createdAt: String(parsed.createdAt ?? ''),
    updatedAt: String(parsed.updatedAt ?? ''),
    judgments: /** @type {JudgmentRecord[]} */ (parsed.judgments).slice().sort((a, b) => compareStrings(a.judgmentId, b.judgmentId)),
  };
}

/**
 * Writes a judgment store. This is the ONLY writer in the judgment pipeline; it never targets the
 * Quay task directory.
 * @param {string} file
 * @param {JudgmentStore} store
 * @returns {void}
 */
export function writeJudgmentStore(file, store) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
}

/**
 * Merges newly detected judgments into an existing store.
 *
 * An existing record with the same id is kept verbatim: its `status`, `resolution` and
 * `createdAt` are a human decision and must not be overwritten by a re-run. Only unseen ids are
 * appended, then the store is sorted, so two runs over identical inputs produce identical bytes.
 *
 * @param {JudgmentStore|null} existing
 * @param {JudgmentRecord[]} incoming
 * @param {string} now
 * @returns {JudgmentStore}
 */
export function mergeJudgmentStores(existing, incoming, now) {
  /** @type {Map<string, JudgmentRecord>} */
  const byId = new Map();
  for (const record of existing?.judgments ?? []) byId.set(record.judgmentId, record);
  for (const record of incoming) {
    if (!byId.has(record.judgmentId)) byId.set(record.judgmentId, record);
  }
  const judgments = [...byId.values()].sort((a, b) => compareStrings(a.judgmentId, b.judgmentId));
  return {
    schema: JUDGMENT_STORE_SCHEMA,
    schemaVersion: JUDGMENT_VERSION,
    createdAt: existing?.createdAt !== undefined && existing.createdAt !== '' ? existing.createdAt : now,
    updatedAt: now,
    judgments,
  };
}

/**
 * @typedef {Object} PriorScope
 * @property {string} snapshotHash
 * @property {string[]} taskIds
 */

/**
 * True when a judgment applies to a later run's scope.
 *
 * Scope is deliberately narrow: the judgment is in scope when it was raised against the SAME frozen
 * snapshot, or when every task it names is still present in the new run (so a re-frozen snapshot
 * over the same task set carries the decision forward). A judgment naming any task the new run
 * does not contain is out of scope — its question cannot be answered by evidence that is absent.
 *
 * @param {JudgmentRecord} judgment
 * @param {PriorScope} scope
 * @returns {boolean}
 */
export function isInScope(judgment, scope) {
  if (judgment.scope.snapshotHash === scope.snapshotHash) return true;
  if (judgment.scope.taskIds.length === 0) return false;
  const newTasks = new Set(scope.taskIds);
  return judgment.scope.taskIds.every((taskId) => newTasks.has(taskId));
}

/**
 * True when a judgment is expired at `now` (explicit expiry, or its `status` is `expired`).
 * @param {JudgmentRecord} judgment
 * @param {string} now
 * @returns {boolean}
 */
export function isExpired(judgment, now) {
  if (judgment.status === 'expired') return true;
  if (judgment.expiry.at === null) return false;
  const at = Date.parse(judgment.expiry.at);
  if (Number.isNaN(at)) return false;
  const nowMs = Date.parse(now);
  return !Number.isNaN(nowMs) && at <= nowMs;
}

/**
 * Selects the prior adjudications a later generation run may consume: only in-scope, non-expired
 * decisions. Expired and out-of-scope records are reported in `excluded` with a reason rather than
 * silently dropped, so the replay is auditable.
 *
 * @param {JudgmentStore} store
 * @param {PriorScope} scope
 * @param {string} now
 * @returns {{ schema: string, schemaVersion: string, generatedAt: string, scope: PriorScope, selected: JudgmentRecord[], excluded: Array<{ judgmentId: string, reason: string }> }}
 */
export function selectPriorJudgments(store, scope, now) {
  /** @type {JudgmentRecord[]} */
  const selected = [];
  /** @type {Array<{ judgmentId: string, reason: string }>} */
  const excluded = [];
  for (const judgment of store.judgments) {
    if (isExpired(judgment, now)) {
      excluded.push({ judgmentId: judgment.judgmentId, reason: 'expired' });
      continue;
    }
    if (!isInScope(judgment, scope)) {
      excluded.push({ judgmentId: judgment.judgmentId, reason: 'out-of-scope' });
      continue;
    }
    selected.push(judgment);
  }
  selected.sort((a, b) => compareStrings(a.judgmentId, b.judgmentId));
  excluded.sort((a, b) => compareStrings(a.judgmentId, b.judgmentId));
  return {
    schema: PRIOR_JUDGMENTS_SCHEMA,
    schemaVersion: JUDGMENT_VERSION,
    generatedAt: now,
    scope: { snapshotHash: scope.snapshotHash, taskIds: [...scope.taskIds].sort(compareStrings) },
    selected,
    excluded,
  };
}

/**
 * Validates a prior-judgments document read back from disk.
 * @param {unknown} value
 * @returns {value is ReturnType<typeof selectPriorJudgments>}
 */
export function isPriorJudgmentsDocument(value) {
  return isRecord(value)
    && value.schema === PRIOR_JUDGMENTS_SCHEMA
    && Array.isArray(value.selected)
    && value.selected.every(isJudgmentRecord)
    && Array.isArray(value.excluded);
}

/**
 * Reduces a prior-judgments selection to the decision summaries a later report run embeds. The
 * full records stay in the judgment store; the report carries the ids, questions, statuses and
 * expiry so a reader can tell which prior adjudications were consumed and which were excluded.
 *
 * @param {ReturnType<typeof selectPriorJudgments>} prior
 * @returns {{
 *   schema: string,
 *   schemaVersion: string,
 *   generatedAt: string,
 *   scope: PriorScope,
 *   selected: Array<{ judgmentId: string, status: string, question: string, triggerKind: string, impactedClaims: string[], impactedThemes: string[], expiry: JudgmentExpiry }>,
 *   excluded: Array<{ judgmentId: string, reason: string }>,
 * }}
 */
export function summarizePriorJudgments(prior) {
  return {
    schema: PRIOR_JUDGMENTS_SCHEMA,
    schemaVersion: JUDGMENT_VERSION,
    generatedAt: prior.generatedAt,
    scope: { snapshotHash: prior.scope.snapshotHash, taskIds: [...prior.scope.taskIds].sort(compareStrings) },
    selected: prior.selected.map((judgment) => ({
      judgmentId: judgment.judgmentId,
      status: judgment.status,
      question: judgment.question,
      triggerKind: judgment.creationTrigger.kind,
      impactedClaims: [...judgment.impactedClaims].sort(compareStrings),
      impactedThemes: [...judgment.impactedThemes].sort(compareStrings),
      expiry: {
        kind: judgment.expiry.kind,
        at: judgment.expiry.at,
        note: judgment.expiry.note,
      },
    })),
    excluded: prior.excluded.map((entry) => ({ judgmentId: entry.judgmentId, reason: entry.reason })),
  };
}
