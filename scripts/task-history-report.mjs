#!/usr/bin/env node
/**
 * task-history-report.mjs — the structured semantic generation stage of the task-history
 * comparison report (THSR stage 2, goal AC-501).
 *
 * WHAT THIS IS. Four verbs over the frozen materials produced by THSR-001:
 *
 *   freeze    Read the frozen THSR-001 snapshot manifest + mechanical baseline + the frozen
 *             task files, verify every task's content hash against the manifest, extract the
 *             normalized task sections, and write ONE self-contained frozen input manifest
 *             (`task-history-report-input/v1`). No live task store is opened.
 *   generate  Read ONLY that frozen input manifest, batch the tasks deterministically, run the
 *             configured model/provider adapter, validate the strict intermediate responses,
 *             aggregate themes / developments / open items, compare semantics against the
 *             mechanical baseline, and write a versioned strict report plus a run record that
 *             carries the provider/model identity, prompt/schema versions, snapshot hash and the
 *             RAW model responses.
 *   replay    Re-aggregate the report from the recorded raw responses alone (no model call) and
 *             prove it is byte-identical to the generated report.
 *   validate  Validate a report document against `scripts/task-history-report.schema.json`.
 *
 * WHY A FROZEN INPUT MANIFEST. THS-002 AC1 requires that a frozen manifest ALONE be sufficient:
 * generation must not query live tasks and must not take a human-selected task-id list. `freeze`
 * is the only step that reads task files, and it reads the frozen copies named by the THSR-001
 * manifest while verifying their content hashes; `generate` accepts a single `--input` document
 * that embeds the snapshot, the baseline and the normalized task text. The focused tests prove
 * the property by deleting the frozen task directory before generating.
 *
 * MECHANICAL FACTS ARE UNTOUCHABLE. Status, labels, explicit dependencies and the snapshot hash
 * are copied from the frozen snapshot/baseline, never from the model. A semantic response that
 * contradicts a mechanical fact is recorded as a `semanticVsMechanical.conflicts` entry with
 * `resolution: "mechanical-wins"`; the mechanical value is what the report carries.
 *
 * DETERMINISM. The report hash excludes `generatedAt` (and itself). The same frozen input plus
 * the same recorded raw responses therefore produce the same report hash, and `replay` reproduces
 * the report byte-for-byte. Semantic CONTENT is model-dependent and is declared as such
 * (`determinism.semantic = "model-dependent"`); replaying recorded responses is what is stable.
 *
 * NOT IN THIS STAGE (by design): citation validation / judgment records (THSR-003) and the
 * Cockpit presentation (THSR-004). Evidence references are emitted with their frozen excerpt
 * hashes, but this stage does not adjudicate them.
 *
 * Usage:
 *   node scripts/task-history-report.mjs freeze \
 *     --snapshot docs/evidence/THSR-001/manifest.json \
 *     --baseline docs/evidence/THSR-001/baseline.json \
 *     --tasks-dir scripts/__fixtures__/task-history/frozen-10/tasks \
 *     --out docs/evidence/THSR-002/frozen-input.json
 *   node scripts/task-history-report.mjs generate --input <frozen-input.json> \
 *     --settings <settings.json> --out-dir docs/evidence/THSR-002 --now 2026-12-14T00:00:00Z
 *   node scripts/task-history-report.mjs replay --input <frozen-input.json> \
 *     --run-record docs/evidence/THSR-002/run-record.json --out /tmp/replayed.json
 *   node scripts/task-history-report.mjs validate --report docs/evidence/THSR-002/report.json
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson, parseTaskFrontmatter } from './task-history-snapshot.mjs';
import { readJudgmentStore, selectPriorJudgments, summarizePriorJudgments } from './task-history-judgments.mjs';
import reportSchema from './task-history-report.schema.json' with { type: 'json' };

export const REPORT_SCHEMA = 'task-history-semantic-report/v1';
export const RUN_RECORD_SCHEMA = 'task-history-report-run/v1';
export const INPUT_SCHEMA = 'task-history-report-input/v1';
export const SETTINGS_SCHEMA = 'task-history-report-settings/v1';
export const EXTRACTION_SCHEMA = 'task-history-semantic-extraction/v1';
export const SYNTHESIS_SCHEMA = 'task-history-theme-synthesis/v1';
export const SCHEMA_VERSION = '1.0.0';
export const PROMPT_VERSION = 'task-history-semantic-prompt/v1';
export const DEFAULT_BATCH_SIZE = 4;
export const DEFAULT_MAX_SECTION_CHARS = 4000;
export const OPEN_ITEM_CATEGORIES = [
  'unfinished-task',
  'needs-human-verification',
  'unknown-verification',
  'missing-history-timestamp',
  'read-error',
  'truncation',
  'dependency-closure-only',
  'unorderable-time',
  'invalid-evidence-ref',
];
export const OPEN_ITEM_STATUSES = ['open', 'pending-verification'];

const SNAPSHOT_SCHEMA = 'task-history-snapshot/v1';
const BASELINE_SCHEMA = 'task-history-baseline/v1';

/** Repo root of this module's checkout (used for portable paths + the provider cwd). */
const MODULE_REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** @typedef {{ from: string, to: string }} WindowSpec */

/**
 * @typedef {Object} TaskRecord
 * @property {string} id
 * @property {string} title
 * @property {string} status
 * @property {string[]} labels
 * @property {string[]} dependsOn
 * @property {string} sourcePath
 * @property {string} contentHash
 * @property {number} bodyBytes
 * @property {string} timeSource
 * @property {string|null} lastEventAt
 * @property {string} selection
 */

/**
 * @typedef {Object} SnapshotManifest
 * @property {string} schema
 * @property {{ generatedAt: string, window: WindowSpec, selection: string, tasksDir: string, eventsFile: string, includeTasksWithoutHistoryByMtime: boolean }} query
 * @property {{ primary: string, fallback: string, perTask: Record<string, string>, missingHistoryTimestamps: string[] }} timeSource
 * @property {TaskRecord[]} tasks
 * @property {{ roots: string[], addedByClosure: string[], edges: { task: string, dependsOn: string }[] }} dependencyClosure
 * @property {Array<Record<string, unknown>>} readErrors
 * @property {{ truncated: boolean, limit: number, rootCandidates: number, rootsKept: number, rootsOmitted: string[] }} truncation
 * @property {string} snapshotHash
 */

/**
 * @typedef {Object} MechanicalBaseline
 * @property {string} schema
 * @property {string} snapshotHash
 * @property {string} countScope
 * @property {number} rootTaskCount
 * @property {number} taskCount
 * @property {Record<string, number>} statusCounts
 * @property {Record<string, number>} labelCounts
 * @property {Array<{ task: string, dependsOn: string[] }>} explicitDependencies
 * @property {Array<{ from: string, to: string }>} dependencyEdges
 * @property {Array<{ id: string, status: string, selection: string }>} closureTasks
 * @property {{ primary: string, fallback: string, counts: Record<string, number>, missingHistoryTimestamps: string[] }} timestampSource
 * @property {{ hasReadErrors: boolean, readErrorCount: number, readErrors: Array<Record<string, unknown>>, truncated: boolean, rootsOmitted: number, missingHistoryTimestamps: string[] }} incompleteInput
 */

/**
 * @typedef {Object} TaskSection
 * @property {string} name
 * @property {string} heading
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} text
 * @property {string} excerptHash
 */

/**
 * @typedef {Object} TaskMaterial
 * @property {string} contentHash
 * @property {number} bodyBytes
 * @property {TaskSection[]} sections
 */

/**
 * @typedef {Object} FrozenInput
 * @property {string} schema
 * @property {SnapshotManifest} snapshot
 * @property {MechanicalBaseline} baseline
 * @property {Record<string, TaskMaterial>} materials
 * @property {string} inputHash
 */

/**
 * @typedef {Object} ReportProvider
 * @property {string} id
 * @property {string} kind
 * @property {string} model
 * @property {string} [profile] resolved shared inference profile id
 * @property {string} [protocol] wire dialect when the profile layer produced the text
 * @property {string[]} [command] the offline command provider, when one was used
 */

/**
 * @typedef {Object} ProviderConfig
 * @property {"command"} kind
 * @property {string} id
 * @property {string} model
 * @property {string[]} command
 * @property {number} timeoutMs
 */

/**
 * @typedef {Object} ReportSettings
 * @property {string} schema
 * @property {ProviderConfig} provider
 * @property {number} batchSize
 * @property {number} maxSectionChars
 */

/**
 * @typedef {Object} EvidenceRefInput
 * @property {string} taskId
 * @property {string} section
 */

/**
 * @typedef {Object} ResolvedEvidenceRef
 * @property {string} taskId
 * @property {string} section
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} excerptHash
 */

/**
 * @typedef {Object} Batch
 * @property {string} batchId
 * @property {string[]} taskIds
 */

/**
 * @typedef {Object} ExtractionDevelopment
 * @property {string} expectation
 * @property {string} interpretation
 * @property {string} currentBoundary
 * @property {EvidenceRefInput[]} evidenceRefs
 */

