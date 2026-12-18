/**
 * The discussion lane's HTTP face (AC-480).
 *
 * A discussion is a READ-ONLY branch of a conversation, forked at one message.
 * Three shipped modules each own a slice of that, and this file is the only place
 * they meet:
 *
 *   · `discussion-lane.service.ts` (AC-474) forks the provider session and builds
 *     the read-only launch options — `POST /` calls it, never re-implementing it;
 *   · `discussion-records.ts` + `discussion-lifecycle.ts` (AC-475) own the durable
 *     identity and the ONLY writers of lifecycle/visibility — end, continue, open
 *     and return go through them;
 *   · `discussion-sidebar.ts` (AC-477) owns the containment query — the listing
 *     route hands it the store's rows and returns its collections verbatim, so a
 *     discussion is hidden from the ordinary stream by the server, not by React.
 *
 * The router is built over injected seams (`createDiscussionsRouter`) so the
 * criterion drives the REAL route stack over the REAL stores; the composition
 * entry `createDiscussionsModule` binds those seams to the session row lookup,
 * the provider registry and the data root once, in `server/index.ts`.
 *
 * The module stays a LEAF: its imports are express, node builtins,
 * `server/shared/**` and its own siblings. Database and provider modules are
 * passed in as functions, which is also what keeps it testable without either.
 */
import path from 'node:path';

import express, { type Request, type Response, type Router } from 'express';

import { resolveDirectoryBesideDatabase } from '@/shared/data-root.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import { AppError, asyncHandler, isRecord } from '@/shared/utils.js';

import {
  createDiscussionLaneService,
  createFileDiscussionStore,
  type DiscussionLaneService,
  type DiscussionRecord as LaneRecord,
} from './discussion-lane.service.js';
import {
  createFileDiscussionRecordStore,
  type DiscussionRecord as PersistedDiscussionRecord,
  type DiscussionRecordStore,
} from './discussion-records.js';
import { continueDiscussion, endDiscussion, openInMain, returnToLane } from './discussion-lifecycle.js';
import {
  resolveDiscussionSidebar,
  type DiscussionSidebarRecord,
  type SidebarDiscussionCollection,
  type SidebarDiscussionItem,
} from './discussion-sidebar.js';

/** The directory the discussion state lives in, beside the database by default. */
export const DISCUSSION_STATE_DIRECTORY_NAME = 'discussions';

/** One discussion as every route returns it. `readOnly` is always true. */
export type DiscussionView = {
  readonly id: string;
  /** The app-level session the discussion runs under — what the UI navigates to. */
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly forkSessionId: string;
  readonly readOnly: true;
  readonly lifecycle: 'active' | 'ended';
  readonly sidebarVisible: boolean;
  readonly createdAt: string;
};

/** The listing payload: one mainline's discussions, contained exactly as AC-477 decides. */
export type DiscussionListView = {
  readonly sourceSessionId: string;
  /** Null when the mainline has no discussions — the sidebar then draws no collection. */
  readonly collection: SidebarDiscussionCollection | null;
  readonly discussions: readonly SidebarDiscussionItem[];
  readonly opened: readonly SidebarDiscussionItem[];
  readonly counts: { readonly discussions: number; readonly opened: number };
};

/**
 * One discussion addressed by its APPLICATION session id.
 *
 * The app id and `providerSessionId` are deliberately two fields: the first
 * navigation keeps the app id in the URL, while the transcript lives under the
 * provider-native fork id. Nothing here merges them, and the fork id is never a
 * route identity a caller may substitute for the app id.
 */
export type DiscussionSessionIdentity = {
  readonly discussionId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  readonly provider: string;
  readonly providerSessionId: string;
  readonly jsonlPath: string;
  readonly projectPath: string;
  /** The owning project's app id, so a direct load can select the project. */
  readonly projectId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly modelProviderId: string | null;
  readonly readOnly: true;
  readonly lifecycle: 'active' | 'ended';
  readonly createdAt: number;
};

/**
 * Resolves an app discussion session id to the persisted discussion, WITHOUT a
 * provider session-list rescan or a sessions-table row.
 *
 * The records store is what every lifecycle/sidebar route addresses; the lane
 * store is what carries the provider-native fork id and project path. A record
 * whose lane row is missing is not resolvable — answering a fabricated identity
 * would make the first navigation read the wrong transcript.
 */
