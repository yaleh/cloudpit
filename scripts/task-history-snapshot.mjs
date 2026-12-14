#!/usr/bin/env node
/**
 * task-history-snapshot.mjs — the read-only Quay provider snapshot and the deterministic
 * mechanical baseline for the task-history comparison report (THSR stage 1).
 *
 * WHAT THIS IS. One executable layer, three verbs:
 *
 *   snapshot  Read the project's Quay task store through a read-only adapter, discover the
 *             eligible tasks from the CONFIGURED time window, resolve each selected task's
 *             explicit `depends_on` closure, freeze the normalized inputs with stable content
 *             hashes, and write a versioned manifest.
 *   baseline  Derive the mechanical baseline from a frozen manifest ALONE (offline replay). It
 *             never opens the task store, so a replay cannot drift with mutable task content.
 *   run       Both, writing `<out-dir>/manifest.json` and `<out-dir>/baseline.json`.
 *
 * WHY THE NATIVE STORE IS READ DIRECTLY. The Quay ABI was inspected first (2026-12-14, quay
 * 0.35.0): `quay task list --json` and `quay task view --json` both project a task down to
 * `{id,title,status,labels,parent,children,role,extra,body,goal_ac,updatedAt}` — `depends_on`
 * is parsed by the native provider but not exposed by any read verb. The explicit dependency
 * closure therefore cannot be obtained from the list/get surface. The narrowest read-only
 * support that DOES yield it is the native provider's own storage: `tasks/<id>.md` frontmatter
 * plus the `.quay/task-status-events.jsonl` transition log. Both are opened read-only here
 * (`readFileSync` / `readdirSync` / `statSync`); the only files this script ever writes are the
 * caller-named manifest/baseline outputs.
 *
 * READ-ONLY DISCIPLINE. Every task read goes through `readTaskFile`, which has no write path.
 * The CLI's only writes are `writeFileSync(outPath, ...)` for the manifest/baseline the caller
 * asked for (`--out` / `--out-dir`). `task source remains unchanged` is a test criterion, not
 * an assumption: see `scripts/task-history-snapshot.test.mjs`.
 *
 * DETERMINISM. `snapshotHash` is SHA-256 over a canonicalised hash input (sorted task ids, sorted
 * labels/dependencies, sorted edges, the window, truncation and read-error metadata) and
 * deliberately EXCLUDES the query time, so two reads of unchanged content produce the same
 * hash. `baseline` copies no query-time field either, so replaying a manifest is byte-stable.
 *
 * TIME SOURCE. The primary history timestamp is the `at` field of a status-transition event in
 * `.quay/task-status-events.jsonl`. When a task has no parseable event timestamp at all, the
 * manifest records `timeSource: "none"` (or `"file-mtime"` when mtime-based selection is enabled
 * for it) and lists it under `timeSource.missingHistoryTimestamps`; the baseline mirrors that as
 * incomplete-input metadata. A malformed event line, a malformed task file, a missing task file
 * and an unreadable task file are all recorded in `readErrors` rather than aborting the run, and
 * the baseline exposes `incompleteInput.hasReadErrors`.
 *
 * NOT IN THIS STAGE (by design): no model/provider call, no semantic interpretation, no task
 * write, no Cockpit UI. See `config/task-history-report.settings.example.json` for the config
 * shape and `docs/evidence/THSR-001/` for the frozen 10-task readings.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SNAPSHOT_SCHEMA = 'task-history-snapshot/v1';
export const BASELINE_SCHEMA = 'task-history-baseline/v1';
export const CONFIG_SCHEMA = 'task-history-report-config/v1';

const STATUS_EVENT_SOURCE = 'quay-task-status-event.at';
const MTIME_SOURCE = 'task-file-mtime';

/** This module's checkout root, used only to keep manifest paths repo-relative/portable. */
const MODULE_REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * Renders an input path for the manifest: repo-relative when it sits inside this checkout, else
 * absolute. Evidence artifacts must not pin a worktree's absolute path (fan-in removes worktrees).
 * @param {string} filePath
 * @returns {string}
 */
function displayPath(filePath) {
  const absolute = path.resolve(filePath);
  const relative = path.relative(MODULE_REPO_ROOT, absolute);
  if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative;
  return absolute;
}