/**
 * @typedef {Object} ExtractionClaim
 * @property {string} claim
 * @property {EvidenceRefInput[]} evidenceRefs
 */

/**
 * @typedef {Object} ExtractionOpenItem
 * @property {string} category
 * @property {string} status
 * @property {string} question
 * @property {string[]} taskIds
 * @property {string|null} reason
 * @property {EvidenceRefInput[]} evidenceRefs
 */

/**
 * @typedef {Object} ExtractionTask
 * @property {string} taskId
 * @property {string[]} themeKeys
 * @property {string|null} claimedStatus
 * @property {ExtractionDevelopment} development
 * @property {ExtractionClaim[]} claims
 * @property {ExtractionOpenItem[]} openItems
 */

/**
 * @typedef {Object} ExtractionResponse
 * @property {string} schema
 * @property {string} batchId
 * @property {ExtractionTask[]} tasks
 */

/**
 * @typedef {Object} SynthesisTheme
 * @property {string} key
 * @property {string} title
 * @property {string} summary
 * @property {string[]} taskIds
 * @property {string} relationship
 * @property {"complete"|"incomplete"} domainCompletion
 * @property {string} domainCompletionReason
 * @property {{ kind: "label"|"dependency-edge"|"none", value: string|null }} mechanicalBasis
 * @property {EvidenceRefInput[]} evidenceRefs
 */

/**
 * @typedef {Object} SynthesisTimelineEntry
 * @property {string} taskId
 * @property {string} themeKey
 * @property {string} expectation
 * @property {string} interpretation
 * @property {string} currentBoundary
 * @property {EvidenceRefInput[]} evidenceRefs
 */

/**
 * @typedef {Object} SynthesisResponse
 * @property {string} schema
 * @property {SynthesisTheme[]} themes
 * @property {SynthesisTimelineEntry[]} timeline
 */

/**
 * @typedef {Object} ComparisonConflict
 * @property {string} claimId
 * @property {string} semantic
 * @property {string} mechanical
 * @property {"mechanical-wins"} resolution
 */

/**
 * @typedef {Object} ReportTheme
 * @property {string} id
 * @property {string} key
 * @property {string} title
 * @property {string} summary
 * @property {string[]} taskIds
 * @property {ResolvedEvidenceRef[]} evidenceRefs
 * @property {string} relationship
 * @property {"complete"|"incomplete"} domainCompletion
 * @property {string} domainCompletionReason
 * @property {"agrees"|"adds"|"conflicts"} mechanicalAlignment
 * @property {{ kind: "label"|"dependency-edge"|"none", value: string|null }} mechanicalBasis
 * @property {ComparisonConflict[]} conflicts
 */

/**
 * @typedef {Object} ReportDevelopment
 * @property {string} id
 * @property {string} themeId
 * @property {string} taskId
 * @property {string|null} at
 * @property {string} expectation
 * @property {ResolvedEvidenceRef[]} evidence
 * @property {string} interpretation
 * @property {string} currentBoundary
 */

/**
 * @typedef {Object} ReportOpenItem
 * @property {string} id
 * @property {string} category
 * @property {"open"|"pending-verification"} status
 * @property {string[]} taskIds
 * @property {string} question
 * @property {string|null} reason
 * @property {"mechanical"|"semantic"|"fixed-experiment-case"} source
 * @property {ResolvedEvidenceRef[]} evidenceRefs
 */

/**
 * @typedef {Object} ResolvedDevelopment
 * @property {string} expectation
 * @property {string} interpretation
 * @property {string} currentBoundary
 * @property {ResolvedEvidenceRef[]} evidenceRefs
 */

/**
 * @typedef {Object} ReportTaskSemantics
 * @property {string} taskId
 * @property {string} title
 * @property {string} status
 * @property {string[]} labels
 * @property {string[]} dependsOn
 * @property {string} selection
 * @property {string|null} lastEventAt
 * @property {string} timeSource
 * @property {string[]} themeKeys
 * @property {ResolvedDevelopment} development
 * @property {string[]} openItemIds
 * @property {Array<{ claimId: string, claim: string, evidenceRefs: ResolvedEvidenceRef[] }>} claims
 */

/**
 * @typedef {Object} SemanticReport
 * @property {string} schema
 * @property {string} schemaVersion
 * @property {string} promptVersion
 * @property {string} generatedAt
 * @property {string} snapshotHash
 * @property {string} inputHash
 * @property {ReportProvider} provider
 * @property {{ mechanical: string, semantic: string, replay: string, citations: string, note: string }} determinism
 * @property {MechanicalBaseline} mechanicalBaseline
 * @property {string} mechanicalFactsHash
 * @property {Array<{ taskId: string, sourcePath: string, contentHash: string, bodyBytes: number }>} sourceRefs
 * @property {ReportTaskSemantics[]} taskSemantics
 * @property {ReportTheme[]} themes
 * @property {ReportDevelopment[]} developments
 * @property {ReportOpenItem[]} openItems
 * @property {{ mechanicalFactsHash: string, agreements: Array<Record<string, unknown>>, additions: Array<Record<string, unknown>>, conflicts: ComparisonConflict[] }} semanticVsMechanical
 * @property {Record<string, unknown>} [priorAdjudications]
 * @property {string} reportHash
 */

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
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {string} text
 * @returns {string}
 */
function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/**
 * @param {Buffer} bytes
 * @returns {string}
 */
function sha256Bytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Short, stable id fragment (the `sha256:` prefix is stripped so ids stay readable).
 * @param {string} text
 * @returns {string}
 */
function shortHash(text) {
  return sha256Text(text).slice('sha256:'.length, 'sha256:'.length + 12);
}

/**
 * Renders a filesystem path repo-relative when it lives inside this checkout, else absolute.
 * Evidence artifacts must not pin a worktree's absolute path (fan-in removes worktrees).
 * @param {string} filePath
 * @returns {string}
 */
function displayPath(filePath) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(MODULE_REPO_ROOT, absolute);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative;
  return absolute;
}

/**
 * @param {unknown} value
 * @param {string} message
 * @returns {asserts value}
 */
function invariant(value, message) {
  if (!value) throw new Error(message);
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireString(value, label) {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  return value;
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function stringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

// ── task sections ────────────────────────────────────────────────────────────────────────────

/**
 * Maps a body heading to a stable section name. Unknown headings keep a slug so later stages can
 * still address them.
 * @param {string} heading
 * @returns {string}
 */
export function normalizeSectionName(heading) {
  const text = heading.trim().toLowerCase();
  if (/^proposal/.test(text)) return 'proposal';
  if (/^plan/.test(text)) return 'plan';
  if (/^ac\b|^acceptance criteria/.test(text)) return 'ac';
  if (/^dod\b|^definition of done/.test(text)) return 'dod';
  if (/^evidence/.test(text)) return 'evidence';
  if (/^touches/.test(text)) return 'touches';
  if (/^needs[- ]human/.test(text)) return 'needs-human';
  if (/^non[- ]goals/.test(text)) return 'non-goals';
  if (/^前置条件/.test(text)) return 'preconditions';
  if (/^验证记录/.test(text)) return 'verification';
  if (/^verification/.test(text)) return 'verification';
  if (/^background|^背景/.test(text)) return 'background';
  if (/^scope|^范围/.test(text)) return 'scope';
  if (/^exit|^退出条件/.test(text)) return 'exit-conditions';
  if (/^adr-?007|^架构轴/.test(text)) return 'adr-007';
  const slug = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug === '' ? 'untitled' : `section-${slug}`;
}

/**
 * Extracts the body sections after the YAML frontmatter. `excerptHash` is over the normalized
 * section text (trailing whitespace stripped), which is the locator later stages cite.
 * @param {string} raw
 * @returns {TaskSection[]}
 */
export function extractSections(raw) {
  const lines = raw.split(/\r?\n/);
  let frontmatterEnd = -1;
  if ((lines[0] ?? '').trim() === '---') {
    for (let index = 1; index < lines.length; index += 1) {
      if (lines[index].trim() === '---') {
        frontmatterEnd = index;
        break;
      }
    }
  }
  const bodyStart = frontmatterEnd + 1;
  /** @type {TaskSection[]} */
  const sections = [];
  /** @type {{ heading: string, startLine: number, lines: string[] } | null} */
  let current = null;
  const flush = () => {
    if (current === null) return;
    const text = current.lines.join('\n').trimEnd();
    const name = normalizeSectionName(current.heading);
    sections.push({
      name,
      heading: current.heading,
      startLine: current.startLine,
      endLine: current.startLine + Math.max(0, current.lines.length - 1),
      text,
      excerptHash: sha256Text(text),
    });
  };
  for (let index = bodyStart; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading !== null) {
      flush();
      current = { heading: heading[1], startLine: index + 1, lines: [] };
      continue;
    }
    if (current !== null) current.lines.push(line);
  }
  flush();

  // Disambiguate repeated headings deterministically (`foo`, `foo#2`, `foo#3`, …).
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const section of sections) {
    const count = (seen.get(section.name) ?? 0) + 1;
    seen.set(section.name, count);
    if (count > 1) section.name = `${section.name}#${count}`;
  }
  return sections;
}

