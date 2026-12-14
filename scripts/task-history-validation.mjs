#!/usr/bin/env node
/**
 * task-history-validation.mjs — deterministic claim/evidence validation and open-judgment records
 * for the task-history semantic report (THSR stage 3, goal AC-502).
 *
 * TWO KINDS OF QUESTION, DELIBERATELY SEPARATED.
 *
 *   Mechanical — answered from the frozen bytes with no interpretation:
 *     · the report is schema-valid;
 *     · every cited task id exists in the frozen snapshot;
 *     · every cited section exists and its line locator is right;
 *     · every cited excerpt hash matches the frozen section hash (a changed excerpt invalidates
 *       the citation);
 *     · status / labels / explicit dependencies equal the frozen baseline;
 *     · incomplete input (read errors, truncation, missing history timestamps) is surfaced.
 *   These produce `supported` / `downgraded` / `rejected` verdicts.
 *
 *   Interpretive — genuinely ambiguous, and therefore NOT resolved by this module:
 *     · two themes claim one task (boundary/ownership);
 *     · a done task's stated boundary disagrees with its status (completion scope);
 *     · a semantic claim contradicts a mechanical fact (evidence conflict);
 *     · a claim has no admissible evidence (insufficient evidence);
 *     · a citation is invalid (which interpretation of the stale reference is right?);
 *     · the timeline cannot be ordered; the window was truncated; an item is explicitly
 *       pending verification.
 *   Each becomes an OPEN judgment record (`task-history-judgment/v1`) with at least two candidate
 *   interpretations, evidence for and against each, the impacted claims/themes, a scope and an
 *   expiry. Nothing here silently picks a winner.
 *
 * READ-ONLY TOWARD QUAY. The only writes are caller-named output files (a validation document and,
 * optionally, a judgment store). The Quay task directory is never opened for writing; the focused
 * tests hash it before and after to prove that.
 *
 * Usage:
 *   node scripts/task-history-validation.mjs validate \
 *     --input docs/evidence/THSR-002/frozen-input.json \
 *     --report docs/evidence/THSR-002/report.json \
 *     --store docs/evidence/THSR-003/judgments.json \
 *     --out docs/evidence/THSR-003/validation-result.json --now 2026-12-14T00:00:00Z
 *   node scripts/task-history-validation.mjs cases \
 *     --input <frozen-input.json> --report <report.json> \
 *     --cases scripts/__fixtures__/task-history/validation/cases.json \
 *     --out docs/evidence/THSR-003/adversarial-results.json --now 2026-12-14T00:00:00Z
 *   node scripts/task-history-validation.mjs replay \
 *     --input <frozen-input.json> --report <report.json> --store <store.json> \
 *     --now 2026-12-14T00:00:00Z --out <replay.json>
 *   node scripts/task-history-validation.mjs prior \
 *     --store <store.json> --input <frozen-input.json> --now <iso> --out <applicable.json>
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TRIGGER_KINDS,
  createJudgment,
  mergeJudgmentStores,
  readJudgmentStore,
  selectPriorJudgments,
  sha256Text,
  writeJudgmentStore,
} from './task-history-judgments.mjs';
import { reportHashOf, validateReport } from './task-history-report.mjs';
import { canonicalJson } from './task-history-snapshot.mjs';

export const VALIDATION_SCHEMA = 'task-history-claim-validation/v1';
export const VALIDATION_SCHEMA_VERSION = '1.0.0';
export const CASES_SCHEMA = 'task-history-validation-cases/v1';
export const CASES_RESULT_SCHEMA = 'task-history-validation-cases-result/v1';
export const REPLAY_SCHEMA = 'task-history-validation-replay/v1';

const MODULE_REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * @typedef {import('./task-history-judgments.mjs').EvidenceEntry} EvidenceEntry
 * @typedef {import('./task-history-judgments.mjs').JudgmentRecord} JudgmentRecord
 * @typedef {import('./task-history-judgments.mjs').JudgmentScope} JudgmentScope
 * @typedef {import('./task-history-judgments.mjs').JudgmentStore} JudgmentStore
 */

/**
 * @typedef {Object} SectionLike
 * @property {string} name
 * @property {string} heading
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} text
 * @property {string} excerptHash
 */

/**
 * @typedef {Object} FrozenInputLike
 * @property {string} schema
 * @property {string} inputHash
 * @property {{ snapshotHash: string, tasks: Array<Record<string, unknown>> }} snapshot
 * @property {{ snapshotHash: string, dependencyEdges: Array<{ from: string, to: string }>, incompleteInput: Record<string, unknown>, timestampSource: Record<string, unknown> }} baseline
 * @property {Record<string, { contentHash: string, bodyBytes: number, sections: SectionLike[] }>} materials
 */

/**
 * @typedef {Object} CitationResult
 * @property {string} citationPath
 * @property {string|null} ownerClaimId
 * @property {string|null} ownerThemeId
 * @property {string} taskId
 * @property {string} section
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} excerptHash
 * @property {"supported"|"downgraded"|"rejected"} status
 * @property {{ taskKnown: boolean, sectionFound: boolean, startLineMatches: boolean, endLineMatches: boolean, excerptHashMatches: boolean, excerptRecomputes: boolean }} checks
 * @property {Array<{ kind: string, severity: string, detail: string }>} findings
 */

/**
 * @typedef {Object} ClaimResult
 * @property {string} claimId
 * @property {string} taskId
 * @property {"supported"|"downgraded"|"insufficient-evidence"} status
 * @property {boolean} qualified
 * @property {Array<{ kind: string, detail: string }>} qualifications
 * @property {string[]} citationStatuses
 */

/**
 * @typedef {Object} TriggerResult
 * @property {boolean} detected
 * @property {number} count
 * @property {Array<Record<string, unknown>>} findings
 * @property {string[]} judgmentIds
 */

/**
 * @typedef {Object} ValidationDocument
 * @property {string} schema
 * @property {string} schemaVersion
 * @property {string} generatedAt
 * @property {string} snapshotHash
 * @property {string} inputHash
 * @property {string} reportHash
 * @property {boolean} mechanicalOk
 * @property {boolean} inputComplete
 * @property {boolean} claimsQualifiedAsFacts
 * @property {Record<string, { ok: boolean, findings: Array<Record<string, unknown>> }>} checks
 * @property {Record<string, TriggerResult>} triggers
 * @property {CitationResult[]} citations
 * @property {ClaimResult[]} claims
 * @property {Array<{ themeId: string, key: string, domainCompletion: string, qualified: boolean, qualifications: Array<{ kind: string, detail: string }> }>} themes
 * @property {JudgmentRecord[]} judgments
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * @template T
 * @param {unknown} value
 * @returns {T[]}
 */