/** @typedef {{ from: string, to: string }} WindowSpec */
/** @typedef {{ from: string, to: string, fromMs: number, toMs: number }} Window */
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
 * @property {'status-event'|'file-mtime'|'none'} timeSource
 * @property {string|null} lastEventAt
 * @property {'status-event'|'file-mtime'|'dependency-closure'} selection
 */
/**
 * @typedef {Object} ReadError
 * @property {string} source
 * @property {string} path
 * @property {string} kind
 * @property {string} detail
 */
/**
 * @typedef {Object} SnapshotManifest
 * @property {string} schema
 * @property {{ generatedAt: string, window: { from: string, to: string }, selection: string, tasksDir: string, eventsFile: string, includeTasksWithoutHistoryByMtime: boolean }} query
 * @property {{ primary: string, fallback: string, perTask: Record<string, 'status-event'|'file-mtime'|'none'>, missingHistoryTimestamps: string[] }} timeSource
 * @property {TaskRecord[]} tasks
 * @property {{ roots: string[], addedByClosure: string[], edges: { task: string, dependsOn: string }[] }} dependencyClosure
 * @property {ReadError[]} readErrors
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
 * @property {{ task: string, dependsOn: string[] }[]} explicitDependencies
 * @property {{ from: string, to: string }[]} dependencyEdges
 * @property {{ id: string, status: string, selection: string }[]} closureTasks
 * @property {{ primary: string, fallback: string, counts: Record<string, number>, missingHistoryTimestamps: string[] }} timestampSource
 * @property {{ hasReadErrors: boolean, readErrorCount: number, readErrors: ReadError[], truncated: boolean, rootsOmitted: number, missingHistoryTimestamps: string[] }} incompleteInput
 */
/**
 * @typedef {Object} SnapshotOptions
 * @property {string} tasksDir
 * @property {string} eventsFile
 * @property {WindowSpec} window
 * @property {number} maxTasks
 * @property {boolean} includeTasksWithoutHistoryByMtime
 * @property {string=} generatedAt
 */
/**
 * @typedef {Object} TaskFileReading
 * @property {boolean} ok
 * @property {string} [kind]
 * @property {string} [detail]
 * @property {string} [raw]
 * @property {Record<string, unknown>} [data]
 */