export async function resolveDiscussionSessionIdentity(
  sessionId: string,
  options: { databasePath?: string; directory?: string } = {},
): Promise<DiscussionSessionIdentity | null> {
  const wanted = sessionId.trim();
  if (wanted === '') return null;
  const directory = options.directory
    ?? resolveDirectoryBesideDatabase(undefined, options.databasePath, DISCUSSION_STATE_DIRECTORY_NAME);
  const records = createFileDiscussionRecordStore({ directory });
  const record = records.listAll().find((row) => row.forkSessionId === wanted);
  if (record === undefined) return null;

  const laneRecord: LaneRecord | null = await createFileDiscussionStore(path.join(directory, 'lane.json')).get(record.id);
  if (laneRecord === null || laneRecord.discussionSessionId !== record.forkSessionId) return null;

  const createdAt = Date.parse(record.createdAt);
  return {
    discussionId: record.id,
    sessionId: record.forkSessionId,
    sourceSessionId: record.sourceSessionId,
    anchorId: record.anchorId,
    provider: laneRecord.provider,
    providerSessionId: laneRecord.forkedProviderSessionId,
    jsonlPath: laneRecord.forkedJsonlPath,
    projectPath: laneRecord.projectPath,
    projectId: laneRecord.projectId ?? null,
    model: laneRecord.model,
    effort: laneRecord.effort,
    modelProviderId: laneRecord.modelProviderId,
    readOnly: true,
    lifecycle: record.lifecycle,
    createdAt: Number.isNaN(createdAt) ? 0 : createdAt,
  };
}

/** The seams the router needs; both are the shipped modules' own interfaces. */
export type DiscussionsRouterDependencies = {
  /** AC-474's service — only its creation entry point is reachable over HTTP. */
  lane: Pick<DiscussionLaneService, 'createDiscussion'>;
  /** AC-475's durable record store — lifecycle and sidebar writes fold into it. */
  records: DiscussionRecordStore;
  /** The app-id → discussion lookup the by-session route exposes. */
  resolveSession?: (sessionId: string) => Promise<DiscussionSessionIdentity | null>;
  /** Removes an ordinary session row the scanner created for this discussion's fork. */
  suppressForkSession?: (provider: string, providerSessionId: string) => void;
};

/** Converts the persisted record into the wire shape. */
function toView(record: PersistedDiscussionRecord): DiscussionView {
  return {
    id: record.id,
    sessionId: record.forkSessionId,
    sourceSessionId: record.sourceSessionId,
    anchorId: record.anchorId,
    forkSessionId: record.forkSessionId,
    readOnly: true,
    lifecycle: record.lifecycle,
    sidebarVisible: record.sidebarVisible,
    createdAt: record.createdAt,
  };
}

/**
 * Adapts a persisted record to the sidebar module's row shape.
 *
 * The two modules spell two facts differently — `lifecycle: 'ended'` here,
 * `active: false` there — and this is the one place that translation happens, so
 * neither slice has to grow a second opinion about the other's vocabulary.
 * `updatedAt` is the last state change when there is one, else creation.
 */
function toSidebarRecord(record: PersistedDiscussionRecord): DiscussionSidebarRecord {
  const updatedAt = Date.parse(record.endedAt ?? record.createdAt);
  return {
    id: record.id,
    sourceSessionId: record.sourceSessionId,
    anchorId: record.anchorId,
    forkSessionId: record.forkSessionId,
    readOnly: record.readOnly,
    active: record.lifecycle === 'active',
    sidebarVisible: record.sidebarVisible,
    updatedAt: Number.isNaN(updatedAt) ? 0 : updatedAt,
  };
}

/** One required non-empty string from a JSON body. */
function requireBodyString(body: unknown, field: string): string {
  const raw = isRecord(body) ? body[field] : undefined;
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value === '') {
    throw new AppError(`\`${field}\` must be a non-empty string.`, {
      code: `DISCUSSION_${field.replace(/[^A-Za-z]/g, '').toUpperCase()}_REQUIRED`,
      statusCode: 400,
    });
  }
  return value;
}

/** An optional non-empty string from a JSON body, or undefined. */
function optionalBodyString(body: unknown, field: string): string | undefined {
  const raw = isRecord(body) ? body[field] : undefined;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
}

/** The record for `id`, or a 404. Every write answers 404 for an unknown discussion. */
function requireRecord(records: DiscussionRecordStore, id: string): PersistedDiscussionRecord {
  const record = records.get(id);
  if (record === undefined) {
    throw new AppError(`Discussion "${id}" was not found.`, {
      code: 'DISCUSSION_NOT_FOUND',
      statusCode: 404,
    });
  }
  return record;
}

/**
 * Builds the router over the two injected modules.
 *
 *   POST /                      create (fork) — 201
 *   GET  /?sourceSessionId=…    list one mainline's discussions + containment
 *   POST /:id/end               active → ended
 *   POST /:id/continue          ended → active (same record)
 *   POST /:id/open              sidebarVisible = true
 *   POST /:id/return            sidebarVisible = false
 *
 * `req.user` is not consulted: the caller is already behind `authenticateToken`
 * at the mount, and a discussion's identity is its record id, which the route
 * does not derive from the user. The router therefore stays testable without the
 * auth module, exactly like the notices module.
 */