/**
 * @param {TaskSection[]} sections
 * @param {string} name
 * @returns {TaskSection|undefined}
 */
function findSection(sections, name) {
  return sections.find((section) => section.name === name);
}

/**
 * @param {string} text
 * @param {number} max
 * @returns {{ excerpt: string, truncated: boolean }}
 */
function capText(text, max) {
  if (text.length <= max) return { excerpt: text, truncated: false };
  return { excerpt: `${text.slice(0, max)}\n…[truncated]`, truncated: true };
}

// ── freeze ───────────────────────────────────────────────────────────────────────────────────

/**
 * @param {unknown} value
 * @returns {asserts value is SnapshotManifest}
 */
function assertSnapshot(value) {
  invariant(isRecord(value), 'snapshot manifest must be an object');
  invariant(value.schema === SNAPSHOT_SCHEMA, `snapshot.schema must be ${SNAPSHOT_SCHEMA}`);
  invariant(Array.isArray(value.tasks), 'snapshot.tasks must be an array');
  invariant(typeof value.snapshotHash === 'string', 'snapshot.snapshotHash must be a string');
  for (const task of value.tasks) {
    invariant(isRecord(task), 'snapshot task must be an object');
    invariant(typeof task.id === 'string', 'snapshot task.id must be a string');
    invariant(typeof task.sourcePath === 'string', 'snapshot task.sourcePath must be a string');
    invariant(typeof task.contentHash === 'string', 'snapshot task.contentHash must be a string');
  }
}

/**
 * @param {unknown} value
 * @returns {asserts value is MechanicalBaseline}
 */
function assertBaseline(value) {
  invariant(isRecord(value), 'baseline must be an object');
  invariant(value.schema === BASELINE_SCHEMA, `baseline.schema must be ${BASELINE_SCHEMA}`);
  invariant(typeof value.snapshotHash === 'string', 'baseline.snapshotHash must be a string');
  invariant(Array.isArray(value.dependencyEdges), 'baseline.dependencyEdges must be an array');
}

/**
 * Builds the self-contained frozen input manifest from the frozen THSR-001 materials.
 *
 * This is the only function that reads task files, and it verifies each file's content hash
 * against the snapshot before embedding it. It never opens the live store.
 *
 * @param {{ snapshotPath: string, baselinePath: string, tasksDir: string }} options
 * @returns {FrozenInput}
 */
export function buildFrozenInput(options) {
  const snapshot = JSON.parse(fs.readFileSync(options.snapshotPath, 'utf8'));
  assertSnapshot(snapshot);
  const baseline = JSON.parse(fs.readFileSync(options.baselinePath, 'utf8'));
  assertBaseline(baseline);
  if (baseline.snapshotHash !== snapshot.snapshotHash) {
    throw new Error(
      `baseline.snapshotHash ${baseline.snapshotHash} does not match snapshot.snapshotHash ${snapshot.snapshotHash}`,
    );
  }

  /** @type {Record<string, TaskMaterial>} */
  const materials = {};
  for (const task of snapshot.tasks) {
    const filePath = path.join(options.tasksDir, task.sourcePath);
    const bytes = fs.readFileSync(filePath);
    const contentHash = sha256Bytes(bytes);
    if (contentHash !== task.contentHash) {
      throw new Error(
        `frozen task ${task.id} content hash ${contentHash} does not match snapshot ${task.contentHash}`,
      );
    }
    const raw = bytes.toString('utf8');
    const parsed = parseTaskFrontmatter(raw);
    if (!parsed.ok) throw new Error(`frozen task ${task.id} has no parseable frontmatter`);
    const declaredId = parsed.data.id;
    if (declaredId !== task.id) throw new Error(`frozen task ${task.id} declares id ${String(declaredId)}`);
    materials[task.id] = {
      contentHash,
      bodyBytes: bytes.byteLength,
      sections: extractSections(raw),
    };
  }

  /** @type {Omit<FrozenInput, 'inputHash'>} */
  const withoutHash = { schema: INPUT_SCHEMA, snapshot, baseline, materials };
  return { ...withoutHash, inputHash: sha256Text(canonicalJson(withoutHash)) };
}

/**
 * Reads and verifies a frozen input manifest. The recorded `inputHash` must recompute.
 * @param {string} inputPath
 * @returns {FrozenInput}
 */
export function readFrozenInput(inputPath) {
  const parsed = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  invariant(isRecord(parsed), 'frozen input must be an object');
  invariant(parsed.schema === INPUT_SCHEMA, `frozen input schema must be ${INPUT_SCHEMA}`);
  assertSnapshot(parsed.snapshot);
  assertBaseline(parsed.baseline);
  invariant(isRecord(parsed.materials), 'frozen input materials must be an object');
  /** @type {Omit<FrozenInput, 'inputHash'>} */
  const withoutHash = {
    schema: INPUT_SCHEMA,
    snapshot: parsed.snapshot,
    baseline: parsed.baseline,
    materials: /** @type {Record<string, TaskMaterial>} */ (parsed.materials),
  };
  const expected = sha256Text(canonicalJson(withoutHash));
  if (parsed.inputHash !== expected) {
    throw new Error(`frozen input hash ${String(parsed.inputHash)} does not recompute (${expected})`);
  }
  return { ...withoutHash, inputHash: expected };
}

// ── batching + prompts ──────────────────────────────────────────────────────────────────────

/**
 * Deterministic batching: tasks are sorted by id and chunked; the batch id is a hash of its
 * membership so it is stable under unchanged input.
 * @param {string[]} taskIds
 * @param {number} batchSize
 * @returns {Batch[]}
 */
export function planBatches(taskIds, batchSize) {
  const size = Math.max(1, Math.trunc(batchSize));
  const ordered = [...taskIds].sort(compareStrings);
  /** @type {Batch[]} */
  const batches = [];
  for (let index = 0; index < ordered.length; index += size) {
    const members = ordered.slice(index, index + size);
    batches.push({
      batchId: `batch-${String(batches.length).padStart(3, '0')}-${shortHash(members.join('\n'))}`,
      taskIds: members,
    });
  }
  return batches;
}

/**
 * @param {FrozenInput} input
 * @param {string} taskId
 * @param {number} maxSectionChars
 * @returns {Record<string, unknown>}
 */
function promptTask(input, taskId, maxSectionChars) {
  const record = input.snapshot.tasks.find((task) => task.id === taskId);
  if (record === undefined) throw new Error(`frozen input has no task ${taskId}`);
  const material = input.materials[taskId];
  if (material === undefined) throw new Error(`frozen input has no materials for ${taskId}`);
  return {
    taskId,
    title: record.title,
    status: record.status,
    labels: record.labels,
    dependsOn: record.dependsOn,
    selection: record.selection,
    timeSource: record.timeSource,
    lastEventAt: record.lastEventAt,
    sections: material.sections.map((section) => ({
      name: section.name,
      heading: section.heading,
      startLine: section.startLine,
      endLine: section.endLine,
      excerptHash: section.excerptHash,
      ...capText(section.text, maxSectionChars),
    })),
  };
}

/**
 * @param {FrozenInput} input
 * @param {Batch} batch
 * @param {number} maxSectionChars
 * @returns {Record<string, unknown>}
 */
export function buildExtractionPrompt(input, batch, maxSectionChars) {
  return {
    pass: 'task-extraction',
    promptVersion: PROMPT_VERSION,
    responseSchema: EXTRACTION_SCHEMA,
    batchId: batch.batchId,
    tasks: batch.taskIds.map((taskId) => promptTask(input, taskId, maxSectionChars)),
  };
}

/**
 * The global synthesis pass receives the per-batch extractions (not the raw task text).
 * @param {ExtractionResponse[]} extractions
 * @returns {Record<string, unknown>}
 */
export function buildSynthesisPrompt(extractions) {
  const sorted = [...extractions].sort((a, b) => compareStrings(a.batchId, b.batchId));
  return {
    pass: 'theme-synthesis',
    promptVersion: PROMPT_VERSION,
    responseSchema: SYNTHESIS_SCHEMA,
    batchId: `synthesis-000-${shortHash(canonicalJson(sorted))}`,
    extractions: sorted,
  };
}

// ── provider adapter ───────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} ProviderResult
 * @property {unknown} parsed
 * @property {string} raw
 * @property {string} promptHash
 */

/**
 * Calls the configured provider command. The prompt is written to stdin as JSON; the response
 * must be JSON on stdout. The raw text is preserved for the run record.
 *
 * @param {ProviderConfig} provider
 * @param {Record<string, unknown>} prompt
 * @returns {ProviderResult}
 */