/**
 * Lexicographic ordering that does not depend on the host locale.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * True when the value is a plain object (not null, not an array).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively sorts object keys so JSON serialisation of equal data is byte-identical.
 * @param {unknown} value
 * @returns {unknown}
 */
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (isRecord(value)) {
    /** @type {Record<string, unknown>} */
    const sorted = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      sorted[key] = sortValue(value[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Canonical JSON of a value: sorted keys, no whitespace. Used ONLY for hashing, never for output.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  return JSON.stringify(sortValue(value));
}

/**
 * SHA-256 of one UTF-8 string, prefixed so every digest in the artifacts is self-describing.
 * @param {string} text
 * @returns {string}
 */
function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/**
 * SHA-256 of raw file bytes.
 * @param {Buffer} bytes
 * @returns {string}
 */
function sha256Bytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Parses one instant (ISO-8601 string or epoch milliseconds) to epoch ms, or `null`.
 * @param {unknown} value
 * @returns {number|null}
 */
export function parseInstant(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Trims surrounding single/double quotes from a scalar.
 * @param {string} value
 * @returns {string}
 */
function unquote(value) {
  const text = value.trim();
  if (
    text.length >= 2
    && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * Parses the SUBSET of YAML frontmatter the native Quay store uses for the fields this adapter
 * needs (`id`, `title`, `status`, `labels`, `depends_on`). It is deliberately not a general YAML
 * parser: quoted scalars, inline scalars, block lists and folded multi-line scalars are handled;
 * nested mappings are kept as a joined scalar and ignored by consumers.
 *
 * @param {string} text
 * @returns {{ ok: true, data: Record<string, unknown> } | { ok: false, reason: string }}
 */
export function parseTaskFrontmatter(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { ok: false, reason: 'missing-frontmatter' };
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index;
      break;
    }
  }
  if (end < 0) return { ok: false, reason: 'unterminated-frontmatter' };

  /** @type {Record<string, unknown>} */
  const data = {};
  let index = 1;
  while (index < end) {
    const line = lines[index];
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    if (/^\s/.test(line)) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (match === null) {
      index += 1;
      continue;
    }
    const key = match[1];
    const inline = match[2].trim();

    let cursor = index + 1;
    const continuation = [];
    while (cursor < end) {
      const candidate = lines[cursor];
      if (candidate.trim() === '' || /^\s/.test(candidate)) {
        continuation.push(candidate);
        cursor += 1;
        continue;
      }
      break;
    }

    if (inline !== '') {
      const items = continuation.map((item) => item.trim()).filter((item) => item !== '');
      const isBlockList = items.length > 0 && items.every((item) => item.startsWith('- ') || item === '-');
      data[key] = items.length === 0 || isBlockList
        ? unquote(inline)
        : [unquote(inline), ...items].join(' ');
    } else {
      const items = continuation.map((item) => item.trim()).filter((item) => item !== '');
      if (items.length === 0) {
        data[key] = null;
      } else if (items.every((item) => item.startsWith('- ') || item === '-')) {
        data[key] = items
          .map((item) => (item === '-' ? '' : item.slice(2)))
          .map((item) => unquote(item))
          .filter((item) => item !== '');
      } else {
        data[key] = items.join(' ');
      }
    }
    index = cursor;
  }
  return { ok: true, data };
}

/**
 * Reads a string field, or `null` when absent/blank.
 * @param {Record<string, unknown>} data
 * @param {string} key
 * @returns {string|null}
 */
function readStringField(data, key) {
  const value = data[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Reads a string-list field (block list, inline list, or empty `[]`), always an array.
 * @param {Record<string, unknown>} data
 * @param {string} key
 * @returns {string[]}
 */
function readStringListField(data, key) {
  const value = data[key];
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string' && item !== '').map((item) => item.trim());
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (text === '' || text === '[]' || text === 'null') return [];
    if (text.startsWith('[') && text.endsWith(']')) {
      const inner = text.slice(1, -1).trim();
      if (inner === '') return [];
      return inner
        .split(',')
        .map((item) => unquote(item.trim()))
        .filter((item) => item !== '');
    }
    return [unquote(text)];
  }
  return [];
}

/**
 * Reads one task file read-only and validates its identity against the file name.
 *
 * @param {string} tasksDir
 * @param {string} id
 * @returns {TaskFileReading}
 */
export function readTaskFile(tasksDir, id) {
  const filePath = path.join(tasksDir, `${id}.md`);
  let bytes;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error).code ?? 'unknown';
    return { ok: false, kind: 'read-failed', detail: `${code} while reading ${id}.md` };
  }
  const raw = bytes.toString('utf8');
  const parsed = parseTaskFrontmatter(raw);
  if (!parsed.ok) {
    return { ok: false, kind: 'malformed-frontmatter', detail: `${id}.md: ${parsed.reason}` };
  }
  const declaredId = readStringField(parsed.data, 'id');
  if (declaredId !== id) {
    return {
      ok: false,
      kind: 'malformed-frontmatter',
      detail: `${id}.md: frontmatter id is ${JSON.stringify(declaredId)}`,
    };
  }
  const status = readStringField(parsed.data, 'status');
  if (status === null) {
    return { ok: false, kind: 'malformed-frontmatter', detail: `${id}.md: frontmatter has no status` };
  }
  return { ok: true, raw, data: parsed.data };
}

/**
 * Reads the transition log read-only. Malformed lines and unusable timestamps are recorded as
 * errors, never thrown: the caller reports them in the manifest.
 *
 * @param {string} eventsFile
 * @returns {{ events: { taskId: string, atMs: number, at: string }[], readErrors: ReadError[] }}
 */
export function readStoreEvents(eventsFile) {
  /** @type {{ taskId: string, atMs: number, at: string }[]} */
  const events = [];
  /** @type {ReadError[]} */
  const readErrors = [];
  const eventsName = path.basename(eventsFile);

  let text;
  try {
    text = fs.readFileSync(eventsFile, 'utf8');
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error).code ?? 'unknown';
    readErrors.push({
      source: 'events-file',
      path: eventsName,
      kind: code === 'ENOENT' ? 'missing-events-file' : 'read-failed',
      detail: `${code} while reading ${eventsName}`,
    });
    return { events, readErrors };
  }

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      readErrors.push({
        source: 'events-file',
        path: eventsName,
        kind: 'malformed-event',
        detail: `line ${index + 1} is not JSON`,
      });
      continue;
    }
    if (!isRecord(entry) || typeof entry.taskId !== 'string' || entry.taskId === '') {
      readErrors.push({
        source: 'events-file',
        path: eventsName,
        kind: 'malformed-event',
        detail: `line ${index + 1} has no taskId`,
      });
      continue;
    }
    const rawAt = typeof entry.at === 'string' ? entry.at : entry.ts;
    const atMs = parseInstant(rawAt);
    if (atMs === null) {
      readErrors.push({
        source: 'events-file',
        path: eventsName,
        kind: 'invalid-event-timestamp',
        detail: `line ${index + 1} (task ${entry.taskId}) has no parseable at/ts`,
      });
      continue;
    }
    events.push({ taskId: entry.taskId, atMs, at: new Date(atMs).toISOString() });
  }
  return { events, readErrors };
}