export function createDiscussionsRouter({ lane, records, resolveSession, suppressForkSession }: DiscussionsRouterDependencies): Router {
  const router = express.Router();

  router.post(
    '/',
    asyncHandler(async (request: Request, response: Response) => {
      const sourceSessionId = requireBodyString(request.body, 'sourceSessionId');
      const anchorId = requireBodyString(request.body, 'anchorId');
      const title = optionalBodyString(request.body, 'title');

      const creation = await lane.createDiscussion({
        sourceSessionId,
        anchorId,
        ...(title === undefined ? {} : { title }),
      });

      // The lane's record is the fork's identity; the records store is what the
      // lifecycle/sidebar slices (and therefore every other route here) address.
      // The app-level discussion session id becomes the row's session identity.
      const record = records.create({
        id: creation.discussion.discussionId,
        sourceSessionId: creation.discussion.sourceSessionId,
        anchorId: creation.discussion.anchorMessageId,
        forkSessionId: creation.discussion.discussionSessionId,
      });

      // The fork is a transcript the provider's project directory now holds; the
      // ordinary scanner may have indexed it already (or will on its next pass).
      // Drop that row so the sidebar never offers the discussion as an editable
      // mainline session addressed by the provider's id.
      suppressForkSession?.(creation.discussion.provider, creation.discussion.forkedProviderSessionId);

      response.status(201).json({
        discussion: toView(record),
        launch: creation.launch,
      });
    }),
  );

  router.get(
    '/',
    asyncHandler(async (request: Request, response: Response) => {
      const sourceSessionId = requireBodyString(request.query, 'sourceSessionId');
      const rows = records.listBySourceSession(sourceSessionId);

      // The sessions array is deliberately empty: this route serves the
      // discussion half of the sidebar, and the ordinary page is another
      // consumer's reading. AC-477's own resolver decides containment, order
      // and the collapsed collection from the records alone.
      const view = resolveDiscussionSidebar([], rows.map(toSidebarRecord), {});

      const payload: DiscussionListView = {
        sourceSessionId,
        collection: view.collections[0] ?? null,
        discussions: view.collections[0]?.discussions ?? [],
        opened: view.openedDiscussions,
        counts: {
          discussions: view.counts.discussions,
          opened: view.counts.openedDiscussions,
        },
      };
      response.json(payload);
    }),
  );

  // The APPLICATION session id's first-navigation read. A missing record is a
  // 404 that names the app id; the route never falls back to the fork id or to
  // the provider's session list, both of which may not name this discussion.
  router.get(
    '/by-session/:sessionId',
    asyncHandler(async (request: Request, response: Response) => {
      const sessionId = String(request.params.sessionId ?? '').trim();
      const resolved = resolveSession === undefined ? null : await resolveSession(sessionId);
      if (resolved === null) {
        throw new AppError(`Discussion session "${sessionId}" was not found.`, {
          code: 'DISCUSSION_SESSION_NOT_FOUND',
          statusCode: 404,
        });
      }
      response.json({ discussion: toView(requireRecord(records, resolved.discussionId)), session: resolved });
    }),
  );

  router.post(
    '/:id/end',
    asyncHandler(async (request: Request, response: Response) => {
      const id = String(request.params.id ?? '');
      requireRecord(records, id);
      response.json({ discussion: toView(endDiscussion(records, id)) });
    }),
  );

  router.post(
    '/:id/continue',
    asyncHandler(async (request: Request, response: Response) => {
      const id = String(request.params.id ?? '');
      requireRecord(records, id);
      response.json({ discussion: toView(continueDiscussion(records, id)) });
    }),
  );

  router.post(
    '/:id/open',
    asyncHandler(async (request: Request, response: Response) => {
      const id = String(request.params.id ?? '');
      requireRecord(records, id);
      response.json({ discussion: toView(openInMain(records, id)) });
    }),
  );

  router.post(
    '/:id/return',
    asyncHandler(async (request: Request, response: Response) => {
      const id = String(request.params.id ?? '');
      requireRecord(records, id);
      response.json({ discussion: toView(returnToLane(records, id)) });
    }),
  );

  return router;
}

/** A session row, reduced to what the lane needs. Structurally a `SessionRow`. */
export type DiscussionSessionRow = {
  readonly session_id: string;
  readonly provider: string;
  readonly provider_session_id: string | null;
  readonly project_path: string | null;
  readonly jsonl_path: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly model_provider_id?: string | null;
};

