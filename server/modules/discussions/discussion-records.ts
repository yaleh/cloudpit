/**
 * Discussion records: the durable identity and state of one discussion lane.
 *
 * A discussion is an independent (read-only) session forked from a message anchor of a
 * main-line session. This store keeps the facts that make that lane addressable and
 * resumable later:
 *
 *   · WHERE it came from — `sourceSessionId` (the main line) and `anchorId` (the message
 *     in that main line the context was frozen at);
 *   · WHICH independent session carries it — `forkSessionId`;
 *   · its LIFECYCLE — `active` / `ended`, never a deletion: an ended discussion is still
 *     readable and can be continued;
 *   · its VISIBILITY in the sidebar — `sidebarVisible`, deliberately independent of the
 *     lifecycle (see `discussion-lifecycle.ts`).
 *
 * One main line can have several anchors, and one anchor can have several discussions;
 * nothing here assumes a single lane per session or per anchor.
 *
 * Storage is the discussions module's OWN append-only JSONL file. It does not touch the
 * existing sessions database or its schema. Rows are facts, not mutations:
 *
 *   {kind:'created', record}          one immutable starting record per discussion
 *   {kind:'state', id, patch}         a later lifecycle/visibility change
 *
 * Reading folds the rows into the current record, so `end` (or any later change) can never
 * remove the `created` row that preserves the discussion's history. A malformed or
 * dangling row THROWS rather than being skipped: silently dropping records would make a
 * discussion the person still sees disappear.
 *
 * Consumers: `discussion-lifecycle.ts` (the only writer of lifecycle/visibility state), and
 * the module criterion, which drives this store over a temp directory.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isRecord } from '@/shared/utils.js';

export const DISCUSSION_RECORDS_FILENAME = 'discussions.jsonl';

/** `ended` is a state, not a deletion: the record stays readable and can be continued. */
export type DiscussionLifecycleState = 'active' | 'ended';

export interface DiscussionRecord {
  readonly id: string;
  /** The main-line session this discussion was forked from. */
  readonly sourceSessionId: string;
  /** The message anchor in the source session the discussion context is frozen at. */
  readonly anchorId: string;
  /** The independent discussion session created by the fork. */
  readonly forkSessionId: string;
  /**
   * Always true. A discussion is never a writable execution session; this field is part of
   * the recorded identity so a reader can tell a discussion from a normal session.
   */
  readonly readOnly: true;
  readonly createdAt: string;
  readonly lifecycle: DiscussionLifecycleState;
  /** When the discussion was most recently ended; `null` while active. */
  readonly endedAt: string | null;
  /** Whether the discussion is currently opened in the main UI. Independent of lifecycle. */
  readonly sidebarVisible: boolean;
}

export interface CreateDiscussionInput {
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly forkSessionId: string;
  /** Test seam: pin the id instead of generating one. */
  readonly id?: string;
  /** Test seam: pin `createdAt` instead of reading the clock. */
  readonly createdAt?: string;
}

/**
 * The only mutable surface of a record. Identity, `readOnly` and `createdAt` are absent on
 * purpose: no lifecycle or visibility transition may rewrite them.
 */
export interface DiscussionStatePatch {
  readonly lifecycle?: DiscussionLifecycleState;
  readonly endedAt?: string | null;
  readonly sidebarVisible?: boolean;
}

export interface DiscussionRecordStore {
  create(input: CreateDiscussionInput): DiscussionRecord;
  get(id: string): DiscussionRecord | undefined;
  listBySourceSession(sourceSessionId: string): DiscussionRecord[];
  listByAnchor(sourceSessionId: string, anchorId: string): DiscussionRecord[];
  listAll(): DiscussionRecord[];
  /**
   * Appends one state row and returns the folded record. A no-op patch (same values) returns
   * the current record without writing, which keeps repeated transitions idempotent on disk.
   */
  patchState(id: string, patch: DiscussionStatePatch): DiscussionRecord;
}

type CreatedRow = { kind: 'created'; record: DiscussionRecord };
type StateRow = { kind: 'state'; id: string; patch: DiscussionStatePatch };
type DiscussionRow = CreatedRow | StateRow;

/**
 * The patch surface, as a frozen list rather than a module-level `Set`: the store has no
 * module-level mutable state (the architecture ratchet reads `new Map|Set|WeakMap` at column 0).
 */
const PATCH_KEYS: readonly (keyof DiscussionStatePatch)[] = Object.freeze([
  'lifecycle',
  'endedAt',
  'sidebarVisible',
]);

function isPatchKey(key: string): key is keyof DiscussionStatePatch {
  return (PATCH_KEYS as readonly string[]).includes(key);
}

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`discussion ${field} must be a non-empty string`);
  }
  return value;
}

/** Reads one JSONL file into raw rows, naming the file and line of the first unreadable row. */
function readRows(filePath: string): unknown[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const rows: unknown[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} is not JSON`);
    }
  }
  return rows;
}

function appendRow(filePath: string, row: DiscussionRow): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(row)}\n`, 'utf8');
}