/**
 * Lists the task ids present as regular `.md` files in the native store (read-only).
 * @param {string} tasksDir
 * @returns {string[]}
 */
function listTaskIds(tasksDir) {
  let names;
  try {
    names = fs.readdirSync(tasksDir);
  } catch {
    return [];
  }
  /** @type {string[]} */
  const ids = [];
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    const full = path.join(tasksDir, name);
    try {
      if (!fs.statSync(full).isFile()) continue;
    } catch {
      continue;
    }
    ids.push(name.slice(0, -'.md'.length));
  }
  return ids.sort(compareStrings);
}

/**
 * Normalizes a window spec: validates both ends, orders them, and attaches epoch milliseconds.
 * @param {WindowSpec} window
 * @returns {Window}
 */
export function normalizeWindow(window) {
  const fromMs = parseInstant(window.from);
  const toMs = parseInstant(window.to);
  if (fromMs === null || toMs === null) {
    throw new Error('window.from and window.to must be parseable instants');
  }
  if (fromMs >= toMs) throw new Error('window.from must be before window.to');
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), fromMs, toMs };
}

/**
 * Sorts read errors into a stable order so the hash and the output are deterministic.
 * @param {ReadError[]} readErrors
 * @returns {ReadError[]}
 */
function sortReadErrors(readErrors) {
  return [...readErrors].sort((a, b) =>
    compareStrings(a.source, b.source)
    || compareStrings(a.path, b.path)
    || compareStrings(a.kind, b.kind)
    || compareStrings(a.detail, b.detail));
}

/**
 * Discovers eligible tasks from the configured window and freezes the normalized inputs.
 *
 * The discovery contract (AC1): the caller supplies a WINDOW, never an id list. Roots are every
 * task with a status transition inside the window (plus, when enabled, files whose mtime is in
 * the window — the "missing history timestamp" path). The explicit `depends_on` closure of the
 * kept roots is added transitively.
 *
 * @param {SnapshotOptions} options
 * @returns {SnapshotManifest}
 */
