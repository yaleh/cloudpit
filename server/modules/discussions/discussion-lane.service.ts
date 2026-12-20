/**
 * Discussion lane — the server-side skeleton that creates a read-only branch of
 * an existing conversation.
 *
 * Two things have to be true for the lane to be safe, and this file is where
 * both are decided:
 *
 *   1. The branch's transcript stops where the anchor says. That is not
 *      re-implemented here: `IProviderFork.forkSession` (Claude's
 *      `claude-fork.provider.ts`, backed by the SDK's `forkSession`) copies the
 *      prefix through `upToAnchorId` inclusive. The service validates that the
 *      anchor is a real message of the source transcript first, so a bad id is a
 *      clear 4xx instead of a provider error, and it records the anchor — the
 *      source may keep growing afterwards, and the fork is a separate file that
 *      does not grow with it.
 *
 *   2. Every turn the discussion runs applies the SERVER-OWNED read-only policy.
 *      `startOrResume` rebuilds the launch options from the stored record and
 *      runs them through `applyDiscussionReadOnlyPolicy` on every call. There is
 *      no path that accepts a caller's tool settings: a first turn and a
 *      cold-start resume produce the same policy, and a stored record cannot
 *      carry a permissive mode because the record does not hold one.
 *
 * The module is a LEAF on purpose: its only imports are node builtins,
 * `server/shared/**` and its sibling policy file, so it adds no directory edge
 * (AC-394's new-directory rule) and no provider dependency. The provider fork is
 * injected, which is also what lets the criterion drive the REAL
 * `ClaudeForkProvider` against a fixture transcript.
 *
 * Consumers: a future route/websocket mount (composition root) and
 * `tests/discussions-readonly-anchor.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { IProviderFork } from '@/shared/interfaces.js';
import { AppError, isRecord } from '@/shared/utils.js';

import {
  applyDiscussionReadOnlyPolicy,
  DISCUSSION_READ_ONLY_POLICY_VERSION,
  discussionToolVerdict,
  type DiscussionReadOnlyTurnOptions,
} from './discussion-read-only-policy.js';

/** The source-session facts the lane needs; resolved by the caller's store adapter. */
export type DiscussionSourceSession = {
  sessionId: string;
  provider: string;
  /** Provider-native id — the transcript filename and the fork's lookup key. */
  providerSessionId: string;
  /** Absolute path to the source transcript (`.../<providerSessionId>.jsonl`). */
  jsonlPath: string;
  projectPath: string;
  /**
   * The owning project's id, when the caller can resolve it. A discussion has no
   * sessions row, so its deep-link answer would otherwise report a project the
   * workspace cannot select — the page falls back to the fleet overview.
   */
  projectId?: string | null;
  model?: string | null;
  effort?: string | null;
  modelProviderId?: string | null;
};

/** One discussion, as persisted. It holds NO tool/permission field by design. */
export type DiscussionRecord = {
  discussionId: string;
  /** App-level session id the lane's turns run under. */
  discussionSessionId: string;
  sourceSessionId: string;
  /** The source message the branch stops at (inclusive). */
  anchorMessageId: string;
  /** Zero-based index among the source's forkable message rows. */
  anchorRowIndex: number;
  provider: string;
  forkedProviderSessionId: string;
  forkedJsonlPath: string;
  projectPath: string;
  /** The owning project's app id, or null when the caller could not resolve it. */
  projectId: string | null;
  model: string | null;
  effort: string | null;
  modelProviderId: string | null;
  /** Server-side tool inventory captured at creation; used to deny writable MCP. */
  mountedToolNames: readonly string[];
  readOnlyPolicyVersion: number;
  createdAt: number;
  firstTurnStarted: boolean;
  status: 'active' | 'closed';
};

export type DiscussionCreation = {
  discussion: DiscussionRecord;
  launch: DiscussionReadOnlyTurnOptions;
};

export type DiscussionStart = DiscussionCreation & {
  /** True when this is not the discussion's first turn (a later round or a cold restart). */
  resumed: boolean;
};

/**
 * Persistence seam: the lane needs get/put, plus a listing so an app-level
 * discussion session id can be resolved back to the record that owns it. The
 * app id and the provider fork id are different identities; only this reverse
 * lookup keeps a first navigation by the app id from needing a provider list
 * rescan (or a database row) that may not exist yet.
 */
export interface DiscussionStore {
  get(discussionId: string): Promise<DiscussionRecord | null>;
  put(record: DiscussionRecord): Promise<void>;
  list(): Promise<DiscussionRecord[]>;
}

export type DiscussionLaneDeps = {
  /** The provider's fork capability — the existing implementation is reused, never copied. */
  fork: IProviderFork;
  /** Resolves a source session row (transcript path + project) or null when unknown. */
  resolveSourceSession(sourceSessionId: string): Promise<DiscussionSourceSession | null>;
  /** Defaults to an in-memory store; production mounts a durable one. */
  store?: DiscussionStore;
  now?: () => number;
  newId?: () => string;
};