function isDiscussionRecord(value: unknown): value is DiscussionRecord {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id !== '' &&
    typeof value.sourceSessionId === 'string' &&
    value.sourceSessionId !== '' &&
    typeof value.anchorId === 'string' &&
    value.anchorId !== '' &&
    typeof value.forkSessionId === 'string' &&
    value.forkSessionId !== '' &&
    value.readOnly === true &&
    typeof value.createdAt === 'string' &&
    value.createdAt !== '' &&
    (value.lifecycle === 'active' || value.lifecycle === 'ended') &&
    (value.endedAt === null || typeof value.endedAt === 'string') &&
    typeof value.sidebarVisible === 'boolean'
  );
}

function isStatePatch(value: unknown): value is DiscussionStatePatch {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) {
    if (!isPatchKey(key)) return false;
  }
  if ('lifecycle' in value && value.lifecycle !== 'active' && value.lifecycle !== 'ended') return false;
  if ('endedAt' in value && value.endedAt !== null && typeof value.endedAt !== 'string') return false;
  if ('sidebarVisible' in value && typeof value.sidebarVisible !== 'boolean') return false;
  return true;
}

function freezeRecord(record: DiscussionRecord): DiscussionRecord {
  return Object.freeze({ ...record });
}

function applyPatch(current: DiscussionRecord, patch: DiscussionStatePatch): DiscussionRecord {
  return {
    ...current,
    lifecycle: patch.lifecycle ?? current.lifecycle,
    endedAt: patch.endedAt === undefined ? current.endedAt : patch.endedAt,
    sidebarVisible: patch.sidebarVisible === undefined ? current.sidebarVisible : patch.sidebarVisible,
  };
}

/** Folds the append-only rows into the current record for every discussion id. */
function foldRows(rows: unknown[], filePath: string): Map<string, DiscussionRecord> {
  const byId = new Map<string, DiscussionRecord>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (!isRecord(row)) {
      throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} is not an object`);
    }
    if (row.kind === 'created') {
      if (!isDiscussionRecord(row.record)) {
        throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} has an invalid record`);
      }
      if (byId.has(row.record.id)) {
        throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} creates duplicate id ${row.record.id}`);
      }
      byId.set(row.record.id, freezeRecord(row.record));
      continue;
    }
    if (row.kind === 'state') {
      if (typeof row.id !== 'string' || !isStatePatch(row.patch)) {
        throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} has an invalid state patch`);
      }
      const current = byId.get(row.id);
      if (current === undefined) {
        throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} patches unknown id ${row.id}`);
      }
      byId.set(row.id, freezeRecord(applyPatch(current, row.patch)));
      continue;
    }
    throw new Error(`discussion store is corrupt: ${filePath}:${index + 1} has an unknown row kind`);
  }
  return byId;
}

/**
 * Builds the disk-backed record store.
 *
 * Every read re-folds the file: the files are small (a handful of rows per discussion) and an
 * in-memory projection would become a second source of truth across processes. The directory
 * is created on the first write, so a host with no discussions carries no directory at all.
 */
export function createFileDiscussionRecordStore(options: { directory: string }): DiscussionRecordStore {
  const filePath = path.join(options.directory, DISCUSSION_RECORDS_FILENAME);

  const load = (): Map<string, DiscussionRecord> => foldRows(readRows(filePath), filePath);

  return {
    create(input) {
      const sourceSessionId = requireNonEmpty(input.sourceSessionId, 'sourceSessionId');
      const anchorId = requireNonEmpty(input.anchorId, 'anchorId');
      const forkSessionId = requireNonEmpty(input.forkSessionId, 'forkSessionId');
      const id = input.id === undefined ? crypto.randomUUID() : requireNonEmpty(input.id, 'id');
      const createdAt = input.createdAt === undefined ? new Date().toISOString() : requireNonEmpty(input.createdAt, 'createdAt');

      if (load().has(id)) {
        throw new Error(`discussion ${id} already exists`);
      }
      const record: DiscussionRecord = {
        id,
        sourceSessionId,
        anchorId,
        forkSessionId,
        readOnly: true,
        createdAt,
        lifecycle: 'active',
        endedAt: null,
        sidebarVisible: false,
      };
      appendRow(filePath, { kind: 'created', record } satisfies CreatedRow);
      return freezeRecord(record);
    },

    get(id) {
      return load().get(id);
    },

    listBySourceSession(sourceSessionId) {
      return [...load().values()].filter((record) => record.sourceSessionId === sourceSessionId);
    },

    listByAnchor(sourceSessionId, anchorId) {
      return [...load().values()].filter(
        (record) => record.sourceSessionId === sourceSessionId && record.anchorId === anchorId,
      );
    },

    listAll() {
      return [...load().values()];
    },

    patchState(id, patch) {
      if (!isStatePatch(patch)) {
        throw new TypeError('discussion state patch may only carry lifecycle, endedAt and sidebarVisible');
      }
      const current = load().get(id);
      if (current === undefined) {
        throw new Error(`discussion ${id} does not exist`);
      }
      const next = applyPatch(current, patch);
      if (
        next.lifecycle === current.lifecycle &&
        next.endedAt === current.endedAt &&
        next.sidebarVisible === current.sidebarVisible
      ) {
        // No observable change: keep the file (and the row count) unchanged.
        return current;
      }
      appendRow(filePath, { kind: 'state', id, patch } satisfies StateRow);
      return freezeRecord(next);
    },
  };
}