export function buildSnapshot(options) {
  const window = normalizeWindow(options.window);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const { events, readErrors } = readStoreEvents(options.eventsFile);

  /** @type {Map<string, number>} */
  const lastEventByTask = new Map();
  /** @type {Map<string, number>} */
  const lastWindowEventByTask = new Map();
  for (const event of events) {
    const previous = lastEventByTask.get(event.taskId);
    if (previous === undefined || event.atMs > previous) lastEventByTask.set(event.taskId, event.atMs);
    if (event.atMs >= window.fromMs && event.atMs < window.toMs) {
      const inWindow = lastWindowEventByTask.get(event.taskId);
      if (inWindow === undefined || event.atMs > inWindow) lastWindowEventByTask.set(event.taskId, event.atMs);
    }
  }

  /** @type {Map<string, 'status-event'|'file-mtime'>} */
  const rootSelection = new Map();
  /** @type {Map<string, number>} */
  const rootSortMs = new Map();
  for (const [taskId, atMs] of lastWindowEventByTask) {
    rootSelection.set(taskId, 'status-event');
    rootSortMs.set(taskId, atMs);
  }

  /** @type {ReadError[]} */
  const errors = [...readErrors];
  if (options.includeTasksWithoutHistoryByMtime) {
    for (const id of listTaskIds(options.tasksDir)) {
      if (rootSelection.has(id)) continue;
      const filePath = path.join(options.tasksDir, `${id}.md`);
      let mtimeMs = null;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        mtimeMs = null;
      }
      if (mtimeMs === null) continue;
      if (mtimeMs >= window.fromMs && mtimeMs < window.toMs) {
        rootSelection.set(id, 'file-mtime');
        rootSortMs.set(id, mtimeMs);
      }
    }
  }

  const rootCandidates = [...rootSelection.keys()].sort(compareStrings);
  const orderedRoots = [...rootCandidates].sort((a, b) => {
    const aMs = rootSortMs.get(a) ?? -Infinity;
    const bMs = rootSortMs.get(b) ?? -Infinity;
    if (aMs !== bMs) return bMs - aMs;
    return compareStrings(a, b);
  });
  const limit = Math.max(0, Math.trunc(options.maxTasks));
  const keptRootsByAge = orderedRoots.slice(0, limit);
  const rootsOmitted = orderedRoots.slice(limit);
  // The kept set is decided by recency (above); its serialised order is alphabetical so the
  // manifest does not encode the scheduling order of equal-timestamp roots.
  const keptRoots = [...keptRootsByAge].sort(compareStrings);

  /** @type {Map<string, TaskFileReading>} */
  const readings = new Map();
  /** @param {string} id @returns {TaskFileReading} */
  const getReading = (id) => {
    const cached = readings.get(id);
    if (cached !== undefined) return cached;
    const reading = readTaskFile(options.tasksDir, id);
    readings.set(id, reading);
    if (!reading.ok) {
      errors.push({
        source: 'task-file',
        path: `${id}.md`,
        kind: reading.kind ?? 'read-failed',
        detail: reading.detail ?? `${id}.md could not be read`,
      });
    }
    return reading;
  };

  const selected = new Set(keptRoots);
  const queue = [...keptRoots];
  /** @type {{ task: string, dependsOn: string }[]} */
  const edges = [];
  while (queue.length > 0) {
    const taskId = /** @type {string} */ (queue.shift());
    const reading = getReading(taskId);
    if (!reading.ok || reading.data === undefined) continue;
    for (const dependency of readStringListField(reading.data, 'depends_on').sort(compareStrings)) {
      edges.push({ task: taskId, dependsOn: dependency });
      if (!selected.has(dependency)) {
        selected.add(dependency);
        queue.push(dependency);
      }
    }
  }

  /** @type {TaskRecord[]} */
  const tasks = [];
  /** @type {Record<string, 'status-event'|'file-mtime'|'none'>} */
  const timeSourcePerTask = {};
  /** @type {string[]} */
  const missingHistoryTimestamps = [];
  for (const id of [...selected].sort(compareStrings)) {
    const reading = getReading(id);
    if (!reading.ok || reading.raw === undefined || reading.data === undefined) continue;
    const lastEventMs = lastEventByTask.get(id);
    const selection = rootSelection.get(id) ?? 'dependency-closure';
    /** @type {'status-event'|'file-mtime'|'none'} */
    const timeSource = lastEventMs !== undefined
      ? 'status-event'
      : (selection === 'file-mtime' ? 'file-mtime' : 'none');
    timeSourcePerTask[id] = timeSource;
    if (timeSource !== 'status-event') missingHistoryTimestamps.push(id);
    tasks.push({
      id,
      title: readStringField(reading.data, 'title') ?? '',
      status: readStringField(reading.data, 'status') ?? '',
      labels: readStringListField(reading.data, 'labels').sort(compareStrings),
      dependsOn: readStringListField(reading.data, 'depends_on').sort(compareStrings),
      sourcePath: `${id}.md`,
      contentHash: sha256Bytes(Buffer.from(reading.raw, 'utf8')),
      bodyBytes: Buffer.byteLength(reading.raw, 'utf8'),
      timeSource,
      lastEventAt: lastEventMs === undefined ? null : new Date(lastEventMs).toISOString(),
      selection,
    });
  }

  const sortedEdges = [...edges].sort((a, b) =>
    compareStrings(a.task, b.task) || compareStrings(a.dependsOn, b.dependsOn));
  const sortedErrors = sortReadErrors(errors);
  const addedByClosure = [...selected]
    .filter((id) => !rootSelection.has(id))
    .sort(compareStrings);

  const hashInput = {
    schema: SNAPSHOT_SCHEMA,
    window: { from: window.from, to: window.to },
    tasks,
    dependencyClosure: { roots: keptRoots, addedByClosure, edges: sortedEdges },
    readErrors: sortedErrors,
    truncation: {
      truncated: rootsOmitted.length > 0,
      limit,
      rootCandidates: rootCandidates.length,
      rootsKept: keptRoots.length,
      rootsOmitted,
    },
  };

  return {
    schema: SNAPSHOT_SCHEMA,
    query: {
      generatedAt,
      window: { from: window.from, to: window.to },
      selection: 'status-events-window+explicit-dependency-closure',
      tasksDir: displayPath(options.tasksDir),
      eventsFile: displayPath(options.eventsFile),
      includeTasksWithoutHistoryByMtime: options.includeTasksWithoutHistoryByMtime,
    },
    timeSource: {
      primary: STATUS_EVENT_SOURCE,
      fallback: MTIME_SOURCE,
      perTask: timeSourcePerTask,
      missingHistoryTimestamps: missingHistoryTimestamps.sort(compareStrings),
    },
    tasks,
    dependencyClosure: {
      roots: keptRoots,
      addedByClosure,
      edges: sortedEdges,
    },
    readErrors: sortedErrors,
    truncation: {
      truncated: rootsOmitted.length > 0,
      limit,
      rootCandidates: rootCandidates.length,
      rootsKept: keptRoots.length,
      rootsOmitted,
    },
    snapshotHash: sha256Text(canonicalJson(hashInput)),
  };
}