export type DiscussionLaneService = {
  createDiscussion(input: {
    sourceSessionId: string;
    anchorId: string;
    title?: string;
    mountedToolNames?: readonly string[];
  }): Promise<DiscussionCreation>;
  startOrResume(discussionId: string): Promise<DiscussionStart>;
  getDiscussion(discussionId: string): Promise<DiscussionRecord | null>;
  /** Resolves the app-level discussion session id to the record (never the fork id). */
  getDiscussionBySessionId(discussionSessionId: string): Promise<DiscussionRecord | null>;
};

/** In-memory store — enough for one process and for the criterion's restart arm. */
export function createMemoryDiscussionStore(): DiscussionStore {
  const records = new Map<string, DiscussionRecord>();
  return {
    async get(discussionId) {
      return records.get(discussionId) ?? null;
    },
    async put(record) {
      records.set(record.discussionId, record);
    },
    async list() {
      return [...records.values()];
    },
  };
}

type DiscussionStoreFile = {
  version: 1;
  discussions: Record<string, DiscussionRecord>;
};

function emptyStoreFile(): DiscussionStoreFile {
  return { version: 1, discussions: {} };
}

function isDiscussionStoreFile(value: unknown): value is DiscussionStoreFile {
  return (
    isRecord(value)
    && value.version === 1
    && isRecord(value.discussions)
  );
}

/**
 * Durable store — a JSON file rewritten atomically. This is the shape the
 * criterion uses for its cold-start arm: the second service instance reads the
 * bytes the first one wrote, so "the policy survives a restart" is a reading of
 * the same record, not of the first instance's memory.
 */
export function createFileDiscussionStore(filePath: string): DiscussionStore {
  async function readAll(): Promise<DiscussionStoreFile> {
    try {
      const text = await readFile(filePath, 'utf8');
      const parsed: unknown = JSON.parse(text);
      if (!isDiscussionStoreFile(parsed)) {
        throw new AppError('The discussion store file has an unexpected shape.', {
          code: 'DISCUSSION_STORE_INVALID',
          statusCode: 500,
        });
      }
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return emptyStoreFile();
      throw error;
    }
  }

  async function writeAll(state: DiscussionStoreFile): Promise<void> {
    await mkdir(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(temporary, filePath);
  }

  return {
    async get(discussionId) {
      const state = await readAll();
      return state.discussions[discussionId] ?? null;
    },
    async put(record) {
      const state = await readAll();
      state.discussions[record.discussionId] = record;
      await writeAll(state);
    },
    async list() {
      return Object.values((await readAll()).discussions);
    },
  };
}

/** Row types a forkable/anchor message may have (mirrors the SDK's forkable set, message subset). */
const ANCHOR_ROW_TYPES: readonly string[] = Object.freeze(['user', 'assistant']);

type TranscriptRows = {
  /** Every parsed JSON line, in file order. */
  all: unknown[];
  /** `(uuid, type)` rows that can be an anchor, in file order. */
  messages: Array<{ uuid: string; type: string }>;
};

/**
 * Reads the source transcript once so the anchor is validated against the same
 * bytes the fork will copy. Unparseable lines are skipped exactly as the SDK's
 * fork does (it ignores lines that are not JSON objects).
 */
async function readTranscriptRows(jsonlPath: string): Promise<TranscriptRows> {
  const text = await readFile(jsonlPath, 'utf8');
  const all: unknown[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      all.push(JSON.parse(trimmed) as unknown);
    } catch {
      // The provider appends partial lines while a turn is in flight; the SDK's
      // own fork skips them too, so a malformed tail is not an anchor candidate.
    }
  }
  const messages: Array<{ uuid: string; type: string }> = [];
  for (const row of all) {
    if (!isRecord(row)) continue;
    const { uuid, type } = row;
    if (typeof uuid === 'string' && typeof type === 'string' && ANCHOR_ROW_TYPES.includes(type)) {
      messages.push({ uuid, type });
    }
  }
  return { all, messages };
}

/**
 * Builds the launch options for one discussion turn and applies the read-only
 * policy to them. This is a pure function of the stored record: there is no
 * caller-supplied option to override, which is the structural half of "the
 * server owns the policy".
 */
function buildDiscussionLaunch(record: DiscussionRecord): DiscussionReadOnlyTurnOptions {
  return applyDiscussionReadOnlyPolicy({
    sessionId: record.discussionSessionId,
    // The fork IS the conversation the discussion continues, so every turn —
    // including the first — resumes the forked provider session.
    providerSessionId: record.forkedProviderSessionId,
    cwd: record.projectPath,
    projectPath: record.projectPath,
    ...(record.model ? { model: record.model } : {}),
    ...(record.effort ? { effort: record.effort } : {}),
    modelProviderId: record.modelProviderId,
    mountedToolNames: record.mountedToolNames,
  });
}

function readRequiredString(value: string | null | undefined, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') {
    throw new AppError(`The source session has no ${field}; it cannot be branched.`, {
      code: 'DISCUSSION_SOURCE_NOT_READY',
      statusCode: 409,
    });
  }
  return trimmed;
}