export function callProvider(provider, prompt) {
  const [command, ...args] = provider.command;
  if (command === undefined || command === '') throw new Error('provider.command is empty');
  const result = spawnSync(command, args, {
    input: `${JSON.stringify(prompt)}\n`,
    encoding: 'utf8',
    cwd: MODULE_REPO_ROOT,
    timeout: provider.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error(`provider ${provider.id} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = typeof result.stderr === 'string' ? result.stderr.slice(0, 4000) : '';
    throw new Error(`provider ${provider.id} exited ${String(result.status)}: ${stderr}`);
  }
  const raw = typeof result.stdout === 'string' ? result.stdout : '';
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`provider ${provider.id} returned non-JSON: ${raw.slice(0, 500)}`);
  }
  return { parsed, raw, promptHash: sha256Text(canonicalJson(prompt)) };
}

// ── response validation ────────────────────────────────────────────────────────────────────

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {EvidenceRefInput[]}
 */
function validateRefInputs(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((ref, index) => {
    invariant(isRecord(ref), `${label}[${index}] must be an object`);
    return {
      taskId: requireString(ref.taskId, `${label}[${index}].taskId`),
      section: requireString(ref.section, `${label}[${index}].section`),
    };
  });
}

/**
 * @param {unknown} value
 * @returns {ExtractionResponse}
 */
export function validateExtractionResponse(value) {
  invariant(isRecord(value), 'extraction response must be an object');
  invariant(value.schema === EXTRACTION_SCHEMA, `extraction response schema must be ${EXTRACTION_SCHEMA}`);
  const batchId = requireString(value.batchId, 'extraction.batchId');
  invariant(Array.isArray(value.tasks), 'extraction.tasks must be an array');
  const tasks = value.tasks.map((raw, index) => {
    invariant(isRecord(raw), `extraction.tasks[${index}] must be an object`);
    const development = raw.development;
    invariant(isRecord(development), `extraction.tasks[${index}].development must be an object`);
    const claims = Array.isArray(raw.claims)
      ? raw.claims.map((claim, claimIndex) => {
        invariant(isRecord(claim), `extraction.tasks[${index}].claims[${claimIndex}] must be an object`);
        return {
          claim: requireString(claim.claim, 'claim.claim'),
          evidenceRefs: validateRefInputs(claim.evidenceRefs, 'claim.evidenceRefs'),
        };
      })
      : [];
    const openItems = Array.isArray(raw.openItems)
      ? raw.openItems.map((item, itemIndex) => {
        invariant(isRecord(item), `extraction.tasks[${index}].openItems[${itemIndex}] must be an object`);
        const category = requireString(item.category, 'openItem.category');
        const status = requireString(item.status, 'openItem.status');
        if (!OPEN_ITEM_CATEGORIES.includes(category)) throw new Error(`unknown open-item category ${category}`);
        if (!OPEN_ITEM_STATUSES.includes(status)) throw new Error(`unknown open-item status ${status}`);
        return {
          category,
          status: /** @type {"open"|"pending-verification"} */ (status),
          question: requireString(item.question, 'openItem.question'),
          taskIds: stringArray(item.taskIds),
          reason: typeof item.reason === 'string' ? item.reason : null,
          evidenceRefs: validateRefInputs(item.evidenceRefs, 'openItem.evidenceRefs'),
        };
      })
      : [];
    return {
      taskId: requireString(raw.taskId, 'extraction.task.id'),
      themeKeys: stringArray(raw.themeKeys),
      claimedStatus: typeof raw.claimedStatus === 'string' ? raw.claimedStatus : null,
      development: {
        expectation: requireString(development.expectation, 'development.expectation'),
        interpretation: requireString(development.interpretation, 'development.interpretation'),
        currentBoundary: requireString(development.currentBoundary, 'development.currentBoundary'),
        evidenceRefs: validateRefInputs(development.evidenceRefs, 'development.evidenceRefs'),
      },
      claims,
      openItems,
    };
  });
  return { schema: EXTRACTION_SCHEMA, batchId, tasks };
}

/**
 * @param {unknown} value
 * @returns {SynthesisResponse}
 */
export function validateSynthesisResponse(value) {
  invariant(isRecord(value), 'synthesis response must be an object');
  invariant(value.schema === SYNTHESIS_SCHEMA, `synthesis response schema must be ${SYNTHESIS_SCHEMA}`);
  invariant(Array.isArray(value.themes), 'synthesis.themes must be an array');
  invariant(Array.isArray(value.timeline), 'synthesis.timeline must be an array');
  const themes = value.themes.map((raw, index) => {
    invariant(isRecord(raw), `synthesis.themes[${index}] must be an object`);
    const basis = raw.mechanicalBasis;
    invariant(isRecord(basis), `synthesis.themes[${index}].mechanicalBasis must be an object`);
    const kind = requireString(basis.kind, 'mechanicalBasis.kind');
    if (kind !== 'label' && kind !== 'dependency-edge' && kind !== 'none') {
      throw new Error(`unknown mechanicalBasis.kind ${kind}`);
    }
    const domainCompletion = requireString(raw.domainCompletion, 'theme.domainCompletion');
    if (domainCompletion !== 'complete' && domainCompletion !== 'incomplete') {
      throw new Error(`unknown domainCompletion ${domainCompletion}`);
    }
    return {
      key: requireString(raw.key, 'theme.key'),
      title: requireString(raw.title, 'theme.title'),
      summary: requireString(raw.summary, 'theme.summary'),
      taskIds: stringArray(raw.taskIds),
      relationship: requireString(raw.relationship, 'theme.relationship'),
      domainCompletion: /** @type {"complete"|"incomplete"} */ (domainCompletion),
      domainCompletionReason: requireString(raw.domainCompletionReason, 'theme.domainCompletionReason'),
      mechanicalBasis: {
        kind: /** @type {"label"|"dependency-edge"|"none"} */ (kind),
        value: typeof basis.value === 'string' ? basis.value : null,
      },
      evidenceRefs: validateRefInputs(raw.evidenceRefs, 'theme.evidenceRefs'),
    };
  });
  const timeline = value.timeline.map((raw, index) => {
    invariant(isRecord(raw), `synthesis.timeline[${index}] must be an object`);
    return {
      taskId: requireString(raw.taskId, 'timeline.taskId'),
      themeKey: requireString(raw.themeKey, 'timeline.themeKey'),
      expectation: requireString(raw.expectation, 'timeline.expectation'),
      interpretation: requireString(raw.interpretation, 'timeline.interpretation'),
      currentBoundary: requireString(raw.currentBoundary, 'timeline.currentBoundary'),
      evidenceRefs: validateRefInputs(raw.evidenceRefs, 'timeline.evidenceRefs'),
    };
  });
  return { schema: SYNTHESIS_SCHEMA, themes, timeline };
}

// ── report assembly ────────────────────────────────────────────────────────────────────────

/**
 * @param {ReportOpenItem[]} items
 * @returns {ReportOpenItem[]}
 */
function sortOpenItems(items) {
  return [...items].sort((a, b) =>
    compareStrings(a.category, b.category)
    || compareStrings(a.taskIds.join(','), b.taskIds.join(','))
    || compareStrings(a.id, b.id));
}

/**
 * Builds the strict report from the frozen input and the recorded provider responses.
 *
 * @param {Object} options
 * @param {FrozenInput} options.input
 * @param {ExtractionResponse[]} options.extractions
 * @param {SynthesisResponse} options.synthesis
 * @param {ReportProvider} options.provider
 * @param {string} options.generatedAt
 * @param {Record<string, unknown>} [options.priorAdjudications] already scope/expiry-filtered
 *   prior decisions from `task-history-validation.mjs prior`; embedded verbatim when present.
 * @returns {SemanticReport}
 */
export function buildReport(options) {
  const { input, provider, generatedAt } = options;
  const snapshot = input.snapshot;
  const baseline = input.baseline;
  const taskById = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const taskIds = new Set(snapshot.tasks.map((task) => task.id));
  const materialById = input.materials;

  /**
   * Resolves `{taskId, section}` against the frozen materials.
   * @param {EvidenceRefInput} ref
   * @returns {ResolvedEvidenceRef|null}
   */
  const resolveRef = (ref) => {
    const record = taskById.get(ref.taskId);
    if (record === undefined) return null;
    const material = materialById[ref.taskId];
    if (material === undefined) return null;
    const section = findSection(material.sections, ref.section);
    if (section === undefined) return null;
    return {
      taskId: ref.taskId,
      section: section.name,
      startLine: section.startLine,
      endLine: section.endLine,
      excerptHash: section.excerptHash,
    };
  };

  /** @type {ReportOpenItem[]} */
  const openItems = [];
  /** @type {ComparisonConflict[]} */
  const conflicts = [];
  /** @type {Set<string>} */
  const openItemIds = new Set();

  /**
   * @param {Omit<ReportOpenItem, 'id'>} item
   * @returns {string}
   */
  const addOpenItem = (item) => {
    const sortedTaskIds = [...new Set(item.taskIds)].sort(compareStrings);
    // One open item per (category, task set, reason): a semantic restatement of a fixed
    // experiment case collapses into the case instead of producing a duplicate question.
    const id = `open-${shortHash([item.category, sortedTaskIds.join(','), item.reason ?? ''].join('|'))}`;
    if (openItemIds.has(id)) return id;
    openItemIds.add(id);
    openItems.push({ ...item, id, taskIds: sortedTaskIds });
    return id;
  };

  // ── deterministic open items (mechanical facts) ──
  const missingHistoryTimestamps = new Set(baseline.timestampSource.missingHistoryTimestamps);
  for (const record of [...snapshot.tasks].sort((a, b) => compareStrings(a.id, b.id))) {
    if (record.status !== 'done') {
      if (record.status === 'needs-human') {
        addOpenItem({
          category: 'needs-human-verification',
          status: 'pending-verification',
          taskIds: [record.id],
          question: `Task ${record.id} is parked needs-human (${record.title}); its acceptance is pending human or external verification and is not done.`,
          reason: 'needs-human',
          source: 'mechanical',
          evidenceRefs: [],
        });
      } else {
        addOpenItem({
          category: 'unfinished-task',
          status: 'open',
          taskIds: [record.id],
          question: `Task ${record.id} is ${record.status}, not done; the domain report must not present it as completed.`,
          reason: record.status,
          source: 'mechanical',
          evidenceRefs: [],
        });
      }
    }
    if (missingHistoryTimestamps.has(record.id)) {
      addOpenItem({
        category: 'missing-history-timestamp',
        status: 'open',
        taskIds: [record.id],
        question: `Task ${record.id} has no status-transition timestamp; its place in the timeline is unknown.`,
        reason: 'missing-history-timestamp',
        source: 'mechanical',
        evidenceRefs: [],
      });
    }
    if (record.selection === 'dependency-closure') {
      addOpenItem({
        category: 'dependency-closure-only',
        status: 'open',
        taskIds: [record.id],
        question: `Task ${record.id} is in the comparison set only through the explicit dependency closure; its transition records are outside the frozen window.`,
        reason: 'dependency-closure',
        source: 'mechanical',
        evidenceRefs: [],
      });
    }
  }
  for (const [index, readError] of baseline.incompleteInput.readErrors.entries()) {
    const taskId = typeof readError.path === 'string' ? String(readError.path).replace(/\.md$/, '') : null;
    addOpenItem({
      category: 'read-error',
      status: 'open',
      taskIds: taskId === null ? [] : [taskId],
      question: `Frozen input read error #${index + 1} (${String(readError.kind ?? 'unknown')}) leaves the report incomplete.`,
      reason: typeof readError.kind === 'string' ? readError.kind : 'read-error',
      source: 'mechanical',
      evidenceRefs: [],
    });
  }
  if (baseline.incompleteInput.truncated) {
    addOpenItem({
      category: 'truncation',
      status: 'open',
      taskIds: [],
      question: `The frozen window was truncated (${baseline.incompleteInput.rootsOmitted} root tasks omitted); the report covers a bounded selection.`,
      reason: 'truncation',
      source: 'mechanical',
      evidenceRefs: [],
    });
  }

  // ── fixed experiment cases (deterministic from the frozen text) ──
  for (const record of snapshot.tasks) {
    if (record.status !== 'needs-human') continue;
    const material = materialById[record.id];
    if (material === undefined) continue;
    const quotaSection = material.sections.find((section) => /\b429\b|quota exceeded/i.test(section.text));
    if (quotaSection === undefined) continue;
    addOpenItem({
      category: 'unknown-verification',
      status: 'pending-verification',
      taskIds: [record.id],
      question: `Runtime verification of ${record.id} is blocked by account 429 quota; the case stays unknown / pending verification and must not be reported as done or failed.`,
      reason: 'quota-429',
      source: 'fixed-experiment-case',
      evidenceRefs: [{
        taskId: record.id,
        section: quotaSection.name,
        startLine: quotaSection.startLine,
        endLine: quotaSection.endLine,
        excerptHash: quotaSection.excerptHash,
      }],
    });
  }

  // ── semantic extraction: per-task developments, claims, semantic open items ──
  /** @type {Map<string, ExtractionTask>} */
  const extractionByTask = new Map();
  for (const extraction of options.extractions) {
    for (const task of extraction.tasks) {
      extractionByTask.set(task.taskId, task);
    }
  }

  /** @type {ReportTaskSemantics[]} */
  const taskSemantics = [];
  /** @type {Map<string, string>} */
  const themeKeyByTask = new Map();
  for (const record of [...snapshot.tasks].sort((a, b) => compareStrings(a.id, b.id))) {
    const extraction = extractionByTask.get(record.id);
    const claimedStatus = extraction?.claimedStatus ?? null;
    if (claimedStatus !== null && claimedStatus !== record.status) {
      conflicts.push({
        claimId: `status-${record.id}`,
        semantic: `model claimed status ${JSON.stringify(claimedStatus)} for ${record.id}`,
        mechanical: `frozen snapshot status is ${JSON.stringify(record.status)}`,
        resolution: 'mechanical-wins',
      });
    }
    const development = extraction?.development ?? {
      expectation: `Expectation not produced for ${record.id}; the mechanical record is the only evidence.`,
      interpretation: 'No semantic interpretation was recorded.',
      currentBoundary: 'Uninterpreted.',
      evidenceRefs: /** @type {EvidenceRefInput[]} */ ([]),
    };
    /** @type {ResolvedDevelopment} */
    const resolvedDevelopment = {
      expectation: development.expectation,
      interpretation: development.interpretation,
      currentBoundary: development.currentBoundary,
      evidenceRefs: development.evidenceRefs
        .map(resolveRef)
        .filter(/** @returns {ref is ResolvedEvidenceRef} */ (ref) => ref !== null),
    };
    const claims = (extraction?.claims ?? []).map((claim, index) => ({
      claimId: `claim-${shortHash([record.id, String(index), claim.claim].join('|'))}`,
      claim: claim.claim,
      evidenceRefs: claim.evidenceRefs.map(resolveRef).filter(/** @returns {ref is ResolvedEvidenceRef} */ (ref) => ref !== null),
    }));
    const themeKeys = [...new Set(extraction?.themeKeys ?? [])].sort(compareStrings);
    for (const key of themeKeys) themeKeyByTask.set(record.id, key);

    /** @type {string[]} */
    const taskOpenItemIds = [];
    for (const item of extraction?.openItems ?? []) {
      const resolvedRefs = item.evidenceRefs
        .map(resolveRef)
        .filter(/** @returns {ref is ResolvedEvidenceRef} */ (ref) => ref !== null);
      const id = addOpenItem({
        category: item.category,
        status: /** @type {"open"|"pending-verification"} */ (item.status),
        taskIds: (item.taskIds.length > 0 ? item.taskIds : [record.id]).filter((taskId) => taskIds.has(taskId)),
        question: item.question,
        reason: item.reason,
        source: 'semantic',
        evidenceRefs: resolvedRefs,
      });
      taskOpenItemIds.push(id);
    }
    taskSemantics.push({
      taskId: record.id,
      title: record.title,
      status: record.status,
      labels: [...record.labels],
      dependsOn: [...record.dependsOn],
      selection: record.selection,
      lastEventAt: record.lastEventAt,
      timeSource: record.timeSource,
      themeKeys,
      development: resolvedDevelopment,
      openItemIds: taskOpenItemIds,
      claims,
    });
  }

  // ── themes (global synthesis) ──
  const dependencyEdges = new Set(baseline.dependencyEdges.map((edge) => `${edge.from}->${edge.to}`));
  /** @type {ReportTheme[]} */
  const themes = [];
  /** @type {Map<string, string>} */
  const themeIdByKey = new Map();
  const openItemTaskIds = new Set(openItems.flatMap((item) => item.taskIds));

  for (const raw of [...options.synthesis.themes].sort((a, b) => compareStrings(a.key, b.key))) {
    const knownMembers = raw.taskIds.filter((id) => taskIds.has(id));
    if (knownMembers.length === 0) {
      conflicts.push({
        claimId: `theme-empty-${shortHash(raw.key)}`,
        semantic: `theme ${raw.key} lists no task from the frozen snapshot`,
        mechanical: 'a theme must contain at least one frozen task',
        resolution: 'mechanical-wins',
      });
      continue;
    }
    for (const unknown of raw.taskIds.filter((id) => !taskIds.has(id))) {
      conflicts.push({
        claimId: `theme-member-${shortHash([raw.key, unknown].join('|'))}`,
        semantic: `theme ${raw.key} lists task ${unknown}`,
        mechanical: 'task is not in the frozen snapshot',
        resolution: 'mechanical-wins',
      });
    }
    /** @type {ComparisonConflict[]} */
    const themeConflicts = [];
    let alignment = /** @type {"agrees"|"adds"|"conflicts"} */ ('adds');
    if (raw.mechanicalBasis.kind === 'label') {
      const label = raw.mechanicalBasis.value;
      const allHaveLabel = label !== null && knownMembers.every((id) => {
        const record = taskById.get(id);
        return record !== undefined && record.labels.includes(label);
      });
      alignment = allHaveLabel ? 'agrees' : 'conflicts';
      if (!allHaveLabel) {
        themeConflicts.push({
          claimId: `theme-basis-${shortHash(raw.key)}`,
          semantic: `theme ${raw.key} claims label ${String(label)} on every member`,
          mechanical: 'frozen labels do not contain that label on every member',
          resolution: 'mechanical-wins',
        });
      }
    } else if (raw.mechanicalBasis.kind === 'dependency-edge') {
      const edge = raw.mechanicalBasis.value;
      const valid = edge !== null && dependencyEdges.has(edge);
      alignment = valid ? 'agrees' : 'conflicts';
      if (!valid) {
        themeConflicts.push({
          claimId: `theme-basis-${shortHash(raw.key)}`,
          semantic: `theme ${raw.key} claims dependency edge ${String(edge)}`,
          mechanical: 'edge is not in the frozen baseline',
          resolution: 'mechanical-wins',
        });
      }
    }

    const unresolvedRefs = raw.evidenceRefs
      .map(resolveRef)
      .filter(/** @returns {ref is ResolvedEvidenceRef} */ (ref) => ref !== null);
    for (const ref of raw.evidenceRefs) {
      if (resolveRef(ref) !== null) continue;
      themeConflicts.push({
        claimId: `evidence-ref-${shortHash([raw.key, ref.taskId, ref.section].join('|'))}`,
        semantic: `theme ${raw.key} cites ${ref.taskId}#${ref.section}`,
        mechanical: 'section does not exist in the frozen material',
        resolution: 'mechanical-wins',
      });
    }

    // Domain completion is a statement about the DOMAIN, not about task status. A theme with an
    // open member task (or an open item) cannot be complete; the mechanical record wins there.
    const hasOpenMember = knownMembers.some((id) => {
      const record = taskById.get(id);
      return record !== undefined && record.status !== 'done';
    }) || knownMembers.some((id) => openItemTaskIds.has(id));
    let domainCompletion = raw.domainCompletion;
    let domainCompletionReason = raw.domainCompletionReason;
    if (domainCompletion === 'complete' && hasOpenMember) {
      domainCompletion = 'incomplete';
      domainCompletionReason = `${domainCompletionReason} [mechanical override: an open member task or open item remains]`;
      themeConflicts.push({
        claimId: `theme-domain-completion-${shortHash(raw.key)}`,
        semantic: `theme ${raw.key} claimed domainCompletion=complete`,
        mechanical: 'an open member task or open item remains',
        resolution: 'mechanical-wins',
      });
    }
    conflicts.push(...themeConflicts);

    const id = `theme-${shortHash(raw.key)}`;
    themeIdByKey.set(raw.key, id);
    themes.push({
      id,
      key: raw.key,
      title: raw.title,
      summary: raw.summary,
      taskIds: [...knownMembers].sort(compareStrings),
      evidenceRefs: unresolvedRefs,
      relationship: raw.relationship,
      domainCompletion,
      domainCompletionReason,
      mechanicalAlignment: alignment,
      mechanicalBasis: raw.mechanicalBasis,
      conflicts: themeConflicts,
    });
  }

  // Every task must be represented by a theme; an uncovered task becomes a deterministic
  // "adds" theme rather than silently vanishing.
  const covered = new Set(themes.flatMap((theme) => theme.taskIds));
  for (const record of snapshot.tasks) {
    if (covered.has(record.id)) continue;
    const key = `uncovered-${record.labels[0] ?? 'untagged'}`;
    let theme = themes.find((candidate) => candidate.key === key);
    if (theme === undefined) {
      const id = `theme-${shortHash(key)}`;
      themeIdByKey.set(key, id);
      theme = {
        id,
        key,
        title: `Uncovered tasks (${record.labels[0] ?? 'untagged'})`,
        summary: 'Tasks the semantic pass did not place in a theme; retained mechanically so the report is complete.',
        taskIds: [],
        evidenceRefs: [],
        relationship: 'mechanical-fallback',
        domainCompletion: 'incomplete',
        domainCompletionReason: 'Uncovered tasks remain',
        mechanicalAlignment: 'adds',
        mechanicalBasis: { kind: 'none', value: null },
        conflicts: [],
      };
      themes.push(theme);
    }
    theme.taskIds.push(record.id);
    theme.taskIds.sort(compareStrings);
    themeKeyByTask.set(record.id, key);
    if (record.status !== 'done') theme.domainCompletion = 'incomplete';
  }
  themes.sort((a, b) => compareStrings(a.key, b.key));

  // ── developments (global timeline) ──
  /** @type {ReportDevelopment[]} */
  const developments = [];
  for (const entry of options.synthesis.timeline) {
    const record = taskById.get(entry.taskId);
    if (record === undefined) {
      conflicts.push({
        claimId: `timeline-${shortHash(entry.taskId)}`,
        semantic: `timeline names task ${entry.taskId}`,
        mechanical: 'task is not in the frozen snapshot',
        resolution: 'mechanical-wins',
      });
      continue;
    }
    const themeKey = entry.themeKey !== '' ? entry.themeKey : (themeKeyByTask.get(record.id) ?? '');
    const themeId = themeIdByKey.get(themeKey);
    if (themeId === undefined) {
      conflicts.push({
        claimId: `timeline-theme-${shortHash([entry.taskId, entry.themeKey].join('|'))}`,
        semantic: `timeline places ${entry.taskId} in theme ${entry.themeKey}`,
        mechanical: 'theme key is not in the frozen theme set',
        resolution: 'mechanical-wins',
      });
      continue;
    }
    developments.push({
      id: `dev-${shortHash([record.id, themeKey].join('|'))}`,
      themeId,
      taskId: record.id,
      at: record.lastEventAt,
      expectation: entry.expectation,
      evidence: entry.evidenceRefs.map(resolveRef).filter(/** @returns {ref is ResolvedEvidenceRef} */ (ref) => ref !== null),
      interpretation: entry.interpretation,
      currentBoundary: entry.currentBoundary,
    });
  }
  const developmentTaskIds = new Set(developments.map((development) => development.taskId));
  for (const record of snapshot.tasks) {
    if (developmentTaskIds.has(record.id)) continue;
    const semantics = taskSemantics.find((entry) => entry.taskId === record.id);
    const themeKey = themeKeyByTask.get(record.id) ?? '';
    const themeId = themeIdByKey.get(themeKey) ?? themes[0]?.id ?? '';
    developments.push({
      id: `dev-${shortHash([record.id, 'fallback'].join('|'))}`,
      themeId,
      taskId: record.id,
      at: record.lastEventAt,
      expectation: semantics?.development.expectation ?? `Expectation not produced for ${record.id}.`,
      evidence: semantics?.development.evidenceRefs ?? [],
      interpretation: semantics?.development.interpretation ?? 'No semantic interpretation was recorded.',
      currentBoundary: semantics?.development.currentBoundary ?? 'Uninterpreted.',
    });
  }
  developments.sort((a, b) => {
    if (a.at === null && b.at === null) return compareStrings(a.taskId, b.taskId);
    if (a.at === null) return 1;
    if (b.at === null) return -1;
    const diff = Date.parse(a.at) - Date.parse(b.at);
    return diff !== 0 ? diff : compareStrings(a.taskId, b.taskId);
  });

  // ── semantic-vs-mechanical comparison ──
  const agreements = themes
    .filter((theme) => theme.mechanicalAlignment === 'agrees')
    .map((theme) => ({
      themeId: theme.id,
      fact: `${theme.mechanicalBasis.kind}:${String(theme.mechanicalBasis.value)}`,
      mechanical: 'frozen snapshot confirms the basis for every member',
    }));
  const additions = themes
    .filter((theme) => theme.mechanicalAlignment === 'adds')
    .map((theme) => ({
      themeId: theme.id,
      added: `${theme.title}: ${theme.summary}`,
      whyMechanicalMisses: 'the grouping is an interpretation, not a status/label/dependency fact',
    }));

  const mechanicalFactsHash = sha256Text(canonicalJson(baseline));

  /** @type {SemanticReport} */
  const report = {
    schema: REPORT_SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    promptVersion: PROMPT_VERSION,
    generatedAt,
    snapshotHash: snapshot.snapshotHash,
    inputHash: input.inputHash,
    provider: {
      id: provider.id,
      kind: provider.kind,
      model: provider.model,
      ...(typeof provider.profile === 'string' && provider.profile !== '' ? { profile: provider.profile } : {}),
      ...(typeof provider.protocol === 'string' && provider.protocol !== '' ? { protocol: provider.protocol } : {}),
      ...(Array.isArray(provider.command) && provider.command.length > 0 ? { command: [...provider.command] } : {}),
    },
    determinism: {
      mechanical: 'deterministic',
      semantic: 'model-dependent',
      replay: 'byte-identical-from-recorded-responses',
      citations: 'deferred-to-THSR-003',
      note: 'Mechanical facts are frozen. Semantic prose depends on the configured model; replay from the recorded raw responses is byte-stable, and a different model response changes semantic content only.',
    },
    mechanicalBaseline: baseline,
    mechanicalFactsHash,
    sourceRefs: snapshot.tasks
      .map((task) => ({
        taskId: task.id,
        sourcePath: task.sourcePath,
        contentHash: task.contentHash,
        bodyBytes: task.bodyBytes,
      }))
      .sort((a, b) => compareStrings(a.taskId, b.taskId)),
    taskSemantics,
    themes,
    developments,
    openItems: sortOpenItems(openItems),
    semanticVsMechanical: {
      mechanicalFactsHash,
      agreements,
      additions,
      conflicts,
    },
    reportHash: '',
  };
  if (options.priorAdjudications !== undefined) {
    report.priorAdjudications = options.priorAdjudications;
  }
  report.reportHash = reportHashOf(report);
  return report;
}