/**
 * Counts occurrences of a string key and returns an object with sorted keys.
 * @param {string[]} values
 * @returns {Record<string, number>}
 */
function countValues(values) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  /** @type {Record<string, number>} */
  const out = {};
  for (const key of [...counts.keys()].sort(compareStrings)) out[key] = /** @type {number} */ (counts.get(key));
  return out;
}

/**
 * Derives the deterministic mechanical baseline from a frozen snapshot manifest ALONE.
 *
 * This function never touches the filesystem: it is the offline-replay path (AC2). Passing a
 * manifest built from changed task content is the only way to change the answer, which is what
 * makes replay auditable rather than a reread of mutable tasks.
 *
 * @param {unknown} manifest
 * @returns {MechanicalBaseline}
 */
export function buildBaseline(manifest) {
  if (!isRecord(manifest) || manifest.schema !== SNAPSHOT_SCHEMA) {
    throw new Error(`manifest is not a ${SNAPSHOT_SCHEMA} document`);
  }
  if (!Array.isArray(manifest.tasks)) throw new Error('manifest.tasks must be an array');
  if (typeof manifest.snapshotHash !== 'string') throw new Error('manifest.snapshotHash is missing');
  const closure = manifest.dependencyClosure;
  if (!isRecord(closure) || !Array.isArray(closure.edges)) {
    throw new Error('manifest.dependencyClosure.edges must be an array');
  }
  const truncation = manifest.truncation;
  if (!isRecord(truncation)) throw new Error('manifest.truncation is missing');
  const timeSource = manifest.timeSource;
  if (!isRecord(timeSource)) throw new Error('manifest.timeSource is missing');
  const missingHistoryTimestamps = Array.isArray(timeSource.missingHistoryTimestamps)
    ? [...timeSource.missingHistoryTimestamps].sort(compareStrings)
    : [];

  /** @type {TaskRecord[]} */
  const tasks = /** @type {TaskRecord[]} */ (manifest.tasks);
  const roots = Array.isArray(closure.roots) ? closure.roots : [];
  const rootSet = new Set(/** @type {string[]} */ (roots));
  // The comparison set is the ROOT selection; closure-only tasks are frozen inputs too, but they
  // are reported separately so a reader can never mistake an added prerequisite for a selected
  // change. `countScope` makes that explicit in the artifact itself.
  const rootTasks = tasks.filter((task) => rootSet.has(task.id));
  const closureTasks = tasks
    .filter((task) => !rootSet.has(task.id))
    .map((task) => ({ id: task.id, status: task.status, selection: task.selection }))
    .sort((a, b) => compareStrings(a.id, b.id));
  /** @type {string[]} */
  const statuses = rootTasks.map((task) => task.status);
  /** @type {string[]} */
  const labels = rootTasks.flatMap((task) => task.labels);
  const explicitDependencies = tasks
    .filter((task) => task.dependsOn.length > 0)
    .map((task) => ({ task: task.id, dependsOn: [...task.dependsOn].sort(compareStrings) }))
    .sort((a, b) => compareStrings(a.task, b.task));
  /** @type {{ from: string, to: string }[]} */
  const dependencyEdges = /** @type {{ task: string, dependsOn: string }[]} */ (closure.edges)
    .map((edge) => ({ from: edge.dependsOn, to: edge.task }))
    .sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to));
  const readErrors = Array.isArray(manifest.readErrors)
    ? /** @type {ReadError[]} */ (manifest.readErrors)
    : [];
  const rootsOmitted = Array.isArray(truncation.rootsOmitted) ? truncation.rootsOmitted : [];

  return {
    schema: BASELINE_SCHEMA,
    snapshotHash: manifest.snapshotHash,
    countScope: 'root-tasks',
    rootTaskCount: rootTasks.length,
    taskCount: tasks.length,
    statusCounts: countValues(statuses),
    labelCounts: countValues(labels),
    explicitDependencies,
    dependencyEdges,
    closureTasks,
    timestampSource: {
      primary: STATUS_EVENT_SOURCE,
      fallback: MTIME_SOURCE,
      counts: countValues(tasks.map((task) => task.timeSource)),
      missingHistoryTimestamps,
    },
    incompleteInput: {
      hasReadErrors: readErrors.length > 0,
      readErrorCount: readErrors.length,
      readErrors,
      truncated: truncation.truncated === true,
      rootsOmitted: rootsOmitted.length,
      missingHistoryTimestamps,
    },
  };
}

