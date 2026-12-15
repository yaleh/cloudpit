import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { AgyAcpConnection, type AgyAcpLaunch } from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import { AgyAcpClient } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import {
  agyResidentLaunchFacts,
  agyResidentProfileLaunch,
  type AgyResidentProfileResolution,
} from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import {
  SUPPORTED_AGY_VERSIONS,
  isSupportedAgyVersion,
  conversationPaths,
  fail,
  resolveAgyHistoryEditRoots,
  type AgyHistoryEditRoots,
  type AnyRecord,
  type Paths,
} from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.js';
import { cleanupTarget, materializeFork } from '@/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.fork.js';

/**
 * agy branch fork: materialize a new provider session from a copied private store (AC-505).
 *
 * WHY NOT native `session/fork`: agy's fork is a split store — the child transcript holds only the
 * suffix while the retained prefix (including subagent calls/references) stays in the parent/child
 * private SQLite, so `resend`/`load` cannot rebuild the context. This module allocates a NEW
 * provider id with `session/new`, copies the source's whole private store under that id, and cuts
 * the copy at the anchor turn boundary. The source store is read-only throughout; the target is
 * self-contained (steps/parent_references/gen_metadata/transcript/chunks/summary/FTS).
 *
 * The only writer is `agy-session-history-edit.fork.ts`; this facade owns allocation, gates,
 * failure cleanup and the before/after source fingerprint.
 */

export type AgyPrivateStoreForkRequest = {
  sourceConversationId: string;
  /** SQLite `steps.idx` of the typed USER_INPUT whose whole turn is kept. */
  anchorStepIndex: number;
  /** Optional plan echo; a mismatch with the computed boundary refuses before writing. */
  cutStepIndex?: number;
  /** Pre-allocated target id (tests); otherwise `session/new` assigns one. */
  targetConversationId?: string;
  projectPath?: string;
  serviceProfileId?: string | null;
};
export type AgyPrivateStoreForkResult = {
  status: 'created';
  sourceConversationId: string;
  targetConversationId: string;
  anchorStepIndex: number;
  cutStepIndex: number;
  retainedStepIndex: number;
  stepCount: number;
  lastUserInputStepIndex: number;
  retainedPrefixSha256: string;
  targetTranscriptPath: string;
  sourceSha256: StorageSha;
};
export type StorageSha = { files: Record<string, string>; steps: string; parentReferences: string; genMetadata: string; summary: string; fts: string };
export type AgyPrivateStoreForkDeps = {
  roots?: AgyHistoryEditRoots;
  version?: () => string;
  allocateTargetId?: (input: { projectPath: string; serviceProfileId?: string | null }) => Promise<string>;
  isSourceRunning?: (paths: Paths) => boolean;
  createConnection?: (launch: AgyAcpLaunch) => AgyAcpConnection;
  resolveProfileLaunch?: (options: Record<string, unknown>) => AgyResidentProfileResolution;
};
export type AgyPrivateStoreForkService = { forkToNewConversation(request: AgyPrivateStoreForkRequest): Promise<AgyPrivateStoreForkResult> };

const DEFAULT_ALLOCATE_TIMEOUT_MS = 30_000;

/** Allocates a provider id through a short-lived `agy acp` process (`session/new`). */
export function createAgyPrivateStoreTargetAllocator(deps: AgyPrivateStoreForkDeps = {}) {
  const createConnection = deps.createConnection
    ?? ((launch: AgyAcpLaunch) => new AgyAcpConnection({ launch, requestTimeoutMs: DEFAULT_ALLOCATE_TIMEOUT_MS }));
  const resolveProfileLaunch = deps.resolveProfileLaunch ?? agyResidentProfileLaunch;
  return async function allocateTargetId(input: { projectPath: string; serviceProfileId?: string | null }): Promise<string> {
    const options: Record<string, unknown> = {
      cwd: input.projectPath, projectPath: input.projectPath,
      ...(input.serviceProfileId ? { serviceProfileId: input.serviceProfileId } : {}),
    };
    const profile = resolveProfileLaunch(options);
    const launch = profile.gateway
      ? agyResidentLaunchFacts(options, { endpointEnv: {}, profileEnv: profile.environment })
      : agyResidentLaunchFacts(options);
    const connection = createConnection(launch);
    const client = new AgyAcpClient(connection);
    try {
      await client.initialize();
      await client.authenticate(profile.authMethod);
      const result = await client.newSession({ cwd: input.projectPath, mcpServers: [] });
      const targetId = typeof result.sessionId === 'string' ? result.sessionId.trim() : '';
      if (!targetId) fail('AGY_PRIVATE_STORE_FORK_NO_TARGET', 'agy session/new returned no provider session id.', 502);
      try { await client.closeSession(targetId); } catch { /* process is about to stop */ }
      return targetId;
    } finally {
      try { await connection.close(); } catch { /* process is about to be gone */ }
    }
  };
}

function tableDigest(db: Database.Database, table: string, column?: string, value?: string): string {
  const hash = createHash('sha256');
  const sql = column ? `select * from "${table}" where "${column}" = ? order by rowid` : `select * from "${table}" order by rowid`;
  const rows = (column ? db.prepare(sql).all(value) : db.prepare(sql).all()) as AnyRecord[];
  for (const row of rows) {
    hash.update(JSON.stringify(row, (_key, entry) => (Buffer.isBuffer(entry) ? { base64: entry.toString('base64') } : entry)));
  }
  return hash.digest('hex');
}