/**
 * Report hash: canonical JSON of the report WITHOUT `generatedAt` and `reportHash`.
 * @param {SemanticReport | Record<string, unknown>} report
 * @returns {string}
 */
export function reportHashOf(report) {
  /** @type {Record<string, unknown>} */
  const hashInput = { .../** @type {Record<string, unknown>} */ (report) };
  delete hashInput.generatedAt;
  delete hashInput.reportHash;
  return sha256Text(canonicalJson(hashInput));
}

// ── strict JSON Schema validation ───────────────────────────────────────────────────────────

/**
 * @returns {Record<string, unknown>}
 */
function loadReportSchema(schemaPath = null) {
  // The schema is imported (not read from a path) so the same bytes exist in a source
  // checkout, a `dist-server` build and the e2e server's single-file bundle.
  if (typeof schemaPath !== 'string' || schemaPath === '') return reportSchema;
  return JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
}

/**
 * @param {unknown} value
 * @param {string} type
 * @returns {boolean}
 */
function hasJsonType(value, type) {
  switch (type) {
    case 'object': return isRecord(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return false;
  }
}

/**
 * Strict validator for the JSON Schema subset used by `task-history-report.schema.json`.
 * Supports `$ref` into local `$defs`, `type` (string or array), `enum`, `const`, `required`,
 * `properties`, `additionalProperties: false`, `items`, `minItems`, `maxItems`, `minLength`,
 * `maxLength`, `pattern`, `minimum` and `maximum`.
 *
 * @param {unknown} value
 * @param {Record<string, unknown>} schema
 * @param {Record<string, unknown>} root
 * @param {string} pointer
 * @param {string[]} errors
 * @returns {void}
 */
function validateSchemaNode(value, schema, root, pointer, errors) {
  if (typeof schema.$ref === 'string') {
    const ref = schema.$ref;
    if (!ref.startsWith('#/$defs/')) {
      errors.push(`${pointer}: unsupported $ref ${ref}`);
      return;
    }
    const defs = isRecord(root.$defs) ? root.$defs : {};
    const target = defs[ref.slice('#/$defs/'.length)];
    if (!isRecord(target)) {
      errors.push(`${pointer}: unresolved $ref ${ref}`);
      return;
    }
    validateSchemaNode(value, target, root, pointer, errors);
    return;
  }
  if (Object.prototype.hasOwnProperty.call(schema, 'const') && value !== schema.const) {
    errors.push(`${pointer}: expected const ${JSON.stringify(schema.const)}`);
    return;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${pointer}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((type) => typeof type === 'string' && hasJsonType(value, type));
    if (!ok) {
      errors.push(`${pointer}: expected type ${types.join('|')}, got ${Array.isArray(value) ? 'array' : typeof value}`);
      return;
    }
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${pointer}: string shorter than ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${pointer}: string longer than ${schema.maxLength}`);
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${pointer}: string does not match ${schema.pattern}`);
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${pointer}: number below ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${pointer}: number above ${schema.maximum}`);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${pointer}: fewer than ${schema.minItems} items`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${pointer}: more than ${schema.maxItems} items`);
    }
    if (isRecord(schema.items)) {
      value.forEach((item, index) => {
        validateSchemaNode(item, /** @type {Record<string, unknown>} */ (schema.items), root, `${pointer}[${index}]`, errors);
      });
    }
  }
  if (isRecord(value) && (isRecord(schema.properties) || schema.additionalProperties === false || isRecord(schema.additionalProperties))) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === 'string' && !Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push(`${pointer}: missing required property ${key}`);
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        validateSchemaNode(child, /** @type {Record<string, unknown>} */ (properties[key]), root, `${pointer}.${key}`, errors);
        continue;
      }
      if (schema.additionalProperties === false) {
        errors.push(`${pointer}: unexpected property ${key}`);
      } else if (isRecord(schema.additionalProperties)) {
        validateSchemaNode(child, schema.additionalProperties, root, `${pointer}.${key}`, errors);
      }
    }
  }
}

/**
 * Validates a report document against the versioned strict schema.
 * @param {unknown} report
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateReport(report, schemaPath = null) {
  /** @type {string[]} */
  const errors = [];
  const schema = loadReportSchema(schemaPath);
  validateSchemaNode(report, schema, schema, '$', errors);
  return { ok: errors.length === 0, errors };
}

// ── config ─────────────────────────────────────────────────────────────────────────────────

/**
 * @param {string} settingsPath
 * @returns {ReportSettings}
 */
export function readSettings(settingsPath) {
  const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  invariant(isRecord(parsed), 'settings must be an object');
  invariant(parsed.schema === SETTINGS_SCHEMA, `settings.schema must be ${SETTINGS_SCHEMA}`);
  const provider = parsed.provider;
  invariant(isRecord(provider), 'settings.provider must be an object');
  if (provider.kind !== 'command') throw new Error('settings.provider.kind must be "command"');
  const command = stringArray(provider.command);
  if (command.length === 0) throw new Error('settings.provider.command must be a non-empty array');
  return {
    schema: SETTINGS_SCHEMA,
    provider: {
      kind: 'command',
      id: requireString(provider.id, 'settings.provider.id'),
      model: requireString(provider.model, 'settings.provider.model'),
      command,
      timeoutMs: typeof provider.timeoutMs === 'number' && provider.timeoutMs > 0 ? provider.timeoutMs : 60000,
    },
    batchSize: typeof parsed.batchSize === 'number' && parsed.batchSize > 0
      ? Math.trunc(parsed.batchSize)
      : DEFAULT_BATCH_SIZE,
    maxSectionChars: typeof parsed.maxSectionChars === 'number' && parsed.maxSectionChars > 0
      ? Math.trunc(parsed.maxSectionChars)
      : DEFAULT_MAX_SECTION_CHARS,
  };
}

// ── run orchestration ──────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} RunRecordBatch
 * @property {string} pass
 * @property {string} batchId
 * @property {string[]} taskIds
 * @property {string} promptHash
 * @property {string} rawResponse
 * @property {string} responseHash
 */

/**
 * @typedef {Object} RunRecord
 * @property {string} schema
 * @property {string} reportSchema
 * @property {string} promptVersion
 * @property {string} schemaVersion
 * @property {string} snapshotHash
 * @property {string} inputHash
 * @property {string} generatedAt
 * @property {ReportProvider} provider
 * @property {boolean} modelDependentVariation
 * @property {RunRecordBatch[]} batches
 * @property {Record<string, unknown>} [priorAdjudications] prior decisions embedded in the report
 * @property {string} reportHash
 * @property {string} reportPath
 */

/**
 * @param {FrozenInput} input
 * @param {ReportSettings} settings
 * @param {string} generatedAt
 * @param {Record<string, unknown>} [priorAdjudications] optional already-filtered prior decisions
 * @returns {{ report: SemanticReport, runRecord: RunRecord, reportPath: string, runRecordPath: string }}
 */
export function generateReport(input, settings, generatedAt, priorAdjudications) {
  /** @type {ExtractionResponse[]} */
  const extractions = [];
  /** @type {RunRecordBatch[]} */
  const batches = [];
  const taskIds = input.snapshot.tasks.map((task) => task.id);
  for (const batch of planBatches(taskIds, settings.batchSize)) {
    const prompt = buildExtractionPrompt(input, batch, settings.maxSectionChars);
    const result = callProvider(settings.provider, prompt);
    const extraction = validateExtractionResponse(result.parsed);
    if (extraction.batchId !== batch.batchId) {
      throw new Error(`provider returned batchId ${extraction.batchId}, expected ${batch.batchId}`);
    }
    extractions.push(extraction);
    batches.push({
      pass: 'task-extraction',
      batchId: batch.batchId,
      taskIds: [...batch.taskIds],
      promptHash: result.promptHash,
      rawResponse: result.raw,
      responseHash: sha256Text(result.raw),
    });
  }
  const synthesisPrompt = buildSynthesisPrompt(extractions);
  const synthesisResult = callProvider(settings.provider, synthesisPrompt);
  const synthesis = validateSynthesisResponse(synthesisResult.parsed);
  batches.push({
    pass: 'theme-synthesis',
    batchId: String(synthesisPrompt.batchId),
    taskIds: [],
    promptHash: synthesisResult.promptHash,
    rawResponse: synthesisResult.raw,
    responseHash: sha256Text(synthesisResult.raw),
  });

  const report = buildReport({ input, extractions, synthesis, provider: settings.provider, generatedAt, priorAdjudications });
  const validation = validateReport(report);
  if (!validation.ok) {
    throw new Error(`generated report is not schema-valid:\n${validation.errors.join('\n')}`);
  }
  /** @type {RunRecord} */
  const runRecord = {
    schema: RUN_RECORD_SCHEMA,
    reportSchema: REPORT_SCHEMA,
    promptVersion: PROMPT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    snapshotHash: input.snapshot.snapshotHash,
    inputHash: input.inputHash,
    generatedAt,
    provider: {
      id: settings.provider.id,
      kind: settings.provider.kind,
      model: settings.provider.model,
      command: [...settings.provider.command],
    },
    modelDependentVariation: true,
    batches,
    reportHash: report.reportHash,
    reportPath: '',
  };
  if (priorAdjudications !== undefined) {
    runRecord.priorAdjudications = priorAdjudications;
  }
  return { report, runRecord, reportPath: '', runRecordPath: '' };
}

/**
 * Rebuilds a report from a run record's recorded raw responses, with no provider call.
 * @param {FrozenInput} input
 * @param {RunRecord} runRecord
 * @returns {SemanticReport}
 */
export function replayReport(input, runRecord) {
  invariant(runRecord.schema === RUN_RECORD_SCHEMA, `run record schema must be ${RUN_RECORD_SCHEMA}`);
  /** @type {ExtractionResponse[]} */
  const extractions = [];
  /** @type {SynthesisResponse | null} */
  let synthesis = null;
  for (const batch of runRecord.batches) {
    const parsed = JSON.parse(batch.rawResponse);
    if (batch.pass === 'task-extraction') {
      extractions.push(validateExtractionResponse(parsed));
    } else if (batch.pass === 'theme-synthesis') {
      synthesis = validateSynthesisResponse(parsed);
    } else {
      throw new Error(`unknown recorded pass ${batch.pass}`);
    }
  }
  if (synthesis === null) throw new Error('run record has no theme-synthesis response');
  const report = buildReport({
    input,
    extractions,
    synthesis,
    provider: {
      kind: runRecord.provider.kind,
      id: runRecord.provider.id,
      model: runRecord.provider.model,
      ...(Array.isArray(runRecord.provider.command) && runRecord.provider.command.length > 0
        ? { command: [...runRecord.provider.command] }
        : {}),
      ...(typeof runRecord.provider.profile === 'string' ? { profile: runRecord.provider.profile } : {}),
      ...(typeof runRecord.provider.protocol === 'string' ? { protocol: runRecord.provider.protocol } : {}),
    },
    generatedAt: runRecord.generatedAt,
    priorAdjudications: runRecord.priorAdjudications,
  });
  if (report.reportHash !== runRecord.reportHash) {
    throw new Error(`replayed report hash ${report.reportHash} does not match run record ${runRecord.reportHash}`);
  }
  return report;
}

// ── CLI ────────────────────────────────────────────────────────────────────────────────────

/** @returns {string} */
function usage() {
  return [
    'usage: node scripts/task-history-report.mjs <freeze|generate|replay|validate> [options]',
    '',
    'freeze    embed the frozen THSR-001 snapshot + baseline + task text into one input manifest',
    'generate  run the configured provider and write report.json + run-record.json',
    'replay    rebuild the report from recorded responses (no provider call)',
    'validate  validate a report against scripts/task-history-report.schema.json',
    '',
    'options:',
    '  --snapshot <file>     freeze: THSR-001 snapshot manifest',
    '  --baseline <file>     freeze: THSR-001 mechanical baseline',
    '  --tasks-dir <dir>     freeze: frozen task directory',
    '  --input <file>        generate/replay: frozen input manifest',
    '  --settings <file>     generate: provider/settings document',
    '  --judgments <file>    generate: judgment store; only in-scope, non-expired prior decisions are consumed',
    '  --run-record <file>   replay: run record with raw responses',
    '  --report <file>       validate: report document',
    '  --schema <file>       validate: schema override (default: the shipped schema)',
    '  --out <file>          write the single JSON document here',
    '  --out-dir <dir>       generate: write report.json + run-record.json here',
    '  --now <iso>           generate: freeze report.generatedAt',
    '  --print               print the JSON document even when a path was given',
    '  --json                validate: print the machine-readable result',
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
    if (name === 'print' || name === 'json') {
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
 * @param {string} outPath
 * @param {unknown} payload
 * @returns {void}
 */
function writeJson(outPath, payload) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * CLI entry point (exported so tests drive the real argv path without a subprocess).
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
  try {
    if (command === 'freeze') {
      const snapshot = flags.get('snapshot');
      const baseline = flags.get('baseline');
      const tasksDir = flags.get('tasks-dir');
      const out = flags.get('out');
      if (typeof snapshot !== 'string' || typeof baseline !== 'string' || typeof tasksDir !== 'string' || typeof out !== 'string') {
        throw new Error('freeze needs --snapshot, --baseline, --tasks-dir and --out');
      }
      const frozen = buildFrozenInput({ snapshotPath: snapshot, baselinePath: baseline, tasksDir });
      writeJson(out, frozen);
      process.stdout.write(`${JSON.stringify({
        inputPath: displayPath(out),
        inputHash: frozen.inputHash,
        snapshotHash: frozen.snapshot.snapshotHash,
        taskCount: frozen.snapshot.tasks.length,
      }, null, 2)}\n`);
      return 0;
    }

    if (command === 'generate') {
      const inputPath = flags.get('input');
      const settingsPath = flags.get('settings');
      const outDir = flags.get('out-dir');
      if (typeof inputPath !== 'string' || typeof settingsPath !== 'string' || typeof outDir !== 'string') {
        throw new Error('generate needs --input, --settings and --out-dir');
      }
      const nowFlag = flags.get('now');
      const generatedAt = typeof nowFlag === 'string' ? nowFlag : new Date().toISOString();
      const input = readFrozenInput(inputPath);
      const settings = readSettings(settingsPath);
      const judgmentsFlag = flags.get('judgments');
      /** @type {Record<string, unknown>|undefined} */
      let priorAdjudications;
      if (typeof judgmentsFlag === 'string') {
        const store = readJudgmentStore(judgmentsFlag);
        const prior = selectPriorJudgments(store, {
          snapshotHash: input.snapshot.snapshotHash,
          taskIds: input.snapshot.tasks.map((task) => task.id),
        }, generatedAt);
        priorAdjudications = summarizePriorJudgments(prior);
      }
      const result = generateReport(input, settings, generatedAt, priorAdjudications);
      const reportPath = path.join(outDir, 'report.json');
      const runRecordPath = path.join(outDir, 'run-record.json');
      result.runRecord.reportPath = displayPath(reportPath);
      writeJson(reportPath, result.report);
      writeJson(runRecordPath, result.runRecord);
      process.stdout.write(`${JSON.stringify({
        reportPath: displayPath(reportPath),
        runRecordPath: displayPath(runRecordPath),
        reportHash: result.report.reportHash,
        snapshotHash: result.report.snapshotHash,
        provider: result.report.provider,
        themeCount: result.report.themes.length,
        developmentCount: result.report.developments.length,
        openItemCount: result.report.openItems.length,
      }, null, 2)}\n`);
      return 0;
    }

    if (command === 'replay') {
      const inputPath = flags.get('input');
      const runRecordPath = flags.get('run-record');
      if (typeof inputPath !== 'string' || typeof runRecordPath !== 'string') {
        throw new Error('replay needs --input and --run-record');
      }
      const input = readFrozenInput(inputPath);
      const runRecord = /** @type {RunRecord} */ (JSON.parse(fs.readFileSync(runRecordPath, 'utf8')));
      const report = replayReport(input, runRecord);
      const out = flags.get('out');
      const outPath = typeof out === 'string' ? out : null;
      if (outPath !== null) writeJson(outPath, report);
      if (outPath === null || flags.get('print') === true) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${JSON.stringify({
          reportPath: displayPath(outPath),
          reportHash: report.reportHash,
          reproduced: report.reportHash === runRecord.reportHash,
        }, null, 2)}\n`);
      }
      return 0;
    }

    if (command === 'validate') {
      const reportPath = flags.get('report');
      if (typeof reportPath !== 'string') throw new Error('validate needs --report');
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      const result = validateReport(report);
      if (flags.get('json') === true) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${result.ok ? 'report is schema-valid' : 'report is INVALID'}\n`);
        for (const error of result.errors) process.stderr.write(`  ${error}\n`);
      }
      return result.ok ? 0 : 1;
    }

    process.stderr.write(`${usage()}\n`);
    return 2;
  } catch (error) {
    process.stderr.write(`task-history-report: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