/**
 * Reads and validates a task-history config document.
 * @param {string} configPath
 * @returns {{ window: WindowSpec, tasksDir: string, eventsFile: string, maxTasks: number, includeTasksWithoutHistoryByMtime: boolean }}
 */
export function readConfig(configPath) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new Error(`could not read config ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed) || parsed.schema !== CONFIG_SCHEMA) {
    throw new Error(`config ${configPath} is not a ${CONFIG_SCHEMA} document`);
  }
  const window = parsed.window;
  if (!isRecord(window) || typeof window.from !== 'string' || typeof window.to !== 'string') {
    throw new Error(`config ${configPath} has no window {from,to}`);
  }
  const baseDir = path.dirname(path.resolve(configPath));
  /**
   * @param {unknown} value
   * @param {string} fallback
   * @returns {string}
   */
  const resolvePath = (value, fallback) => {
    const chosen = typeof value === 'string' && value !== '' ? value : fallback;
    return path.isAbsolute(chosen) ? chosen : path.resolve(baseDir, chosen);
  };
  const maxTasks = typeof parsed.maxTasks === 'number' && Number.isFinite(parsed.maxTasks)
    ? parsed.maxTasks
    : 500;
  return {
    window: { from: window.from, to: window.to },
    tasksDir: resolvePath(parsed.tasksDir, 'tasks'),
    eventsFile: resolvePath(parsed.eventsFile, path.join('.quay', 'task-status-events.jsonl')),
    maxTasks,
    includeTasksWithoutHistoryByMtime: parsed.includeTasksWithoutHistoryByMtime === true,
  };
}

/** Prints CLI usage. */
function usage() {
  return [
    'usage: node scripts/task-history-snapshot.mjs <snapshot|baseline|run> [options]',
    '',
    'snapshot  discover tasks in a window and write the frozen manifest',
    'baseline  derive the mechanical baseline from a frozen manifest (offline replay)',
    'run       snapshot + baseline into <out-dir>',
    '',
    'options:',
    '  --config <file>        task-history-report-config/v1 JSON document',
    '  --since <iso>          window start (overrides config)',
    '  --until <iso>          window end (overrides config)',
    '  --tasks-dir <dir>      native task store (default: <repo>/tasks)',
    '  --events <file>        transition log (default: <repo>/.quay/task-status-events.jsonl)',
    '  --max-tasks <n>        root-task limit; overflow is recorded as truncation (default: 500)',
    '  --include-mtime        also select task files whose mtime is in the window',
    '  --out <file>           write output here (snapshot/baseline); default: stdout',
    '  --out-dir <dir>        run: write manifest.json + baseline.json here',
    '  --manifest <file>      baseline: the frozen manifest to replay',
    '  --now <iso>            test seam: freeze query.generatedAt',
    '  --print                print the JSON payload even when --out/--out-dir is given',
  ].join('\n');
}

/**
 * Parses the CLI argv.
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
    if (name === 'include-mtime' || name === 'print') {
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
 * Writes a JSON file, creating its parent directory.
 * @param {string} outPath
 * @param {unknown} payload
 * @returns {void}
 */
function writeJson(outPath, payload) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

/**
 * CLI entry point. Exported so the test can drive the real argv path without a subprocess.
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
  if (command !== 'snapshot' && command !== 'baseline' && command !== 'run') {
    process.stderr.write(`${usage()}\n`);
    return 2;
  }
  const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

  try {
    if (command === 'baseline') {
      const manifestPath = flags.get('manifest');
      if (typeof manifestPath !== 'string') throw new Error('baseline needs --manifest <file>');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const baseline = buildBaseline(manifest);
      const out = flags.get('out');
      if (typeof out === 'string') writeJson(out, baseline);
      if (out === undefined || flags.get('print') === true) {
        process.stdout.write(`${JSON.stringify(baseline, null, 2)}\n`);
      }
      return 0;
    }

    /** @type {{ window: WindowSpec, tasksDir: string, eventsFile: string, maxTasks: number, includeTasksWithoutHistoryByMtime: boolean }} */
    let config;
    const configPath = flags.get('config');
    if (typeof configPath === 'string') {
      config = readConfig(configPath);
    } else {
      const since = flags.get('since');
      const until = flags.get('until');
      if (typeof since !== 'string' || typeof until !== 'string') {
        throw new Error('snapshot needs --config or both --since and --until');
      }
      config = {
        window: { from: since, to: until },
        tasksDir: path.join(repoRoot, 'tasks'),
        eventsFile: path.join(repoRoot, '.quay', 'task-status-events.jsonl'),
        maxTasks: 500,
        includeTasksWithoutHistoryByMtime: false,
      };
    }
    const sinceOverride = flags.get('since');
    const untilOverride = flags.get('until');
    if (typeof sinceOverride === 'string') config.window.from = sinceOverride;
    if (typeof untilOverride === 'string') config.window.to = untilOverride;
    const tasksDirFlag = flags.get('tasks-dir');
    if (typeof tasksDirFlag === 'string') config.tasksDir = path.resolve(tasksDirFlag);
    const eventsFlag = flags.get('events');
    if (typeof eventsFlag === 'string') config.eventsFile = path.resolve(eventsFlag);
    const maxTasksFlag = flags.get('max-tasks');
    if (typeof maxTasksFlag === 'string') config.maxTasks = Number(maxTasksFlag);
    if (flags.get('include-mtime') === true) config.includeTasksWithoutHistoryByMtime = true;
    const nowFlag = flags.get('now');
    const generatedAt = typeof nowFlag === 'string' ? nowFlag : undefined;

    const manifest = buildSnapshot({
      tasksDir: config.tasksDir,
      eventsFile: config.eventsFile,
      window: config.window,
      maxTasks: config.maxTasks,
      includeTasksWithoutHistoryByMtime: config.includeTasksWithoutHistoryByMtime,
      generatedAt,
    });
    const baseline = buildBaseline(manifest);

    if (command === 'snapshot') {
      const out = flags.get('out');
      if (typeof out === 'string') writeJson(out, manifest);
      if (out === undefined || flags.get('print') === true) {
        process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
      }
      return 0;
    }

    const outDir = flags.get('out-dir');
    if (typeof outDir !== 'string') throw new Error('run needs --out-dir <dir>');
    const manifestPath = path.join(outDir, 'manifest.json');
    const baselinePath = path.join(outDir, 'baseline.json');
    writeJson(manifestPath, manifest);
    writeJson(baselinePath, baseline);
    process.stdout.write(`${JSON.stringify({
      manifestPath,
      baselinePath,
      snapshotHash: manifest.snapshotHash,
      taskCount: baseline.taskCount,
      statusCounts: baseline.statusCounts,
      dependencyEdges: baseline.dependencyEdges,
    }, null, 2)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`task-history-snapshot: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