function arrayOf(value) {
  return Array.isArray(value) ? /** @type {T[]} */ (value) : [];
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function stringOf(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function stringsOf(value) {
  return arrayOf(value).filter((item) => typeof item === 'string');
}

/**
 * @param {unknown} input
 * @returns {FrozenInputLike}
 */
function asFrozenInput(input) {
  if (!isRecord(input) || !isRecord(input.snapshot) || !isRecord(input.baseline) || !isRecord(input.materials)) {
    throw new Error('frozen input must carry snapshot, baseline and materials');
  }
  return /** @type {FrozenInputLike} */ (input);
}

/**
 * @param {unknown} report
 * @returns {Record<string, unknown>}
 */
function asReport(report) {
  if (!isRecord(report)) throw new Error('report must be an object');
  return report;
}

/**
 * @param {FrozenInputLike} input
 * @param {string} taskId
 * @param {string} name
 * @returns {SectionLike|undefined}
 */
function findSection(input, taskId, name) {
  const material = input.materials[taskId];
  if (material === undefined) return undefined;
  return material.sections.find((section) => section.name === name);
}

/**
 * @param {string} text
 * @returns {string}
 */
function sha256Plain(text) {
  return sha256Text(text);
}

// ── citation validation ─────────────────────────────────────────────────────────────────────

/**
 * @param {FrozenInputLike} input
 * @param {{ taskId?: unknown, section?: unknown, startLine?: unknown, endLine?: unknown, excerptHash?: unknown }} ref
 * @param {string} citationPath
 * @param {string|null} ownerClaimId
 * @param {string|null} ownerThemeId
 * @returns {CitationResult}
 */
function checkCitation(input, ref, citationPath, ownerClaimId, ownerThemeId) {
  const taskId = stringOf(ref.taskId, '');
  const sectionName = stringOf(ref.section, '');
  const startLine = numberOf(ref.startLine);
  const endLine = numberOf(ref.endLine);
  const excerptHash = stringOf(ref.excerptHash, '');
  /** @type {CitationResult['findings']} */
  const findings = [];
  const taskKnown = input.materials[taskId] !== undefined
    && input.snapshot.tasks.some((task) => task.id === taskId);
  const section = taskKnown ? findSection(input, taskId, sectionName) : undefined;
  const sectionFound = section !== undefined;
  const startLineMatches = section !== undefined && startLine === section.startLine;
  const endLineMatches = section !== undefined && endLine === section.endLine;
  const excerptHashMatches = section !== undefined && excerptHash === section.excerptHash;
  const excerptRecomputes = section !== undefined && sha256Plain(section.text) === section.excerptHash;

  if (!taskKnown) {
    findings.push({
      kind: 'task-identity',
      severity: 'reject',
      detail: `cited task ${JSON.stringify(taskId)} is not in the frozen snapshot`,
    });
  }
  if (taskKnown && !sectionFound) {
    findings.push({
      kind: 'locator',
      severity: 'reject',
      detail: `cited section ${JSON.stringify(sectionName)} does not exist in ${taskId}`,
    });
  }
  if (sectionFound && (!startLineMatches || !endLineMatches)) {
    findings.push({
      kind: 'locator',
      severity: 'downgrade',
      detail: `locator ${startLine}-${endLine} does not match ${taskId}#${sectionName} ${section.startLine}-${section.endLine}`,
    });
  }
  if (sectionFound && !excerptHashMatches) {
    findings.push({
      kind: 'excerpt-hash',
      severity: 'reject',
      detail: `excerpt hash ${excerptHash} does not match the frozen section hash ${section.excerptHash} (the excerpt changed)`,
    });
  }
  if (sectionFound && !excerptRecomputes) {
    findings.push({
      kind: 'excerpt-hash',
      severity: 'reject',
      detail: `frozen section ${taskId}#${sectionName} text does not recompute to its recorded excerpt hash`,
    });
  }

  const rejected = findings.some((finding) => finding.severity === 'reject');
  const downgraded = findings.some((finding) => finding.severity === 'downgrade');
  return {
    citationPath,
    ownerClaimId,
    ownerThemeId,
    taskId,
    section: sectionName,
    startLine,
    endLine,
    excerptHash,
    status: rejected ? 'rejected' : (downgraded ? 'downgraded' : 'supported'),
    checks: { taskKnown, sectionFound, startLineMatches, endLineMatches, excerptHashMatches, excerptRecomputes },
    findings,
  };
}

/**
 * Collects every evidence reference in the report (themes, developments, open items, task
 * developments and task claims) and validates each against the frozen material.
 * @param {FrozenInputLike} input
 * @param {Record<string, unknown>} report
 * @returns {CitationResult[]}
 */
function collectCitations(input, report) {
  /** @type {CitationResult[]} */
  const out = [];
  /** @param {unknown} refs @param {string} basePath @param {string|null} claimId @param {string|null} themeId */
  const walk = (refs, basePath, claimId, themeId) => {
    arrayOf(refs).forEach((ref, index) => {
      if (!isRecord(ref)) {
        out.push({
          citationPath: `${basePath}[${index}]`,
          ownerClaimId: claimId,
          ownerThemeId: themeId,
          taskId: '',
          section: '',
          startLine: 0,
          endLine: 0,
          excerptHash: '',
          status: 'rejected',
          checks: {
            taskKnown: false,
            sectionFound: false,
            startLineMatches: false,
            endLineMatches: false,
            excerptHashMatches: false,
            excerptRecomputes: false,
          },
          findings: [{ kind: 'schema', severity: 'reject', detail: 'evidence reference is not an object' }],
        });
        return;
      }
      out.push(checkCitation(input, ref, `${basePath}[${index}]`, claimId, themeId));
    });
  };

  arrayOf(report.themes).forEach((theme, index) => {
    if (!isRecord(theme)) return;
    const themeId = stringOf(theme.id, `themes[${index}]`);
    walk(theme.evidenceRefs, `themes[${index}].evidenceRefs`, null, themeId);
  });
  arrayOf(report.developments).forEach((development, index) => {
    if (!isRecord(development)) return;
    walk(development.evidence, `developments[${index}].evidence`, `dev:${stringOf(development.id, String(index))}`, null);
  });
  arrayOf(report.openItems).forEach((item, index) => {
    if (!isRecord(item)) return;
    walk(item.evidenceRefs, `openItems[${index}].evidenceRefs`, null, null);
  });
  arrayOf(report.taskSemantics).forEach((task, index) => {
    if (!isRecord(task)) return;
    if (isRecord(task.development)) {
      walk(task.development.evidenceRefs, `taskSemantics[${index}].development.evidenceRefs`, null, null);
    }
    arrayOf(task.claims).forEach((claim, claimIndex) => {
      if (!isRecord(claim)) return;
      walk(claim.evidenceRefs, `taskSemantics[${index}].claims[${claimIndex}].evidenceRefs`, stringOf(claim.claimId, `claim:${index}:${claimIndex}`), null);
    });
  });
  return out;
}

// ── mechanical agreement ────────────────────────────────────────────────────────────────────

/**
 * @param {FrozenInputLike} input
 * @param {Record<string, unknown>} report
 * @returns {Array<Record<string, unknown>>}
 */
function checkTaskIdentity(input, report) {
  /** @type {Array<Record<string, unknown>>} */
  const findings = [];
  const snapshot = input.snapshot;
  const materialIds = Object.keys(input.materials).sort(compareStrings);
  if (report.snapshotHash !== snapshot.snapshotHash) {
    findings.push({
      kind: 'snapshot-hash',
      severity: 'reject',
      detail: `report.snapshotHash ${String(report.snapshotHash)} does not match frozen ${snapshot.snapshotHash}`,
    });
  }
  if (report.inputHash !== input.inputHash) {
    findings.push({
      kind: 'input-hash',
      severity: 'reject',
      detail: `report.inputHash ${String(report.inputHash)} does not match frozen ${input.inputHash}`,
    });
  }
  const snapshotById = new Map(snapshot.tasks.map((task) => [String(task.id), task]));
  /** @type {Set<string>} */
  const seenSource = new Set();
  for (const entry of arrayOf(report.sourceRefs)) {
    if (!isRecord(entry)) continue;
    const taskId = stringOf(entry.taskId, '');
    seenSource.add(taskId);
    const frozen = snapshotById.get(taskId);
    if (frozen === undefined) {
      findings.push({ kind: 'unknown-task', severity: 'reject', where: 'sourceRefs', taskId, detail: `sourceRefs names unknown task ${taskId}` });
      continue;
    }
    if (stringOf(entry.contentHash, '') !== stringOf(frozen.contentHash, '')) {
      findings.push({ kind: 'source-hash', severity: 'reject', taskId, detail: `sourceRefs content hash changed for ${taskId}` });
    }
    if (numberOf(entry.bodyBytes) !== numberOf(frozen.bodyBytes)) {
      findings.push({ kind: 'source-bytes', severity: 'reject', taskId, detail: `sourceRefs bodyBytes changed for ${taskId}` });
    }
  }
  for (const taskId of snapshotById.keys()) {
    if (!seenSource.has(taskId)) {
      findings.push({ kind: 'missing-source', severity: 'reject', taskId, detail: `sourceRefs omits frozen task ${taskId}` });
    }
  }
  /** @type {Set<string>} */
  const seenSemantics = new Set();
  for (const entry of arrayOf(report.taskSemantics)) {
    if (!isRecord(entry)) continue;
    const taskId = stringOf(entry.taskId, '');
    seenSemantics.add(taskId);
    if (!snapshotById.has(taskId)) {
      findings.push({ kind: 'unknown-task', severity: 'reject', where: 'taskSemantics', taskId, detail: `taskSemantics names unknown task ${taskId}` });
    }
  }
  for (const taskId of snapshotById.keys()) {
    if (!seenSemantics.has(taskId)) {
      findings.push({ kind: 'missing-task', severity: 'reject', taskId, detail: `taskSemantics omits frozen task ${taskId}` });
    }
  }
  for (const theme of arrayOf(report.themes)) {
    if (!isRecord(theme)) continue;
    for (const taskId of stringsOf(theme.taskIds)) {
      if (!materialIds.includes(taskId)) {
        findings.push({ kind: 'unknown-task', severity: 'reject', where: `theme:${stringOf(theme.key, '')}`, taskId, detail: `theme ${stringOf(theme.key, '')} names unknown task ${taskId}` });
      }
    }
  }
  for (const item of arrayOf(report.openItems)) {
    if (!isRecord(item)) continue;
    for (const taskId of stringsOf(item.taskIds)) {
      if (!materialIds.includes(taskId)) {
        findings.push({ kind: 'unknown-task', severity: 'reject', where: `openItem:${stringOf(item.id, '')}`, taskId, detail: `open item ${stringOf(item.id, '')} names unknown task ${taskId}` });
      }
    }
  }
  return findings;
}

/**
 * @param {FrozenInputLike} input
 * @param {Record<string, unknown>} report
 * @returns {Array<Record<string, unknown>>}
 */
function checkMechanicalAgreement(input, report) {
  /** @type {Array<Record<string, unknown>>} */
  const findings = [];
  const baseline = input.baseline;
  if (canonicalJson(report.mechanicalBaseline) !== canonicalJson(baseline)) {
    findings.push({
      kind: 'baseline',
      severity: 'reject',
      detail: 'report.mechanicalBaseline is not byte-identical to the frozen baseline',
    });
  }
  const expectedFactsHash = sha256Text(canonicalJson(baseline));
  if (report.mechanicalFactsHash !== expectedFactsHash) {
    findings.push({
      kind: 'mechanical-facts-hash',
      severity: 'reject',
      detail: `report.mechanicalFactsHash ${String(report.mechanicalFactsHash)} does not match the frozen baseline ${expectedFactsHash}`,
    });
  }
  if (isRecord(report.semanticVsMechanical)
    && report.semanticVsMechanical.mechanicalFactsHash !== expectedFactsHash) {
    findings.push({
      kind: 'mechanical-facts-hash',
      severity: 'reject',
      detail: 'semanticVsMechanical.mechanicalFactsHash does not match the frozen baseline',
    });
  }
  if (typeof report.reportHash === 'string' && report.reportHash !== reportHashOf(report)) {
    findings.push({
      kind: 'report-hash',
      severity: 'reject',
      detail: 'report.reportHash does not recompute from the report body',
    });
  }
  const snapshotById = new Map(input.snapshot.tasks.map((task) => [String(task.id), task]));
  for (const entry of arrayOf(report.taskSemantics)) {
    if (!isRecord(entry)) continue;
    const taskId = stringOf(entry.taskId, '');
    const frozen = snapshotById.get(taskId);
    if (frozen === undefined) continue;
    if (entry.status !== frozen.status) {
      findings.push({
        kind: 'status',
        severity: 'reject',
        taskId,
        semantic: stringOf(entry.status, ''),
        mechanical: stringOf(frozen.status, ''),
        detail: `taskSemantics.status for ${taskId} is ${JSON.stringify(entry.status)}, frozen status is ${JSON.stringify(frozen.status)}`,
      });
    }
    if (canonicalJson(entry.dependsOn) !== canonicalJson(frozen.dependsOn)) {
      findings.push({
        kind: 'dependsOn',
        severity: 'reject',
        taskId,
        semantic: canonicalJson(entry.dependsOn),
        mechanical: canonicalJson(frozen.dependsOn),
        detail: `taskSemantics.dependsOn for ${taskId} changed from the frozen dependency set`,
      });
    }
    if (canonicalJson(entry.labels) !== canonicalJson(frozen.labels)) {
      findings.push({
        kind: 'labels',
        severity: 'reject',
        taskId,
        semantic: canonicalJson(entry.labels),
        mechanical: canonicalJson(frozen.labels),
        detail: `taskSemantics.labels for ${taskId} changed from the frozen label set`,
      });
    }
  }
  const edges = new Set(baseline.dependencyEdges.map((edge) => `${edge.from}->${edge.to}`));
  for (const theme of arrayOf(report.themes)) {
    if (!isRecord(theme) || !isRecord(theme.mechanicalBasis)) continue;
    if (theme.mechanicalBasis.kind !== 'dependency-edge') continue;
    const value = stringOf(theme.mechanicalBasis.value, '');
    if (!edges.has(value)) {
      findings.push({
        kind: 'dependency-edge',
        severity: 'reject',
        where: `theme:${stringOf(theme.key, '')}`,
        detail: `theme ${stringOf(theme.key, '')} claims dependency edge ${value}, which is not in the frozen baseline`,
      });
    }
  }
  return findings;
}

/**
 * @param {FrozenInputLike} input
 * @param {Record<string, unknown>} report
 * @returns {Array<Record<string, unknown>>}
 */
function checkSnapshotCompleteness(input, report) {
  /** @type {Array<Record<string, unknown>>} */
  const findings = [];
  const incomplete = isRecord(input.baseline.incompleteInput) ? input.baseline.incompleteInput : {};
  const openItems = arrayOf(report.openItems).filter(isRecord);
  const hasCategory = (/** @type {string} */ category, /** @type {string|null} */ taskId) => openItems.some((item) => {
    if (item.category !== category) return false;
    return taskId === null || stringsOf(item.taskIds).includes(taskId);
  });

  const readErrors = arrayOf(incomplete.readErrors);
  if (incomplete.hasReadErrors === true || readErrors.length > 0) {
    if (!hasCategory('read-error', null)) {
      findings.push({ kind: 'incomplete-input', severity: 'reject', detail: 'frozen input had read errors but the report has no read-error open item' });
    }
  }
  if (incomplete.truncated === true) {
    if (!hasCategory('truncation', null)) {
      findings.push({ kind: 'truncation', severity: 'reject', detail: 'frozen input was truncated but the report has no truncation open item' });
    }
  }
  const missingTimestamps = stringsOf(incomplete.missingHistoryTimestamps);
  for (const taskId of missingTimestamps) {
    if (!hasCategory('missing-history-timestamp', taskId)) {
      findings.push({
        kind: 'unorderable-time',
        severity: 'downgrade',
        taskId,
        detail: `task ${taskId} has no history timestamp but the report has no missing-history-timestamp open item`,
      });
    }
  }
  return findings;
}

// ── judgment construction ───────────────────────────────────────────────────────────────────

/**
 * @param {CitationResult} citation
 * @returns {EvidenceEntry}
 */
function citationEvidence(citation) {
  return {
    kind: 'citation',
    taskId: citation.taskId,
    section: citation.section,
    excerptHash: citation.excerptHash,
    detail: `${citation.citationPath} cites ${citation.taskId}#${citation.section} ${citation.startLine}-${citation.endLine}`,
  };
}

/**
 * @param {string|null} taskId
 * @param {string} detail
 * @returns {EvidenceEntry}
 */
function mechanicalEvidence(taskId, detail) {
  return { kind: 'mechanical', taskId, section: null, excerptHash: null, detail };
}

/**
 * @param {string|null} taskId
 * @param {string} detail
 * @returns {EvidenceEntry}
 */
function modelEvidence(taskId, detail) {
  return { kind: 'model', taskId, section: null, excerptHash: null, detail };
}

/**
 * Ensures every judgment has at least two candidate interpretations and at least one piece of
 * opposing evidence — the record is only useful if it states what would decide the question.
 * @param {Array<{ interpretation: string, evidenceFor?: EvidenceEntry[], evidenceAgainst?: EvidenceEntry[] }>} candidates
 * @returns {Array<{ interpretation: string, evidenceFor: EvidenceEntry[], evidenceAgainst: EvidenceEntry[] }>}
 */
function twoCandidates(candidates) {
  const list = candidates.map((candidate) => ({
    interpretation: candidate.interpretation,
    evidenceFor: candidate.evidenceFor ?? [],
    evidenceAgainst: candidate.evidenceAgainst ?? [],
  }));
  if (list.length < 2) {
    list.push({
      interpretation: 'The evidence is insufficient to choose an interpretation; keep the question open.',
      evidenceFor: [],
      evidenceAgainst: [],
    });
  }
  return list;
}

/**
 * @typedef {Object} JudgmentBuilder
 * @property {FrozenInputLike} input
 * @property {Record<string, unknown>} report
 * @property {string} createdAt
 * @property {JudgmentScope} scope
 * @property {JudgmentRecord[]} judgments
 * @property {Set<string>} ids
 * @property {(kind: string, finding: Record<string, unknown>) => void} addFinding
 */

/**
 * @param {string} kind
 * @param {Record<string, unknown>} finding
 * @param {Record<string, TriggerResult>} triggers
 * @returns {void}
 */
function addTriggerFinding(kind, finding, triggers) {
  if (triggers[kind] === undefined) {
    triggers[kind] = { detected: false, count: 0, findings: [], judgmentIds: [] };
  }
  triggers[kind].findings.push(finding);
  triggers[kind].count = triggers[kind].findings.length;
  triggers[kind].detected = true;
}

/**
 * Builds the deterministic open-judgment records from the mechanical findings and the report's
 * semantic structure.
 *
 * @param {Object} options
 * @param {FrozenInputLike} options.input
 * @param {Record<string, unknown>} options.report
 * @param {CitationResult[]} options.citations
 * @param {ClaimResult[]} options.claims
 * @param {Array<Record<string, unknown>>} options.identityFindings
 * @param {Array<Record<string, unknown>>} options.agreementFindings
 * @param {Array<Record<string, unknown>>} options.completenessFindings
 * @param {string} options.createdAt
 * @param {JudgmentScope} options.scope
 * @returns {JudgmentRecord[]}
 */
function buildJudgments(options) {
  const { input, report, citations, claims, createdAt } = options;
  const scope = /** @type {JudgmentScope} */ (options.scope);
  /** @type {JudgmentRecord[]} */
  const judgments = [];
  /** @type {Set<string>} */
  const ids = new Set();
  /** @type {Map<string, ClaimResult>} */
  const claimById = new Map(claims.map((claim) => [claim.claimId, claim]));
  const taskStatusById = new Map(input.snapshot.tasks.map((task) => [String(task.id), stringOf(task.status, '')]));
  const themeById = new Map(arrayOf(report.themes).filter(isRecord).map((theme) => [stringOf(theme.id, ''), theme]));

  /**
   * @param {Omit<Parameters<typeof createJudgment>[0], 'createdAt'|'scope'>} spec
   * @returns {void}
   */
  const push = (spec) => {
    const record = createJudgment({ ...spec, createdAt, scope });
    if (ids.has(record.judgmentId)) return;
    ids.add(record.judgmentId);
    judgments.push(record);
  };

  /**
   * @param {string} taskId
   * @returns {EvidenceEntry[]}
   */
  const taskCitations = (taskId) => citations
    .filter((citation) => citation.taskId === taskId && citation.status === 'supported')
    .slice(0, 3)
    .map(citationEvidence);

  // 1. invalid citations: every rejected / downgraded reference is an open question.
  for (const citation of citations.filter((entry) => entry.status !== 'supported')) {
    const impactedClaim = citation.ownerClaimId !== null && claimById.has(citation.ownerClaimId) ? [citation.ownerClaimId] : [];
    const impactedTheme = citation.ownerThemeId !== null ? [citation.ownerThemeId] : [];
    push({
      trigger: {
        kind: citation.findings.some((finding) => finding.kind === 'task-identity') ? 'task-identity' : 'invalid-citation',
        key: `citation:${citation.citationPath}`,
        detail: citation.findings.map((finding) => finding.detail).join('; '),
      },
      question: `Can the citation at ${citation.citationPath} (${citation.taskId}#${citation.section}) be presented as evidence after it was ${citation.status}?`,
      candidates: twoCandidates([
        {
          interpretation: 'The semantic claim stands; the citation is stale and must be re-resolved against the current frozen excerpt.',
          evidenceFor: [citationEvidence(citation)],
          evidenceAgainst: citation.findings.map((finding) => mechanicalEvidence(citation.taskId, finding.detail)),
        },
        {
          interpretation: 'The frozen input changed under the report, so the claim has no valid evidence until the report is regenerated.',
          evidenceFor: citation.findings.map((finding) => mechanicalEvidence(citation.taskId, finding.detail)),
          evidenceAgainst: taskCitations(citation.taskId),
        },
        {
          interpretation: 'The citation was synthesised (unknown task or section) and the claim must be withdrawn.',
          evidenceFor: citation.findings.map((finding) => mechanicalEvidence(citation.taskId, finding.detail)),
          evidenceAgainst: [],
        },
      ]),
      positiveEvidence: [citationEvidence(citation)],
      negativeEvidence: citation.findings.map((finding) => mechanicalEvidence(citation.taskId, finding.detail)),
      impactedClaims: impactedClaim,
      impactedThemes: impactedTheme,
      expiry: { kind: 'snapshot', at: null, note: 'open until the frozen snapshot or the citation is regenerated' },
    });
  }

  // 2. task identity / mechanical conflicts: which value is the fact?
  for (const finding of [...options.identityFindings, ...options.agreementFindings]) {
    if (finding.severity !== 'reject') continue;
    const taskId = typeof finding.taskId === 'string' ? finding.taskId : null;
    const kind = stringOf(finding.kind, 'unknown');
    push({
      trigger: {
        kind: kind === 'unknown-task' || kind === 'missing-task' || kind === 'missing-source' || kind === 'source-hash' ? 'task-identity' : 'mechanical-conflict',
        key: `mechanical:${kind}:${taskId ?? 'report'}:${stringOf(finding.where, '')}`,
        detail: stringOf(finding.detail, kind),
      },
      question: taskId === null
        ? `Which source is authoritative for the ${kind} disagreement between the semantic report and the frozen input?`
        : `Is the semantic value or the frozen mechanical value the fact for ${taskId} (${kind})?`,
      candidates: twoCandidates([
        {
          interpretation: taskId === null
            ? 'The frozen input is authoritative; the semantic report must be regenerated.'
            : `The frozen mechanical record for ${taskId} is authoritative (${stringOf(finding.mechanical, 'mechanical value')}); the semantic value (${stringOf(finding.semantic, 'semantic value')}) is interpretation.`,
          evidenceFor: [mechanicalEvidence(taskId, stringOf(finding.detail, kind))],
          evidenceAgainst: [modelEvidence(taskId, 'the semantic report asserted a different value')],
        },
        {
          interpretation: 'A newer semantic run superseded the frozen input; the report should be regenerated from that newer snapshot before either value is used.',
          evidenceFor: [modelEvidence(taskId, stringOf(finding.semantic, 'semantic value'))],
          evidenceAgainst: [mechanicalEvidence(taskId, 'the only immutable source available is the frozen snapshot')],
        },
      ]),
      positiveEvidence: [mechanicalEvidence(taskId, stringOf(finding.detail, kind))],
      negativeEvidence: [modelEvidence(taskId, stringOf(finding.semantic, 'semantic value'))],
      impactedClaims: [],
      impactedThemes: [],
      expiry: { kind: 'snapshot', at: null, note: 'open until the frozen input and report agree' },
    });
  }

  // 3. evidence conflicts already recorded by the generator.
  if (isRecord(report.semanticVsMechanical)) {
    for (const conflict of arrayOf(report.semanticVsMechanical.conflicts).filter(isRecord)) {
      const claimId = stringOf(conflict.claimId, '');
      const taskIdMatch = /^status-(.+)$/.exec(claimId);
      const taskId = taskIdMatch === null ? null : taskIdMatch[1];
      push({
        trigger: {
          kind: 'evidence-conflict',
          key: `conflict:${claimId}`,
          detail: `${stringOf(conflict.semantic, '')} vs ${stringOf(conflict.mechanical, '')}`,
        },
        question: `Can the semantic claim behind ${claimId} be presented as fact when it contradicts the mechanical record?`,
        candidates: twoCandidates([
          {
            interpretation: 'The mechanical record wins; the semantic statement is an interpretation and must be labelled as such.',
            evidenceFor: [mechanicalEvidence(taskId, stringOf(conflict.mechanical, 'mechanical fact'))],
            evidenceAgainst: [modelEvidence(taskId, stringOf(conflict.semantic, 'semantic claim'))],
          },
          {
            interpretation: 'The semantic claim is a newer observation and the mechanical record is stale; evidence from a new run is needed to decide.',
            evidenceFor: [modelEvidence(taskId, stringOf(conflict.semantic, 'semantic claim'))],
            evidenceAgainst: [mechanicalEvidence(taskId, stringOf(conflict.mechanical, 'mechanical fact'))],
          },
        ]),
        positiveEvidence: [mechanicalEvidence(taskId, stringOf(conflict.mechanical, 'mechanical fact'))],
        negativeEvidence: [modelEvidence(taskId, stringOf(conflict.semantic, 'semantic claim'))],
        impactedClaims: claimById.has(claimId) ? [claimId] : [],
        impactedThemes: [],
        expiry: { kind: 'snapshot', at: null, note: 'open until a newer run resolves the contradiction' },
      });
    }
  }

  // 4. claims with no admissible evidence.
  for (const claim of claims.filter((entry) => entry.status === 'insufficient-evidence')) {
    const taskId = claim.taskId;
    push({
      trigger: {
        kind: 'insufficient-evidence',
        key: `claim:${claim.claimId}`,
        detail: `${claim.claimId} has no admissible evidence reference`,
      },
      question: `Can claim ${claim.claimId} on ${taskId} be presented as a fact without admissible evidence?`,
      candidates: twoCandidates([
        {
          interpretation: 'The claim is an interpretation without evidence and must be marked unqualified.',
          evidenceFor: [mechanicalEvidence(taskId, 'no citation resolved for this claim')],
          evidenceAgainst: [modelEvidence(taskId, 'the model asserted the claim')],
        },
        {
          interpretation: 'The claim cites a section that exists but was not attached; attaching it may support the claim.',
          evidenceFor: [modelEvidence(taskId, 'a semantic claim normally carries at least one evidence reference')],
          evidenceAgainst: [mechanicalEvidence(taskId, 'the report carries zero references for this claim')],
        },
      ]),
      positiveEvidence: [modelEvidence(taskId, 'the model asserted the claim')],
      negativeEvidence: [mechanicalEvidence(taskId, 'no evidence reference was emitted')],
      impactedClaims: [claim.claimId],
      impactedThemes: [],
      expiry: { kind: 'snapshot', at: null, note: 'open until evidence is attached or the claim is withdrawn' },
    });
  }

  // 5. ambiguous theme boundary: a task claimed by more than one theme.
  /** @type {Map<string, string[]>} */
  const themesByTask = new Map();
  for (const theme of arrayOf(report.themes).filter(isRecord)) {
    for (const taskId of stringsOf(theme.taskIds)) {
      themesByTask.set(taskId, [...(themesByTask.get(taskId) ?? []), stringOf(theme.key, '')]);
    }
  }
  for (const [taskId, themeKeys] of [...themesByTask.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    if (themeKeys.length < 2) continue;
    const relationships = themeKeys.map((key) => {
      const theme = arrayOf(report.themes).filter(isRecord).find((candidate) => candidate.key === key);
      return stringOf(theme?.relationship, 'unknown');
    });
    push({
      trigger: {
        kind: relationships.length === 2 && relationships[0] !== relationships[1] ? 'ambiguous-theme' : 'ownership',
        key: `overlap:${taskId}`,
        detail: `${taskId} is a member of themes ${themeKeys.join(', ')} (relationships ${relationships.join(', ')})`,
      },
      question: `Which theme owns ${taskId}, and is its relationship ${relationships.join(' or ')}?`,
      candidates: twoCandidates([
        ...themeKeys.map((key, index) => ({
          interpretation: `${taskId} belongs only to theme ${key} (${relationships[index]}).`,
          evidenceFor: taskCitations(taskId),
          evidenceAgainst: [
            modelEvidence(taskId, `theme ${themeKeys[(index + 1) % themeKeys.length]} also lists ${taskId}`),
          ],
        })),
        {
          interpretation: `${taskId} legitimately spans both themes; the report should state the shared boundary.`,
          evidenceFor: taskCitations(taskId),
          evidenceAgainst: [mechanicalEvidence(taskId, 'a task is expected to have one development thread in the timeline')],
        },
      ]),
      positiveEvidence: taskCitations(taskId),
      negativeEvidence: [mechanicalEvidence(taskId, `the task is claimed by ${themeKeys.length} themes`)],
      impactedClaims: [],
      impactedThemes: themeKeys
        .map((key) => arrayOf(report.themes).filter(isRecord).find((theme) => theme.key === key))
        .map((theme) => stringOf(theme?.id, ''))
        .filter((id) => id !== ''),
      expiry: { kind: 'snapshot', at: null, note: 'open until theme membership is adjudicated' },
    });
  }

  // 6. ownership: taskSemantics names a theme that does not exist, or the membership disagrees.
  const themeKeyKnown = new Set(arrayOf(report.themes).filter(isRecord).map((theme) => stringOf(theme.key, '')));
  for (const entry of arrayOf(report.taskSemantics).filter(isRecord)) {
    const taskId = stringOf(entry.taskId, '');
    const unknown = stringsOf(entry.themeKeys).filter((key) => !themeKeyKnown.has(key));
    if (unknown.length > 0) {
      push({
        trigger: { kind: 'ownership', key: `ownership:${taskId}:unknown-theme`, detail: `taskSemantics names unknown themes ${unknown.join(', ')}` },
        question: `Does ${taskId} belong to ${unknown.join(', ')}, a theme that has no boundary in the report?`,
        candidates: twoCandidates([
          {
            interpretation: 'The task belongs to an unstated theme; the synthesis pass dropped its boundary.',
            evidenceFor: [modelEvidence(taskId, `taskSemantics.themeKeys lists ${unknown.join(', ')}`)],
            evidenceAgainst: [mechanicalEvidence(taskId, 'the report has no theme with that key')],
          },
          {
            interpretation: 'The theme key is stale and the task should be reassigned to an existing theme.',
            evidenceFor: taskCitations(taskId),
            evidenceAgainst: [modelEvidence(taskId, 'no existing theme claims the task')],
          },
        ]),
        positiveEvidence: [modelEvidence(taskId, `taskSemantics.themeKeys lists ${unknown.join(', ')}`)],
        negativeEvidence: [mechanicalEvidence(taskId, 'the report theme set does not contain that key')],
        impactedClaims: arrayOf(entry.claims).filter(isRecord).map((claim) => stringOf(claim.claimId, '')).filter((id) => id !== ''),
        impactedThemes: [],
        expiry: { kind: 'snapshot', at: null, note: 'open until the theme set and task membership agree' },
      });
    }
    const memberThemeIds = arrayOf(report.themes).filter(isRecord)
      .filter((theme) => stringsOf(theme.taskIds).includes(taskId))
      .map((theme) => stringOf(theme.id, ''));
    const memberThemeKeys = arrayOf(report.themes).filter(isRecord)
      .filter((theme) => stringsOf(theme.taskIds).includes(taskId))
      .map((theme) => stringOf(theme.key, ''));
    const missingKeys = memberThemeKeys.filter((key) => !stringsOf(entry.themeKeys).includes(key));
    if (missingKeys.length > 0) {
      push({
        trigger: { kind: 'ownership', key: `ownership:${taskId}:membership`, detail: `theme membership adds ${missingKeys.join(', ')} not listed in taskSemantics.themeKeys` },
        question: `Who owns ${taskId}: the synthesis theme membership or the per-task extraction, which disagree?`,
        candidates: twoCandidates([
          {
            interpretation: 'The synthesis pass owns the grouping; taskSemantics.themeKeys is an incomplete extraction.',
            evidenceFor: memberThemeIds.filter((id) => id !== '').map((id) => mechanicalEvidence(taskId, `theme ${id} lists the task`)),
            evidenceAgainst: [modelEvidence(taskId, `taskSemantics.themeKeys is ${stringsOf(entry.themeKeys).join(', ') || 'empty'}`)],
          },
          {
            interpretation: 'The per-task extraction owns the grouping; the synthesis pass over-merged.',
            evidenceFor: [modelEvidence(taskId, `taskSemantics.themeKeys is ${stringsOf(entry.themeKeys).join(', ') || 'empty'}`)],
            evidenceAgainst: memberThemeIds.filter((id) => id !== '').map((id) => mechanicalEvidence(taskId, `theme ${id} lists the task`)),
          },
        ]),
        positiveEvidence: [modelEvidence(taskId, `synthesis places the task in ${missingKeys.join(', ')}`)],
        negativeEvidence: [modelEvidence(taskId, `taskSemantics.themeKeys omits ${missingKeys.join(', ')}`)],
        impactedClaims: arrayOf(entry.claims).filter(isRecord).map((claim) => stringOf(claim.claimId, '')).filter((id) => id !== ''),
        impactedThemes: memberThemeIds.filter((id) => themeById.has(id)),
        expiry: { kind: 'snapshot', at: null, note: 'open until extraction and synthesis agree' },
      });
    }
  }

  // 7. completion scope: a done task whose stated boundary is broader than its status.
  for (const entry of arrayOf(report.taskSemantics).filter(isRecord)) {
    const taskId = stringOf(entry.taskId, '');
    const status = stringOf(entry.status, '');
    const development = isRecord(entry.development) ? entry.development : {};
    const boundary = stringOf(development.currentBoundary, '');
    const openItemIds = stringsOf(entry.openItemIds);
    const pendingOpenItems = arrayOf(report.openItems).filter(isRecord)
      .filter((item) => openItemIds.includes(stringOf(item.id, '')) && item.status === 'pending-verification');
    const boundaryLooksIncomplete = /未完成|not[- ]?evaluated|not evaluated|unverified|pending|未验证|remains?/i.test(boundary);
    if (!(status === 'done' && (boundaryLooksIncomplete || pendingOpenItems.length > 0))) continue;
    push({
      trigger: {
        kind: 'completion-scope',
        key: `completion:${taskId}`,
        detail: `task status is done while its stated boundary or open items indicate unfinished domain work`,
      },
      question: `Is ${taskId} complete at the task scope, or does its stated boundary mean the surrounding domain remains unfinished?`,
      candidates: twoCandidates([
        {
          interpretation: 'The task is done; the unfinished wording refers to a broader domain that is out of scope for the task.',
          evidenceFor: [mechanicalEvidence(taskId, `frozen status is ${status || 'unknown'}`)],
          evidenceAgainst: [modelEvidence(taskId, `currentBoundary: ${boundary}`)],
        },
        {
          interpretation: 'The task is not done for its own scope; the boundary says verification is still pending.',
          evidenceFor: [modelEvidence(taskId, `currentBoundary: ${boundary}`), ...pendingOpenItems.map((item) => modelEvidence(taskId, `open item ${stringOf(item.id, '')} is pending verification`))],
          evidenceAgainst: [mechanicalEvidence(taskId, `frozen status is ${status || 'unknown'}`)],
        },
      ]),
      positiveEvidence: [mechanicalEvidence(taskId, `frozen status is ${status || 'unknown'}`)],
      negativeEvidence: [modelEvidence(taskId, `currentBoundary: ${boundary}`)],
      impactedClaims: arrayOf(entry.claims).filter(isRecord).map((claim) => stringOf(claim.claimId, '')).filter((id) => id !== ''),
      impactedThemes: arrayOf(report.themes).filter(isRecord)
        .filter((theme) => stringsOf(theme.taskIds).includes(taskId))
        .map((theme) => stringOf(theme.id, ''))
        .filter((id) => id !== ''),
      expiry: { kind: 'snapshot', at: null, note: 'open until the domain boundary is adjudicated' },
    });
  }

  // 8. unorderable time.
  for (const entry of arrayOf(report.taskSemantics).filter(isRecord)) {
    const taskId = stringOf(entry.taskId, '');
    if (entry.lastEventAt !== null || taskStatusById.get(taskId) === undefined) continue;
    push({
      trigger: { kind: 'unorderable-time', key: `time:${taskId}`, detail: `${taskId} has no status-transition timestamp` },
      question: `Where does ${taskId} belong in the timeline when its last event time is unknown?`,
      candidates: twoCandidates([
        {
          interpretation: 'Place the task using the filesystem mtime fallback and record that the placement is approximate.',
          evidenceFor: [mechanicalEvidence(taskId, `timeSource is ${stringOf(entry.timeSource, 'unknown')}`)],
          evidenceAgainst: [mechanicalEvidence(taskId, 'the frozen snapshot has no status-transition timestamp')],
        },
        {
          interpretation: 'Leave the task out of the chronological ordering and list it as an unorderable event.',
          evidenceFor: [mechanicalEvidence(taskId, 'no history timestamp exists')],
          evidenceAgainst: taskCitations(taskId),
        },
      ]),
      positiveEvidence: [mechanicalEvidence(taskId, 'lastEventAt is null')],
      negativeEvidence: [mechanicalEvidence(taskId, `timeSource is ${stringOf(entry.timeSource, 'unknown')}`)],
      impactedClaims: [],
      impactedThemes: [],
      expiry: { kind: 'snapshot', at: null, note: 'open until a transition timestamp exists' },
    });
  }

  // 9. truncation and read errors.
  if (options.completenessFindings.some((finding) => finding.kind === 'truncation')
    || (isRecord(input.baseline.incompleteInput) && input.baseline.incompleteInput.truncated === true)) {
    const omitted = isRecord(input.baseline.incompleteInput) ? numberOf(input.baseline.incompleteInput.rootsOmitted) : 0;
    push({
      trigger: { kind: 'truncation', key: 'truncation', detail: `the frozen window omitted ${omitted} root task(s)` },
      question: 'Does the report describe the whole domain or only the bounded task selection that was frozen?',
      candidates: twoCandidates([
        {
          interpretation: 'The report covers only the bounded selection; every summary must be qualified as partial.',
          evidenceFor: [mechanicalEvidence(null, `truncated=true, rootsOmitted=${omitted}`)],
          evidenceAgainst: [modelEvidence(null, 'the semantic prose describes the domain as a whole')],
        },
        {
          interpretation: 'The omitted roots are irrelevant to these themes, so the domain conclusions still hold.',
          evidenceFor: [],
          evidenceAgainst: [mechanicalEvidence(null, 'the omitted roots were never inspected')],
        },
      ]),
      positiveEvidence: [mechanicalEvidence(null, `truncated=true, rootsOmitted=${omitted}`)],
      negativeEvidence: [mechanicalEvidence(null, 'the report cannot cite the omitted tasks')],
      impactedClaims: [],
      impactedThemes: [],
      expiry: { kind: 'snapshot', at: null, note: 'open until a complete window is frozen' },
    });
  }
  for (const [index, readError] of arrayOf(isRecord(input.baseline.incompleteInput) ? input.baseline.incompleteInput.readErrors : []).entries()) {
    if (!isRecord(readError)) continue;
    push({
      trigger: { kind: 'incomplete-input', key: `read-error:${index}`, detail: stringOf(readError.kind, 'read-error') },
      question: `Can the report be complete when frozen input entry #${index + 1} could not be read?`,
      candidates: twoCandidates([
        {
          interpretation: 'The report is incomplete for the affected task and must say so.',
          evidenceFor: [mechanicalEvidence(null, JSON.stringify(readError))],
          evidenceAgainst: [modelEvidence(null, 'the semantic pass may have inferred the missing content')],
        },
        {
          interpretation: 'The read error is irrelevant to the reported themes.',
          evidenceFor: [],
          evidenceAgainst: [mechanicalEvidence(null, 'the missing input was never available to the semantic pass')],
        },
      ]),
      positiveEvidence: [mechanicalEvidence(null, JSON.stringify(readError))],
      negativeEvidence: [mechanicalEvidence(null, 'the missing task has no citation in the report')],
      impactedClaims: [],
      impactedThemes: [],
      expiry: { kind: 'snapshot', at: null, note: 'open until the input is re-frozen' },
    });
  }

  // 10. explicit model uncertainty: items the report itself marks pending verification.
  for (const item of arrayOf(report.openItems).filter(isRecord)) {
    if (item.status !== 'pending-verification') continue;
    const taskIds = stringsOf(item.taskIds);
    push({
      trigger: {
        kind: 'uncertain-input',
        key: `uncertain:${stringOf(item.id, '')}`,
        detail: `${stringOf(item.category, 'open-item')} on ${taskIds.join(', ') || 'the report'}`,
      },
      question: stringOf(item.question, `Is ${stringOf(item.id, '')} resolved, or does it remain pending verification?`),
      candidates: twoCandidates([
        {
          interpretation: 'The item is genuinely unknown and must stay pending verification; it is neither done nor failed.',
          evidenceFor: [modelEvidence(taskIds[0] ?? null, stringOf(item.reason, stringOf(item.category, 'open')))],
          evidenceAgainst: [mechanicalEvidence(taskIds[0] ?? null, `frozen status is ${taskIds.map((id) => taskStatusById.get(id) ?? 'unknown').join(', ') || 'unknown'}`)],
        },
        {
          interpretation: 'The item was resolved outside the frozen window; a newer run is required to confirm it.',
          evidenceFor: [],
          evidenceAgainst: [modelEvidence(taskIds[0] ?? null, 'no resolution evidence exists in the frozen input')],
        },
      ]),
      positiveEvidence: [modelEvidence(taskIds[0] ?? null, stringOf(item.question, 'pending verification'))],
      negativeEvidence: [mechanicalEvidence(taskIds[0] ?? null, `frozen status is ${taskIds.map((id) => taskStatusById.get(id) ?? 'unknown').join(', ') || 'unknown'}`)],
      impactedClaims: [],
      impactedThemes: [],
      expiry: { kind: 'time', at: null, note: 'open until a run supplies verification evidence' },
    });
  }

  return judgments;
}

// ── orchestration ──────────────────────────────────────────────────────────────────────────

/**
 * Determines whether each claim may be presented as an unqualified fact.
 * @param {FrozenInputLike} input
 * @param {Record<string, unknown>} report
 * @param {CitationResult[]} citations
 * @param {boolean} mechanicalOk
 * @param {boolean} inputComplete
 * @returns {ClaimResult[]}
 */
function evaluateClaims(input, report, citations, mechanicalOk, inputComplete) {
  /** @type {ClaimResult[]} */
  const claims = [];
  const statusByTask = new Map();
  for (const entry of arrayOf(report.taskSemantics).filter(isRecord)) {
    statusByTask.set(stringOf(entry.taskId, ''), stringOf(entry.status, ''));
  }
  const incomplete = isRecord(input.baseline.incompleteInput) ? input.baseline.incompleteInput : {};
  const missingTimestamps = new Set(stringsOf(incomplete.missingHistoryTimestamps));
  for (const task of arrayOf(report.taskSemantics).filter(isRecord)) {
    const taskId = stringOf(task.taskId, '');
    for (const claim of arrayOf(task.claims).filter(isRecord)) {
      const claimId = stringOf(claim.claimId, '');
      const refs = citations.filter((citation) => citation.ownerClaimId === claimId);
      /** @type {ClaimResult['qualifications']} */
      const qualifications = [];
      let status = /** @type {ClaimResult['status']} */ ('supported');
      if (refs.length === 0) {
        status = 'insufficient-evidence';
        qualifications.push({ kind: 'insufficient-evidence', detail: 'the claim carries no evidence reference' });
      } else if (refs.some((citation) => citation.status === 'rejected')) {
        status = 'downgraded';
        qualifications.push({ kind: 'invalid-citation', detail: 'at least one cited evidence reference was rejected' });
      } else if (refs.some((citation) => citation.status === 'downgraded')) {
        status = 'downgraded';
        qualifications.push({ kind: 'locator-drift', detail: 'at least one cited locator does not match the frozen section' });
      }
      if (!inputComplete) {
        qualifications.push({ kind: 'incomplete-input', detail: 'the frozen input is incomplete; no claim is an unqualified fact' });
      }
      if (!mechanicalOk) {
        qualifications.push({ kind: 'mechanical-conflict', detail: 'a mechanical conflict exists elsewhere in the report' });
      }
      if (missingTimestamps.has(taskId)) {
        qualifications.push({ kind: 'unorderable-time', detail: `task ${taskId} has no status-transition timestamp` });
      }
      const statusValue = statusByTask.get(taskId);
      if (statusValue === 'needs-human' || statusValue === '' || statusValue === undefined) {
        qualifications.push({ kind: 'uncertain-status', detail: `task ${taskId} is ${statusValue === '' || statusValue === undefined ? 'unknown' : statusValue}, not done` });
      }
      // A claim on a task with any pending-verification open item is not an unqualified fact.
      const task = arrayOf(report.taskSemantics).filter(isRecord).find((entry) => entry.taskId === taskId);
      const openItemIds = task === undefined ? [] : stringsOf(task.openItemIds);
      const hasPending = arrayOf(report.openItems).filter(isRecord).some(
        (item) => openItemIds.includes(stringOf(item.id, '')) && item.status === 'pending-verification',
      );
      if (hasPending) {
        qualifications.push({ kind: 'pending-verification', detail: `task ${taskId} has an open item pending verification` });
      }
      claims.push({
        claimId,
        taskId,
        status,
        qualified: qualifications.length === 0,
        qualifications,
        citationStatuses: refs.map((citation) => citation.status),
      });
    }
  }
  claims.sort((a, b) => compareStrings(a.claimId, b.claimId));
  return claims;
}

/**
 * @param {Record<string, unknown>} report
 * @param {string[]} openTaskStatuses
 * @param {boolean} inputComplete
 * @returns {ValidationDocument['themes']}
 */
function evaluateThemes(report, openTaskStatuses, inputComplete) {
  /** @type {ValidationDocument['themes']} */
  const result = [];
  const openItems = arrayOf(report.openItems).filter(isRecord);
  for (const theme of arrayOf(report.themes).filter(isRecord)) {
    /** @type {Array<{ kind: string, detail: string }>} */
    const qualifications = [];
    const statuses = stringsOf(theme.taskIds).map((taskId) => openTaskStatuses.find((entry) => entry.startsWith(`${taskId}=`))?.split('=')[1] ?? 'unknown');
    if (theme.domainCompletion === 'complete') {
      if (statuses.some((status) => status !== 'done')) {
        qualifications.push({ kind: 'open-member', detail: 'an open member task remains in the theme' });
      }
      if (openItems.some((item) => item.status === 'pending-verification' && stringsOf(item.taskIds).some((taskId) => stringsOf(theme.taskIds).includes(taskId)))) {
        qualifications.push({ kind: 'pending-verification', detail: 'a theme member has an item pending verification' });
      }
      if (!inputComplete) {
        qualifications.push({ kind: 'incomplete-input', detail: 'the frozen input is incomplete' });
      }
    }
    if (theme.mechanicalAlignment === 'conflicts') {
      qualifications.push({ kind: 'mechanical-conflict', detail: 'the theme basis conflicts with the mechanical record' });
    }
    result.push({
      themeId: stringOf(theme.id, ''),
      key: stringOf(theme.key, ''),
      domainCompletion: stringOf(theme.domainCompletion, 'unknown'),
      qualified: qualifications.length === 0,
      qualifications,
    });
  }
  return result;
}

/**
 * Validates a semantic report against the frozen input it was generated from, and returns the
 * machine-readable validation document plus the deterministic open judgment records.
 *
 * @param {unknown} inputValue
 * @param {unknown} reportValue
 * @param {{ now?: string }} [options]
 * @returns {ValidationDocument}
 */
export function validateClaims(inputValue, reportValue, options = {}) {
  const input = asFrozenInput(inputValue);
  const report = asReport(reportValue);
  const now = options.now ?? new Date().toISOString();
  const snapshotHash = stringOf(input.snapshot.snapshotHash, '');
  const inputHash = stringOf(input.inputHash, '');

  /** @type {Record<string, TriggerResult>} */
  const triggers = {};
  for (const kind of TRIGGER_KINDS) triggers[kind] = { detected: false, count: 0, findings: [], judgmentIds: [] };

  const schemaResult = validateReport(report);
  const schemaFindings = schemaResult.errors.map((error) => ({ kind: 'schema', severity: 'reject', detail: error }));
  for (const finding of schemaFindings) addTriggerFinding('schema', finding, triggers);

  // A schema-invalid document cannot be walked safely; report the schema verdict and stop.
  if (!schemaResult.ok) {
    return finishDocument({
      input,
      report,
      now,
      snapshotHash,
      inputHash,
      checks: {
        schema: { ok: false, findings: schemaFindings },
        taskIdentity: { ok: false, findings: [] },
        locator: { ok: false, findings: [] },
        excerptHash: { ok: false, findings: [] },
        mechanicalAgreement: { ok: false, findings: [] },
        snapshotCompleteness: { ok: false, findings: [] },
      },
      triggers,
      citations: [],
      claims: [],
      themes: [],
      judgments: [],
      // The schema judgment is the only one reachable here; it is built by finishDocument.
      schemaJudgment: { findings: schemaFindings },
    });
  }

  const citations = collectCitations(input, report);
  const identityFindings = checkTaskIdentity(input, report);
  const agreementFindings = checkMechanicalAgreement(input, report);
  const completenessFindings = checkSnapshotCompleteness(input, report);

  for (const citation of citations) {
    for (const finding of citation.findings) {
      addTriggerFinding(finding.kind, {
        citationPath: citation.citationPath,
        taskId: citation.taskId,
        section: citation.section,
        severity: finding.severity,
        detail: finding.detail,
      }, triggers);
    }
  }
  for (const finding of identityFindings) addTriggerFinding('task-identity', finding, triggers);
  for (const finding of agreementFindings) addTriggerFinding('mechanical-conflict', finding, triggers);
  for (const finding of completenessFindings) addTriggerFinding(stringOf(finding.kind, 'incomplete-input'), finding, triggers);

  const mechanicalOk = citations.every((citation) => citation.status === 'supported')
    && identityFindings.every((finding) => finding.severity !== 'reject')
    && agreementFindings.length === 0;
  const inputComplete = isRecord(input.baseline.incompleteInput)
    ? input.baseline.incompleteInput.hasReadErrors !== true
      && arrayOf(input.baseline.incompleteInput.readErrors).length === 0
      && input.baseline.incompleteInput.truncated !== true
    : true;

  const claims = evaluateClaims(input, report, citations, mechanicalOk, inputComplete);
  const openTaskStatuses = arrayOf(report.taskSemantics).filter(isRecord)
    .map((entry) => `${stringOf(entry.taskId, '')}=${stringOf(entry.status, '')}`);
  const themes = evaluateThemes(report, openTaskStatuses, inputComplete);

  const scope = /** @type {JudgmentScope} */ ({
    snapshotHash,
    inputHash,
    taskIds: input.snapshot.tasks.map((task) => stringOf(task.id, '')).sort(compareStrings),
    themeIds: arrayOf(report.themes).filter(isRecord).map((theme) => stringOf(theme.id, '')).sort(compareStrings),
  });
  const judgments = buildJudgments({
    input,
    report,
    citations,
    claims,
    identityFindings,
    agreementFindings,
    completenessFindings,
    createdAt: now,
    scope,
  });
  for (const judgment of judgments) {
    const kind = judgment.creationTrigger.kind;
    if (triggers[kind] === undefined) {
      triggers[kind] = { detected: false, count: 0, findings: [], judgmentIds: [] };
    }
    triggers[kind].detected = true;
    triggers[kind].judgmentIds.push(judgment.judgmentId);
    triggers[kind].count = Math.max(triggers[kind].count, triggers[kind].findings.length, triggers[kind].judgmentIds.length);
  }
  for (const trigger of Object.values(triggers)) trigger.judgmentIds.sort(compareStrings);

  return finishDocument({
    input,
    report,
    now,
    snapshotHash,
    inputHash,
    checks: {
      schema: { ok: true, findings: [] },
      taskIdentity: { ok: identityFindings.every((finding) => finding.severity !== 'reject'), findings: identityFindings },
      locator: {
        ok: citations.every((citation) => citation.checks.taskKnown && citation.checks.sectionFound),
        findings: citations.flatMap((citation) => citation.findings.filter((finding) => finding.kind === 'locator').map((finding) => ({ ...finding, citationPath: citation.citationPath, taskId: citation.taskId }))),
      },
      excerptHash: {
        ok: citations.every((citation) => citation.checks.excerptHashMatches && citation.checks.excerptRecomputes),
        findings: citations.flatMap((citation) => citation.findings.filter((finding) => finding.kind === 'excerpt-hash').map((finding) => ({ ...finding, citationPath: citation.citationPath, taskId: citation.taskId }))),
      },
      mechanicalAgreement: { ok: agreementFindings.length === 0, findings: agreementFindings },
      snapshotCompleteness: { ok: completenessFindings.length === 0, findings: completenessFindings },
    },
    triggers,
    citations,
    claims,
    themes,
    judgments,
  });
}

/**
 * @param {Object} options
 * @param {FrozenInputLike} options.input
 * @param {Record<string, unknown>} options.report
 * @param {string} options.now
 * @param {string} options.snapshotHash
 * @param {string} options.inputHash
 * @param {ValidationDocument['checks']} options.checks
 * @param {Record<string, TriggerResult>} options.triggers
 * @param {CitationResult[]} options.citations
 * @param {ClaimResult[]} options.claims
 * @param {ValidationDocument['themes']} options.themes
 * @param {JudgmentRecord[]} options.judgments
 * @param {{ findings: Array<Record<string, unknown>> }} [options.schemaJudgment]
 * @returns {ValidationDocument}
 */
function finishDocument(options) {
  /** @type {JudgmentRecord[]} */
  let judgments = options.judgments;
  if (options.schemaJudgment !== undefined) {
    const failed = options.schemaJudgment.findings;
    const scope = /** @type {JudgmentScope} */ ({
      snapshotHash: options.snapshotHash,
      inputHash: options.inputHash,
      taskIds: options.input.snapshot.tasks.map((task) => stringOf(task.id, '')).sort(compareStrings),
      themeIds: [],
    });
    judgments = [createJudgment({
      createdAt: options.now,
      trigger: {
        kind: 'schema',
        key: 'schema',
        detail: failed.map((finding) => stringOf(finding.detail, 'schema error')).join('; '),
      },
      question: 'Is the report usable as evidence at all when it does not conform to the versioned schema?',
      candidates: twoCandidates([
        {
          interpretation: 'The report must not be consumed; the schema violation makes every claim unverifiable.',
          evidenceFor: failed.map((finding) => modelEvidence(null, stringOf(finding.detail, 'schema error'))),
          evidenceAgainst: [],
        },
        {
          interpretation: 'The violation is cosmetic and a later run can repair it without changing the semantics.',
          evidenceFor: [],
          evidenceAgainst: failed.map((finding) => modelEvidence(null, stringOf(finding.detail, 'schema error'))),
        },
      ]),
      positiveEvidence: failed.map((finding) => modelEvidence(null, stringOf(finding.detail, 'schema error'))),
      negativeEvidence: [mechanicalEvidence(null, 'the report schema is part of the stage contract')],
      impactedClaims: [],
      impactedThemes: [],
      scope,
      expiry: { kind: 'snapshot', at: null, note: 'open until the report conforms to the schema' },
    })];
    options.triggers.schema = {
      detected: true,
      count: failed.length,
      findings: failed,
      judgmentIds: [judgments[0].judgmentId],
    };
  }
  const checks = options.checks;
  const mechanicalOk = checks.schema.ok
    && checks.taskIdentity.ok
    && checks.locator.ok
    && checks.excerptHash.ok
    && checks.mechanicalAgreement.ok;
  const inputComplete = checks.snapshotCompleteness.findings
    .every((finding) => finding.kind !== 'incomplete-input' && finding.kind !== 'truncation');
  const claimsQualifiedAsFacts = options.claims.every((claim) => claim.qualified);
  return {
    schema: VALIDATION_SCHEMA,
    schemaVersion: VALIDATION_SCHEMA_VERSION,
    generatedAt: options.now,
    snapshotHash: options.snapshotHash,
    inputHash: options.inputHash,
    reportHash: stringOf(options.report.reportHash, ''),
    mechanicalOk,
    inputComplete,
    claimsQualifiedAsFacts,
    checks,
    triggers: Object.fromEntries(Object.entries(options.triggers).sort((a, b) => compareStrings(a[0], b[0]))),
    citations: options.citations.slice().sort((a, b) => compareStrings(a.citationPath, b.citationPath)),
    claims: options.claims,
    themes: options.themes,
    judgments: judgments.slice().sort((a, b) => compareStrings(a.judgmentId, b.judgmentId)),
  };
}

// ── adversarial case runner ────────────────────────────────────────────────────────────────

/**
 * @param {unknown} value
 * @returns {value is Array<string|number|Record<string, [string, string]>>}
 */
function isPath(value) {
  return Array.isArray(value) && value.every((segment) =>
    typeof segment === 'string'
    || typeof segment === 'number'
    || (isRecord(segment) && Array.isArray(segment.where) && segment.where.length === 2));
}

/**
 * Resolves `path` against `document`, returning the parent container and the final key.
 * A `{ "where": [field, value] }` segment selects an array element.
 * @param {unknown} document
 * @param {Array<string|number|Record<string, [string, string]>>} pathValue
 * @returns {{ parent: Record<string, unknown>|unknown[], key: string|number }}
 */
function resolveParent(document, pathValue) {
  /** @type {any} */
  let node = document;
  for (let index = 0; index < pathValue.length - 1; index += 1) {
    const segment = pathValue[index];
    if (typeof segment === 'string' || typeof segment === 'number') {
      node = node[segment];
    } else {
      if (!Array.isArray(node)) throw new Error(`selector ${JSON.stringify(segment)} needs an array`);
      const [field, expected] = segment.where;
      const found = node.findIndex((item) => isRecord(item) && item[field] === expected);
      if (found < 0) throw new Error(`selector ${field}=${expected} found no element`);
      node = node[found];
    }
  }
  const last = pathValue[pathValue.length - 1];
  if (typeof last === 'object') throw new Error('the final path segment must be a key or index');
  return { parent: node, key: last };
}

/**
 * Applies one mutation to a JSON document in place.
 * @param {Record<string, unknown>} document
 * @param {{ op?: string, path: Array<string|number|Record<string, [string, string]>>, value?: unknown }} patch
 * @returns {void}
 */
export function applyPatch(document, patch) {
  if (!isPath(patch.path) || patch.path.length === 0) throw new Error('patch.path must be a non-empty path');
  const { parent, key } = resolveParent(document, patch.path);
  const op = patch.op ?? 'set';
  if (op === 'set') {
    if (Array.isArray(parent) && typeof key === 'number') {
      parent[key] = patch.value;
    } else {
      /** @type {Record<string, unknown>} */ (parent)[String(key)] = patch.value;
    }
    return;
  }
  if (op === 'append') {
    const target = Array.isArray(parent) && typeof key === 'number'
      ? parent[key]
      : /** @type {Record<string, unknown>} */ (parent)[String(key)];
    if (!Array.isArray(target)) throw new Error('append needs an array target');
    target.push(patch.value);
    return;
  }
  if (op === 'delete') {
    if (Array.isArray(parent) && typeof key === 'number') {
      parent.splice(key, 1);
    } else {
      delete /** @type {Record<string, unknown>} */ (parent)[String(key)];
    }
    return;
  }
  throw new Error(`unsupported patch op ${op}`);
}

/**
 * @param {Record<string, unknown>} report
 * @returns {void}
 */
function recomputeReportHashes(report) {
  if (isRecord(report.mechanicalBaseline)) {
    const factsHash = sha256Text(canonicalJson(report.mechanicalBaseline));
    report.mechanicalFactsHash = factsHash;
    if (isRecord(report.semanticVsMechanical)) report.semanticVsMechanical.mechanicalFactsHash = factsHash;
  }
  report.reportHash = reportHashOf(report);
}

/**
 * @typedef {Object} CaseSpec
 * @property {string} id
 * @property {string} description
 * @property {Array<{ op?: string, path: Array<string|number|Record<string, [string, string]>>, value?: unknown }>} [reportPatch]
 * @property {Array<{ op?: string, path: Array<string|number|Record<string, [string, string]>>, value?: unknown }>} [inputPatch]
 * @property {boolean} [recomputeHashes]
 * @property {{ trigger: string, citationStatus?: string, claimNotQualified?: boolean, mechanicalOk?: boolean }} expect
 */

/**
 * @param {unknown} inputValue
 * @param {unknown} reportValue
 * @param {{ schema: string, cases: CaseSpec[] }} cases
 * @param {{ now?: string, positive?: { expect?: { triggersDetected?: string[], mechanicalOk?: boolean, minJudgments?: number } } }} [options]
 * @returns {Record<string, unknown>}
 */
export function runCases(inputValue, reportValue, cases, options = {}) {
  const now = options.now ?? new Date().toISOString();
  /** @type {Record<string, unknown>} */
  const out = {
    schema: CASES_RESULT_SCHEMA,
    schemaVersion: VALIDATION_SCHEMA_VERSION,
    generatedAt: now,
    cases: [],
    allOk: true,
  };
  /** @type {Record<string, unknown>[]} */
  const results = [];

  const positive = validateClaims(inputValue, reportValue, { now });
  const positiveExpect = options.positive?.expect ?? {};
  const positiveDetected = Object.entries(positive.triggers).filter(([, trigger]) => trigger.detected).map(([kind]) => kind).sort(compareStrings);
  const positiveOk = (positiveExpect.mechanicalOk === undefined || positiveExpect.mechanicalOk === positive.mechanicalOk)
    && (positiveExpect.triggersDetected === undefined
      || positiveExpect.triggersDetected.every((kind) => positiveDetected.includes(kind)))
    && (positiveExpect.minJudgments === undefined || positive.judgments.length >= positiveExpect.minJudgments);
  results.push({
    id: 'positive',
    description: 'the committed semantic report validates mechanically and retains open judgments',
    ok: positiveOk,
    mechanicalOk: positive.mechanicalOk,
    inputComplete: positive.inputComplete,
    triggersDetected: positiveDetected,
    judgmentCount: positive.judgments.length,
    citationStatuses: positive.citations.map((citation) => citation.status),
  });

  for (const spec of cases.cases) {
    const input = JSON.parse(JSON.stringify(inputValue));
    const report = JSON.parse(JSON.stringify(reportValue));
    try {
      for (const patch of spec.inputPatch ?? []) applyPatch(input, patch);
      for (const patch of spec.reportPatch ?? []) applyPatch(report, patch);
      if (spec.recomputeHashes === true) recomputeReportHashes(report);
      const validation = validateClaims(input, report, { now });
      const trigger = validation.triggers[spec.expect.trigger];
      const detected = trigger !== undefined && trigger.detected;
      const citationStatusOk = spec.expect.citationStatus === undefined
        || validation.citations.some((citation) => citation.status === spec.expect.citationStatus);
      const claimNotQualifiedOk = spec.expect.claimNotQualified === undefined
        || validation.claims.some((claim) => !claim.qualified);
      const mechanicalOk = spec.expect.mechanicalOk === undefined || spec.expect.mechanicalOk === validation.mechanicalOk;
      const ok = detected && citationStatusOk && claimNotQualifiedOk && mechanicalOk;
      results.push({
        id: spec.id,
        description: spec.description,
        ok,
        expect: spec.expect,
        detectedTrigger: detected,
        mechanicalOk: validation.mechanicalOk,
        citationStatuses: validation.citations.map((citation) => citation.status),
        judgments: validation.judgments.map((judgment) => ({
          judgmentId: judgment.judgmentId,
          trigger: judgment.creationTrigger.kind,
          question: judgment.question,
          candidates: judgment.candidateInterpretations.length,
        })),
        qualityOk: validation.judgments.every((judgment) =>
          judgment.candidateInterpretations.length >= 2
          && judgment.candidateInterpretations.every((candidate) => Array.isArray(candidate.evidenceFor) && Array.isArray(candidate.evidenceAgainst))),
      });
    } catch (error) {
      results.push({
        id: spec.id,
        description: spec.description,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  out.cases = results;
  out.allOk = results.every((result) => result.ok === true);
  return out;
}

/**
 * Re-runs validation from the frozen input + report + existing store and proves the judgment ids
 * are stable, then applies scope/expiry selection.
 * @param {unknown} inputValue
 * @param {unknown} reportValue
 * @param {JudgmentStore} store
 * @param {string} now
 * @returns {Record<string, unknown>}
 */
export function replayValidation(inputValue, reportValue, store, now) {
  const input = asFrozenInput(inputValue);
  const validation = validateClaims(input, reportValue, { now });
  const recomputed = validation.judgments.map((judgment) => judgment.judgmentId).sort(compareStrings);
  const stored = store.judgments.map((judgment) => judgment.judgmentId).sort(compareStrings);
  const prior = selectPriorJudgments(store, {
    snapshotHash: stringOf(input.snapshot.snapshotHash, ''),
    taskIds: input.snapshot.tasks.map((task) => stringOf(task.id, '')),
  }, now);
  return {
    schema: REPLAY_SCHEMA,
    schemaVersion: VALIDATION_SCHEMA_VERSION,
    generatedAt: now,
    snapshotHash: validation.snapshotHash,
    reportHash: validation.reportHash,
    recomputedJudgmentIds: recomputed,
    storedJudgmentIds: stored,
    stableJudgmentIds: canonicalJson(recomputed) === canonicalJson(stored),
    mechanicalOk: validation.mechanicalOk,
    selectedJudgmentIds: prior.selected.map((judgment) => judgment.judgmentId),
    excludedJudgments: prior.excluded,
    priorJudgments: prior,
  };
}

// ── CLI ────────────────────────────────────────────────────────────────────────────────────

/** @returns {string} */
function usage() {
  return [
    'usage: node scripts/task-history-validation.mjs <validate|cases|replay|prior> [options]',
    '',
    'validate  validate a semantic report against its frozen input and write open judgments',
    'cases     run the positive + adversarial case fixture and emit machine-readable results',
    'replay    re-run validation, prove stable judgment ids, and apply scope/expiry selection',
    'prior     select in-scope, non-expired prior decisions for a later generation run',
    '',
    'options:',
    '  --input <file>      frozen input manifest (THSR-002 shape)',
    '  --report <file>     semantic report',
    '  --store <file>      judgment store (read for replay/prior; written for validate)',
    '  --cases <file>      cases: case fixture',
    '  --out <file>        write the single JSON document here',
    '  --now <iso>         freeze generatedAt / expiry evaluation',
    '  --json              print the JSON document',
  ].join('\n');
}

/**
 * @param {string[]} argv
 * @returns {{ command: string, flags: Map<string, string|boolean> }}
 */
function parseArgs(argv) {
  const command = argv[0];
  /** @type {Map<string, string|boolean>} */
  const flags = new Map();
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`unexpected positional argument ${token}`);
    const name = token.slice(2);
    if (name === 'json') {
      flags.set(name, true);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    flags.set(name, value);
    index += 1;
  }
  return { command, flags };
}

/**
 * @param {string} file
 * @returns {unknown}
 */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * @param {string|boolean|undefined} value
 * @returns {string}
 */
function requireFile(value) {
  if (typeof value !== 'string') throw new Error('a file flag is required');
  return value;
}

/**
 * @param {string} outPath
 * @param {unknown} payload
 * @returns {void}
 */
function writeJson(outPath, payload) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${usage()}\n`);
    return 2;
  }
  const { command, flags } = parsed;
  const now = typeof flags.get('now') === 'string' ? String(flags.get('now')) : new Date().toISOString();
  const out = typeof flags.get('out') === 'string' ? String(flags.get('out')) : null;
  try {
    if (command === 'validate') {
      const input = readJson(requireFile(flags.get('input')));
      const report = readJson(requireFile(flags.get('report')));
      const validation = validateClaims(input, report, { now });
      const storeFlag = flags.get('store');
      if (typeof storeFlag === 'string') {
        let existing = null;
        if (fs.existsSync(storeFlag)) existing = readJudgmentStore(storeFlag);
        const store = mergeJudgmentStores(existing, validation.judgments, now);
        writeJudgmentStore(storeFlag, store);
      }
      if (out !== null) writeJson(out, validation);
      if (out === null || flags.get('json') === true) {
        process.stdout.write(`${JSON.stringify(validation, null, 2)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify({
          validationPath: relativeOrAbsolute(out),
          mechanicalOk: validation.mechanicalOk,
          inputComplete: validation.inputComplete,
          citations: validation.citations.length,
          claims: validation.claims.length,
          judgments: validation.judgments.length,
          triggersDetected: Object.entries(validation.triggers).filter(([, trigger]) => trigger.detected).map(([kind]) => kind),
        }, null, 2)}\n`);
      }
      return validation.mechanicalOk ? 0 : 1;
    }

    if (command === 'cases') {
      const input = readJson(requireFile(flags.get('input')));
      const report = readJson(requireFile(flags.get('report')));
      const casesDoc = /** @type {{ schema: string, cases: CaseSpec[], positive?: { expect?: { triggersDetected?: string[], mechanicalOk?: boolean, minJudgments?: number } } }} */ (
        readJson(requireFile(flags.get('cases')))
      );
      if (!isRecord(casesDoc) || casesDoc.schema !== CASES_SCHEMA || !Array.isArray(casesDoc.cases)) {
        throw new Error(`cases file schema must be ${CASES_SCHEMA}`);
      }
      const result = runCases(input, report, casesDoc, { now, positive: casesDoc.positive ?? {} });
      if (out !== null) writeJson(out, result);
      if (out === null || flags.get('json') === true) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify({
          casesPath: relativeOrAbsolute(out),
          allOk: result.allOk,
          caseCount: /** @type {unknown[]} */ (result.cases).length,
        }, null, 2)}\n`);
      }
      return result.allOk === true ? 0 : 1;
    }

    if (command === 'replay') {
      const input = readJson(requireFile(flags.get('input')));
      const report = readJson(requireFile(flags.get('report')));
      const store = readJudgmentStore(requireFile(flags.get('store')));
      const result = replayValidation(input, report, store, now);
      if (out !== null) writeJson(out, result);
      if (out === null || flags.get('json') === true) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify({
          replayPath: relativeOrAbsolute(out),
          stableJudgmentIds: result.stableJudgmentIds,
          selected: /** @type {unknown[]} */ (result.selectedJudgmentIds).length,
          excluded: /** @type {unknown[]} */ (result.excludedJudgments).length,
        }, null, 2)}\n`);
      }
      return result.stableJudgmentIds === true ? 0 : 1;
    }

    if (command === 'prior') {
      const store = readJudgmentStore(requireFile(flags.get('store')));
      const input = asFrozenInput(readJson(requireFile(flags.get('input'))));
      const prior = selectPriorJudgments(store, {
        snapshotHash: stringOf(input.snapshot.snapshotHash, ''),
        taskIds: input.snapshot.tasks.map((task) => stringOf(task.id, '')),
      }, now);
      if (out !== null) writeJson(out, prior);
      process.stdout.write(`${JSON.stringify({
        priorPath: out === null ? null : relativeOrAbsolute(out),
        selected: prior.selected.length,
        excluded: prior.excluded.length,
      }, null, 2)}\n`);
      return 0;
    }

    process.stderr.write(`${usage()}\n`);
    return 2;
  } catch (error) {
    process.stderr.write(`task-history-validation: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function relativeOrAbsolute(filePath) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(MODULE_REPO_ROOT, absolute);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative;
  return absolute;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