/** The source store's fingerprint; a readonly open never writes (the writer guard allows it). */
export function storageSha(paths: Paths): StorageSha {
  const chunksSha = (dir: string): string => createHash('sha256').update(Buffer.concat(
    fs.readdirSync(dir).filter((name) => /^\d{8}\.jsonl$/.test(name)).sort().map((name) => fs.readFileSync(path.join(dir, name))),
  )).digest('hex');
  const files = {
    db: createHash('sha256').update(fs.readFileSync(paths.convDb)).digest('hex'),
    full: createHash('sha256').update(fs.readFileSync(paths.full)).digest('hex'),
    compact: createHash('sha256').update(fs.readFileSync(paths.compact)).digest('hex'),
    fullChunks: chunksSha(paths.fullChunks), compactChunks: chunksSha(paths.compactChunks),
  };
  const db = new Database(paths.convDb, { readonly: true, fileMustExist: true });
  try {
    const steps = tableDigest(db, 'steps');
    const parentReferences = tableDigest(db, 'parent_references');
    const genMetadata = tableDigest(db, 'gen_metadata');
    const summaries = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
    try {
      return {
        files, steps, parentReferences, genMetadata,
        summary: tableDigest(summaries, 'conversation_summaries', 'conversation_id', paths.conversationId),
        fts: tableDigest(summaries, 'conversations_fts', 'conversation_id', paths.conversationId),
      };
    } finally { summaries.close(); }
  } finally { db.close(); }
}

/** Whether the source summary row still says a run is in progress. */
export function sourceIsRunning(paths: Paths): boolean {
  if (!fs.existsSync(paths.summariesDb)) return false;
  const db = new Database(paths.summariesDb, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('select status from conversation_summaries where conversation_id = ?').get(paths.conversationId) as { status?: unknown } | undefined;
    const status = typeof row?.status === 'string' ? row.status : '';
    return /RUNNING|IN_PROGRESS/i.test(status) && !/IDLE/i.test(status);
  } finally { db.close(); }
}

export function createAgyPrivateStoreForkService(deps: AgyPrivateStoreForkDeps = {}): AgyPrivateStoreForkService {
  const roots = deps.roots ?? resolveAgyHistoryEditRoots();
  const version = deps.version ?? (() => execFileSync('agy', ['--version'], { encoding: 'utf8' }).trim().split(/\s+/)[0]);
  const allocateTargetId = deps.allocateTargetId ?? createAgyPrivateStoreTargetAllocator(deps);
  const isSourceRunning = deps.isSourceRunning ?? sourceIsRunning;
  return {
    async forkToNewConversation(request: AgyPrivateStoreForkRequest): Promise<AgyPrivateStoreForkResult> {
      const installed = version();
      if (!isSupportedAgyVersion(installed)) fail('AGY_HISTORY_EDIT_UNSUPPORTED_VERSION', `agy ${installed} is not a measured storage layout; measured: ${SUPPORTED_AGY_VERSIONS.join(', ')}.`);
      const sourcePaths = conversationPaths(roots, request.sourceConversationId);
      if (!fs.existsSync(sourcePaths.convDb)) fail('AGY_HISTORY_FORK_SOURCE_MISSING', `the source conversation store is missing: ${request.sourceConversationId}`, 404);
      if (isSourceRunning(sourcePaths)) fail('RUN_IN_PROGRESS', 'cannot fork a conversation while it is running.', 409);
      const before = storageSha(sourcePaths);
      const targetConversationId = request.targetConversationId
        ?? await allocateTargetId({ projectPath: request.projectPath ?? process.cwd(), serviceProfileId: request.serviceProfileId });
      if (targetConversationId === request.sourceConversationId) fail('AGY_HISTORY_FORK_TARGET_SELF', 'the branch target must differ from the source conversation.', 400);
      const targetPaths = conversationPaths(roots, targetConversationId);
      try {
        const cut = materializeFork({ sourcePaths, targetPaths, anchorStepIndex: request.anchorStepIndex });
        if (request.cutStepIndex !== undefined && request.cutStepIndex !== cut.cutStepIndex) {
          fail('AGY_HISTORY_FORK_CUT_MISMATCH', `cutStepIndex ${request.cutStepIndex} does not match the keep-through-turn boundary ${cut.cutStepIndex}.`, 409);
        }
        const after = storageSha(sourcePaths);
        if (JSON.stringify(before) !== JSON.stringify(after)) fail('AGY_HISTORY_FORK_SOURCE_MUTATED', 'the source conversation changed during the copy.', 500);
        return {
          status: 'created', sourceConversationId: request.sourceConversationId, targetConversationId,
          anchorStepIndex: request.anchorStepIndex, cutStepIndex: cut.cutStepIndex, retainedStepIndex: cut.retainedStepIndex,
          stepCount: cut.cutStepIndex, lastUserInputStepIndex: cut.lastUserStepIndex,
          retainedPrefixSha256: cut.retainedPrefixSha256, targetTranscriptPath: targetPaths.full, sourceSha256: before,
        };
      } catch (error) {
        cleanupTarget(targetPaths);
        throw error;
      }
    },
  };
}

/** The process-wide service. Provider instances may inject their own for tests. */
export const agyPrivateStoreForkService: AgyPrivateStoreForkService = createAgyPrivateStoreForkService();

export function forkToNewConversation(request: AgyPrivateStoreForkRequest, deps?: AgyPrivateStoreForkDeps): Promise<AgyPrivateStoreForkResult> {
  return (deps ? createAgyPrivateStoreForkService(deps) : agyPrivateStoreForkService).forkToNewConversation(request);
}