/**
 * The lane's entry point. Injected seams only: the fork provider and the source
 * lookup are the two facts the skeleton cannot own yet (the provider registry
 * and the sessions table are wired at the composition root).
 */
export function createDiscussionLaneService(deps: DiscussionLaneDeps): DiscussionLaneService {
  const store = deps.store ?? createMemoryDiscussionStore();
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => randomUUID());

  async function createDiscussion(input: {
    sourceSessionId: string;
    anchorId: string;
    title?: string;
    mountedToolNames?: readonly string[];
  }): Promise<DiscussionCreation> {
    const source = await deps.resolveSourceSession(input.sourceSessionId);
    if (!source) {
      throw new AppError(`Session "${input.sourceSessionId}" was not found.`, {
        code: 'DISCUSSION_SOURCE_NOT_FOUND',
        statusCode: 404,
      });
    }

    const providerSessionId = readRequiredString(source.providerSessionId, 'provider session id');
    const jsonlPath = readRequiredString(source.jsonlPath, 'transcript');
    const projectPath = readRequiredString(source.projectPath, 'project path');
    const anchorId = readRequiredString(input.anchorId, 'anchor message id');

    // The provider looks the transcript up by provider-native id inside the
    // project directory, so a mismatched pair would either fork a different
    // conversation or fail deep inside the SDK.
    if (path.basename(jsonlPath, '.jsonl') !== providerSessionId) {
      throw new AppError('The source transcript does not belong to the provider session id.', {
        code: 'DISCUSSION_SOURCE_MISMATCH',
        statusCode: 409,
      });
    }

    const rows = await readTranscriptRows(jsonlPath);
    const anchorRowIndex = rows.messages.findIndex((row) => row.uuid === anchorId);
    if (anchorRowIndex === -1) {
      throw new AppError('The anchor message was not found in the source transcript.', {
        code: 'DISCUSSION_ANCHOR_NOT_FOUND',
        statusCode: 409,
      });
    }

    const title = input.title?.trim() || 'Discussion';
    const forked = await deps.fork.forkSession({
      providerSessionId,
      jsonlPath,
      projectPath,
      upToAnchorId: anchorId,
      title,
    });

    const record: DiscussionRecord = {
      discussionId: newId(),
      discussionSessionId: newId(),
      sourceSessionId: source.sessionId,
      anchorMessageId: anchorId,
      anchorRowIndex,
      provider: source.provider,
      forkedProviderSessionId: forked.providerSessionId,
      forkedJsonlPath: forked.jsonlPath,
      projectPath,
      projectId: source.projectId ?? null,
      model: source.model ?? null,
      effort: source.effort ?? null,
      modelProviderId: source.modelProviderId ?? null,
      mountedToolNames: [...(input.mountedToolNames ?? [])],
      readOnlyPolicyVersion: DISCUSSION_READ_ONLY_POLICY_VERSION,
      createdAt: now(),
      firstTurnStarted: false,
      status: 'active',
    };
    await store.put(record);

    return { discussion: record, launch: buildDiscussionLaunch(record) };
  }

  async function startOrResume(discussionId: string): Promise<DiscussionStart> {
    const record = await store.get(discussionId);
    if (!record) {
      throw new AppError(`Discussion "${discussionId}" was not found.`, {
        code: 'DISCUSSION_NOT_FOUND',
        statusCode: 404,
      });
    }
    if (record.status !== 'active') {
      throw new AppError('This discussion is closed.', {
        code: 'DISCUSSION_CLOSED',
        statusCode: 409,
      });
    }

    // Rebuilt from the record on EVERY call: the stored record has no tool or
    // permission field, so a cold start and a tenth round cannot differ here.
    const launch = buildDiscussionLaunch(record);
    const resumed = record.firstTurnStarted;
    if (!resumed) {
      await store.put({ ...record, firstTurnStarted: true });
    }

    return { discussion: record, launch, resumed };
  }

  async function getDiscussion(discussionId: string): Promise<DiscussionRecord | null> {
    return store.get(discussionId);
  }

  async function getDiscussionBySessionId(discussionSessionId: string): Promise<DiscussionRecord | null> {
    const wanted = discussionSessionId.trim();
    if (wanted === '') return null;
    for (const record of await store.list()) {
      if (record.discussionSessionId === wanted) return record;
    }
    return null;
  }

  return { createDiscussion, startOrResume, getDiscussion, getDiscussionBySessionId };
}

/**
 * The single before-the-executor authorization a discussion turn applies to one
 * tool request.
 *
 * This is the runtime half of the server-owned policy: the caller (a provider
 * turn's permission callback) asks here BEFORE the workspace executor runs, so a
 * denial is a refusal rather than a write that is later reported as forbidden.
 * A launch that lost its read-only marker denies everything — fail-closed — and
 * the closed-world verdict decides the rest.
 */
export function authorizeDiscussionTool(
  launch: DiscussionReadOnlyTurnOptions,
  toolName: string,
): 'allow' | 'deny' {
  if (launch.discussionReadOnly !== true) return 'deny';
  if (launch.toolsSettings.disallowedTools.includes(toolName)) return 'deny';
  return discussionToolVerdict(toolName);
}