/**
 * The composition entry: binds the router's seams to the app's own lookups.
 *
 * `server/index.ts` supplies three facts it already owns — the session row
 * lookup, the provider registry's fork capability, and the database path — and
 * this factory builds the durable stores beside that database. Nothing here
 * imports the database or provider modules, so the module stays a leaf.
 */
export type DiscussionsModuleConfig = {
  /** The app session row, by app id, or null when the id is unknown. */
  getSessionById(sessionId: string): DiscussionSessionRow | null;
  /** The app session row, by provider-native id — how a fork call finds its provider. */
  getSessionByProviderSessionId(providerSessionId: string): DiscussionSessionRow | null;
  /** The provider's fork capability, or null when the provider cannot fork. */
  forkFor(provider: string): IProviderFork | null;
  /** The owning project id for a project path, or null when the path is not a project. */
  getProjectIdByPath?(projectPath: string): string | null;
  /**
   * Removes any ORDINARY session row the scanner created for a discussion's fork.
   *
   * The fork transcript lives in the provider's projects directory, so the
   * session synchronizer discovers it like any other conversation and indexes a
   * row that would appear in the sidebar as an editable duplicate. A discussion
   * is addressed by its application id through the lane record, never by that
   * row, so the row is suppressed at creation, on every start/resume (a later
   * scan may have written it), and skipped by later scans.
   */
  suppressForkSession?(provider: string, providerSessionId: string): void;
  /** The database path whose directory holds the discussion state. */
  databasePath?: string;
  /** Test seam: override the state directory instead of deriving it. */
  directory?: string;
};

/** Builds the discussion module's router with its stores bound to the data root. */
export function createDiscussionsModule(config: DiscussionsModuleConfig): {
  router: Router;
  resolveSession: (sessionId: string) => Promise<DiscussionSessionIdentity | null>;
  /** Rebuilds one turn's launch from the record — the send path's read-only source. */
  startOrResume: (discussionId: string) => ReturnType<DiscussionLaneService['startOrResume']>;
  /** Provider-native fork ids, so an ordinary session scan can skip a discussion's transcript. */
  forkSessionIds: () => Promise<ReadonlySet<string>>;
} {
  const directory = config.directory
    ?? resolveDirectoryBesideDatabase(undefined, config.databasePath, DISCUSSION_STATE_DIRECTORY_NAME);
  const resolveSession = (sessionId: string) => resolveDiscussionSessionIdentity(sessionId, { directory });

  const records = createFileDiscussionRecordStore({ directory });
  const store = createFileDiscussionStore(path.join(directory, 'lane.json'));

  const lane = createDiscussionLaneService({
    fork: {
      async forkSession(input) {
        // The lane hands over the provider-native id; the row it belongs to is
        // what names the provider whose fork must copy it.
        const row = config.getSessionByProviderSessionId(input.providerSessionId);
        const fork = row === null ? null : config.forkFor(row.provider);
        if (fork === null) {
          throw new AppError('This conversation cannot be branched: its provider has no fork capability.', {
            code: 'DISCUSSION_FORK_UNSUPPORTED',
            statusCode: 409,
          });
        }
        return fork.forkSession(input);
      },
    },
    async resolveSourceSession(sourceSessionId) {
      const row = config.getSessionById(sourceSessionId);
      if (row === null) return null;
      const projectPath = row.project_path ?? '';
      return {
        sessionId: row.session_id,
        provider: row.provider,
        providerSessionId: row.provider_session_id ?? '',
        jsonlPath: row.jsonl_path ?? '',
        projectPath,
        // The sessions row names the path, not the project id; the composition
        // root supplies the path→id lookup so the deep-link answer can select
        // the owning project instead of the fleet overview.
        projectId: config.getProjectIdByPath?.(projectPath) ?? null,
        model: row.model,
        effort: row.effort,
        modelProviderId: row.model_provider_id ?? null,
      };
    },
    // One durable record per discussion: a later process resumes the same launch.
    store,
  });

  const startOrResume = async (discussionId: string) => {
    const start = await lane.startOrResume(discussionId);
    // A send appends to the fork transcript, which is exactly the event that
    // makes a scanner (or the file watcher) reach it again. Suppressing on
    // every turn keeps that later row out without relying on the creation-time
    // delete — the fork did not necessarily exist when the discussion was
    // created, and a scan between two turns may have indexed it.
    config.suppressForkSession?.(start.discussion.provider, start.discussion.forkedProviderSessionId);
    return start;
  };

  return {
    router: createDiscussionsRouter({
      lane,
      records,
      resolveSession,
      suppressForkSession: config.suppressForkSession,
    }),
    resolveSession,
    startOrResume,
    async forkSessionIds() {
      return new Set((await store.list()).map((record) => record.forkedProviderSessionId));
    },
  };
}
