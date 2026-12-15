import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { projectsDb, sessionProfileBindingDb, sessionsDb } from '@/modules/database/index.js';
import { compileStoredSessionFilter } from '@/modules/projects/index.js';
import { quayService } from '@/modules/quay/index.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { resolveProviderSessionId as resolveProviderSessionIdRow } from '@/modules/providers/services/runtime/provider-session-id.js';
import { sessionHistoryCache } from '@/modules/providers/services/runtime/session-history-cache.service.js';
import { sessionHostManager } from '@/modules/session-hosts/index.js';
import type { SessionLifecycleReading } from '@/modules/session-hosts/index.js';
import { readChatRunRegistryPort, type ChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';
import { readSessionBroadcastPort } from '@/shared/ports/session-broadcast.port.js';
import { readSessionRunEventWriterPort } from '@/shared/ports/session-run-events.port.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  HostCloseReason,
  HostMode,
  LLMProvider,
  NormalizedMessage,
  SessionLaunchSelection,
} from '@/shared/types.js';
import { AppError, classifyEphemeralProjectPath, sliceAroundIndex, sliceTailPage } from '@/shared/utils.js';

import { createSessionDisposalCoordinator } from './session-disposal.coordinator.js';

type CreateAppSessionResult = {
  sessionId: string;
  provider: LLMProvider;
  projectPath: string;
  sessionName: string;
  /**
   * The lifecycle mode the row now carries. Always present and concrete: the
   * caller's explicit choice when it named one, otherwise the provider's own
   * default. Returned so "the row was stored with this mode" is a reading the
   * caller can check before its first turn runs.
   */
  lifecycleMode: HostMode;
};

type ArchivedSessionListItem = {
  sessionId: string;
  provider: LLMProvider;
  projectId: string | null;
  projectPath: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isProjectArchived: boolean;
  /** App id of the session this one was branched from; null when it started on its own. */
  forkedFromSessionId: string | null;
};

type RecentSessionListItem = Pick<
  ArchivedSessionListItem,
  'sessionId' | 'provider' | 'projectId' | 'projectDisplayName' | 'sessionTitle' | 'lastActivity' | 'forkedFromSessionId'
> & {
  /** Feeds the sidebar's Temporary facet without a second per-row lookup. */
  ephemeralKind: ReturnType<typeof classifyEphemeralProjectPath>;
};

type RecentSessionsPage = {
  conversations: RecentSessionListItem[];
  total: number;
  hasMore: boolean;
};

/** One processing session, in the shape the sidebar activity indicator reads. */
type RunningSessionSummary = {
  sessionId: string;
  provider: LLMProvider;
  startedAt: number;
  lastSeq: number;
};

/**
 * The chat-run registry's live reads, through the shared port.
 *
 * `modules/providers` must not import `modules/websocket`: that edge (this
 * service's `chatRunRegistry` import plus the sessions watcher's broadcast
 * import) is what put the providers group inside the provider/websocket import
 * cycle. The registry needs to be read only when a request asks for activity or
 * history, never while this module evaluates, so it is installed by the
 * composition root instead. The read is per call, not hoisted, because a
 * criterion can install a fixture registry after this module has loaded.
 *
 * The fallback is the documented registry-less degradation: no runs to list and
 * no session processing. It is not a second implementation of the reads — it is
 * the empty answer a process that never assembled the websocket module has.
 */
function readChatRunLiveness(): ChatRunRegistryPort<unknown, unknown, RunningSessionSummary, unknown> {
  return readChatRunRegistryPort<unknown, unknown, RunningSessionSummary, unknown>({
    getRun: () => undefined,
    isProcessing: () => false,
    listRunningRuns: () => [],
    getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
    getRunBootId: () => null,
  });
}

/** Session-addressed "is a run still owed?" — the port's optional read, degraded to false. */
function isSessionProcessing(sessionId: string): boolean {
  return readChatRunLiveness().isProcessing?.(sessionId) ?? false;
}

/**
 * The session execution owner's disposal command, wired to the live owners (the
 * chat-run port, host manager, session repository and fleet event writer — the
 * existing seams, not copies of their state). Both entry points call it.
 */
const sessionDisposal = createSessionDisposalCoordinator({
  isProcessing: (sessionId) => isSessionProcessing(sessionId),
  releaseHost: (sessionId) => sessionHostManager.releaseSessionForDisposal(sessionId),
  removeTranscript: (filePath) => removeFileIfExists(filePath),
  supersededTranscripts: (sessionId) => sessionsDb.getSupersededTranscriptPaths(sessionId),
  setArchived: (sessionId, archived) => sessionsDb.updateSessionIsArchived(sessionId, archived),
  clearSuperseded: (sessionId) => sessionsDb.clearSupersededProviderSessions(sessionId),
  deleteRow: (sessionId) => sessionsDb.deleteSessionById(sessionId),
  publishClosed: (sessionId, reason) => {
    readSessionRunEventWriterPort()?.write({ kind: 'session.closed', session: sessionId, reason });
  },
});

/** The row facts the disposal command needs, read from the durable session. */
function disposalSubject(session: { session_id: string; jsonl_path?: string | null }) {
  return { sessionId: session.session_id, jsonlPath: session.jsonl_path ?? null };
}

/** The single-session entry point's public answer for a refused disposal. */
function disposalRefusalError(sessionId: string, reason: 'running' | 'host-close-failed' | 'row-vanished'): AppError {
  if (reason === 'running') {
    return new AppError(`Session "${sessionId}" has a run in flight and cannot be archived or deleted.`, {
      code: 'SESSION_RUNNING',
      statusCode: 409,
    });
  }
  if (reason === 'host-close-failed') {
    return new AppError(`Session "${sessionId}" is still served by a host that failed to close.`, {
      code: 'SESSION_HOST_CLOSE_FAILED',
      statusCode: 409,
    });
  }
  return new AppError(`Session "${sessionId}" was not found.`, {
    code: 'SESSION_NOT_FOUND',
    statusCode: 404,
  });
}

type SessionDetails = {
  /** Canonical app-facing session id (may differ from the looked-up id when a provider-native id was given). */
  sessionId: string;
  provider: LLMProvider;
  summary: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isArchived: boolean;
  project: {
    projectId: string;
    path: string;
    fullPath: string;
    displayName: string;
    isStarred: boolean;
    isArchived: boolean;
    /**
     * Tier-1 `.quay/config.yml` reading for the owning project, from the same
     * pure path check `/api/projects` uses. The frontend's deep-link copy is
     * synthesized from this payload before the project listing has loaded, and
     * the Quay tab gate (`hasQuayConfig`) is otherwise only ever attached by
     * that listing — so without this field a cold-start deep link shows no
     * Quay tab until the list lands.
     */
    hasQuayConfig: boolean;
  } | null;
};

/**
 * One user turn in a session's outline, as the navigation read surface returns
 * it. Frontend mirror of the same declaration in `src/shared/types.ts`
 * (`SessionTurnOutline` / `SessionTurnOutlineTurn`), kept here so the server
 * build never reaches into the browser's type tree.
 *
 * `index` is the turn's absolute subscript in the full normalized history —
 * the array the paginated messages route slices — so it does not move when new
 * turns are appended.
 */
type SessionTurnOutlineTurn = {
  /** `transcriptAnchorId` when the provider has one, else the synthesized message id. */
  id: string;
  /** Absolute 0-based subscript of this message in the full normalized history. */
  index: number;
  /** The provider transcript row's timestamp. */
  timestamp: string;
  /** The first ~80 characters of the turn's text, line breaks flattened to spaces. */
  preview: string;
};

/** The outline response: the paginated `total` plus every user turn within it. */
type SessionTurnOutline = {
  /** False when the app session has no provider transcript bound yet — nothing is indexed. */ ready: boolean;
  total: number;
  turns: SessionTurnOutlineTurn[];
};

/**
 * A window of messages taken around one located message, as the read surface
 * returns it. Frontend mirror of the same declaration in `src/shared/types.ts`
 * (`SessionMessageWindow`), kept here so the server build never reaches into the
 * browser's type tree.
 *
 * `startIndex` and `total` are absolute subscripts in the full normalized
 * history — the same array the paginated messages route slices — so a window
 * read before an append still names the same positions after it, unlike a tail
 * offset. The two `hasMore*` flags say whether the window is cut off at that
 * edge.
 */
type SessionMessageWindow = {
  messages: NormalizedMessage[];
  /** Absolute 0-based subscript of `messages[0]` in the full normalized history. */
  startIndex: number;
  /** The full history's length, identical to the paginated route's `total`. */
  total: number;
  /** Whether a message older than `messages[0]` exists before the window. */
  hasMoreBefore: boolean;
  /** Whether a message newer than the last window message exists after it. */
  hasMoreAfter: boolean;
};

/**
 * Longest preview one outline turn carries. The rail shows a line or two of the
 * turn's opening — never the whole prompt — so the response stays small for a
 * session with thousands of turns.
 */
const OUTLINE_PREVIEW_MAX_CHARS = 80;

/**
 * Flattens one user turn's text into the single-line preview the rail draws:
 * every run of whitespace (the line breaks a multi-line prompt is written with
 * included) becomes one space, then the result is trimmed and cut to the cap.
 *
 * A missing or empty content is the empty string — an image-only turn has a
 * place in the outline but no text to preview.
 */
function buildTurnPreview(content: string | undefined): string {
  if (!content) {
    return '';
  }

  return content.replace(/\s+/g, ' ').trim().slice(0, OUTLINE_PREVIEW_MAX_CHARS);
}

const MAX_CLOUDCLI_SESSION_NAME_WORDS = 4;

function buildCloudCliSessionName(initialMessage: string): string {
  const words = initialMessage.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, MAX_CLOUDCLI_SESSION_NAME_WORDS).join(' ') || 'Untitled Session';
}

/**
 * Removes one file if it exists.
 */
async function removeFileIfExists(filePath: string): Promise<boolean> {
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/**
 * Why a rename had nothing to write, when it had nothing to write.
 *
 * Each of these is a complete answer rather than a failure: the session's name
 * simply does not live anywhere the provider keeps names. They are distinguished
 * from each other only for the log line, so a caller that gets one back stores
 * the name it was given.
 */
type RenameSkipReason = 'no-writable-title' | 'no-transcript' | 'transcript-gone';

/**
 * What the provider's own store did with one rename.
 *
 * `written` carries the name the provider reports *after* the write — Claude
 * Code's own answer to "what is this session called now" — which is what the
 * caller stores. It is `null` for a provider that keeps a writable title but
 * cannot report one back, and the caller falls back to the requested title.
 */
type RenameWriteback =
  | { outcome: 'skipped'; reason: RenameSkipReason }
  | { outcome: 'written'; reportedName: string | null };

/**
 * Writes one rename through to the provider's own store, then reads back what
 * that store now calls the session.
 *
 * The provider owns the name; the copy this app keeps is a cache of it, so the
 * order here is the whole point: the write happens first and a **rejection
 * propagates**. A rename Claude Code refused must not be stored, because a cache
 * that holds a name its source never accepted is worse than no cache — nothing
 * downstream ever corrects it (the reader prefers the stored override, so no
 * later transcript scan can bring the two back together).
 *
 * Skipped — silently, because each case is a complete answer rather than a
 * failure — when the provider keeps no writable title (codex), when the row has
 * no transcript yet (an app-created session whose first run has not produced a
 * file), and when the file the row points at is gone. A skip means there was
 * nothing to disagree with, so the caller stores the name it was handed; a
 * rejection means there was, so it does not.
 *
 * The file is checked here rather than left to the provider because providers
 * locate the transcript themselves from the session's working directory; a row
 * whose file is already gone has to be a skip, and the two must not be
 * distinguishable by whether the request succeeded.
 */
async function writeRenameToProviderTranscript(
  session: {
    session_id: string;
    provider: string;
    provider_session_id: string | null;
    project_path: string | null;
    jsonl_path: string | null;
  },
  title: string,
): Promise<RenameWriteback> {
  const rename = readProviderRegistryPort().resolveProvider(session.provider).rename;
  if (!rename) {
    return { outcome: 'skipped', reason: 'no-writable-title' };
  }

  const transcriptPath = session.jsonl_path;
  if (!transcriptPath || !session.provider_session_id) {
    return { outcome: 'skipped', reason: 'no-transcript' };
  }

  try {
    await fsp.stat(transcriptPath);
  } catch {
    return { outcome: 'skipped', reason: 'transcript-gone' };
  }

  const providerSessionId = session.provider_session_id;
  const projectPath = session.project_path ?? '';
  await rename.renameSession({ providerSessionId, projectPath, title });

  if (!rename.readSessionTitle) {
    return { outcome: 'written', reportedName: null };
  }
  let reportedName: string | null = null;
  try {
    reportedName = await rename.readSessionTitle({ providerSessionId, projectPath });
  } catch (error) {
    // The write landed; only the read-back did not. That is a reason to keep the
    // title we were handed, not to fail a rename the provider accepted.
    console.warn(
      `[sessions] could not read the name of session "${session.session_id}" back from the "${session.provider}" store:`,
      error,
    );
  }
  return { outcome: 'written', reportedName };
}

/**
 * Archive rows need a stable project label even when the owning project is not
 * part of the active sidebar payload. This lightweight resolver keeps the
 * archive API self-contained while still matching the project's stored display
 * name when one exists.
 */
function resolveProjectDisplayName(
  projectPath: string | null,
  customProjectName: string | null | undefined,
): string {
  const trimmedCustomName = typeof customProjectName === 'string' ? customProjectName.trim() : '';
  if (trimmedCustomName.length > 0) {
    return trimmedCustomName;
  }

  if (!projectPath) {
    return 'Unknown Project';
  }

  return path.basename(projectPath) || projectPath;
}

/**
 * Resolves the lifecycle mode a new session is created with.
 *
 * An explicit selection always wins, but only if the provider's capability
 * matrix really lists it: a mode the provider does not implement (including a
 * typo that reached here as a string) is refused with the same tagged error the
 * dedicated lifecycle switch uses, rather than stored and discovered later by
 * the dispatcher. An omitted selection reads the provider's declared default
 * through the capability service — the ONE place that declaration lives — so no
 * creation entry point carries its own provider-id branch.
 *
 * Consumed by `sessionsService.createAppSession`, and therefore by the HTTP
 * session gateway, the MCP `session_create` adapter and Cockpit alike.
 */
function resolveCreateLifecycleMode(
  provider: LLMProvider,
  requested: HostMode | undefined,
): HostMode {
  const declared = providerCapabilitiesService.resolveLifecycleModes(provider);
  if (requested !== undefined) {
    if (!declared.includes(requested)) {
      throw new AppError(
        `Provider "${provider}" does not implement "${requested}" lifecycle mode.`,
        { code: 'LIFECYCLE_MODE_NOT_SUPPORTED', statusCode: 409 },
      );
    }
    return requested;
  }

  // A declared default is only honoured when the provider also lists the mode:
  // the matrix promises both, and a mismatch is a defect in the declaration, not
  // a reason to create a session in a mode its driver cannot serve.
  const providerDefault = providerCapabilitiesService.resolveDefaultLifecycleMode(provider);
  if (declared.includes(providerDefault)) {
    return providerDefault;
  }
  return 'per-run';
}

/**
 * Application service for provider-backed session message operations.
 *
 * Callers pass a provider id and this service resolves the concrete provider
 * class, keeping normalization/history call sites decoupled from implementation
 * file layout.
 */
/** Facets the Conversations bulk bar can freeze into a selection token. */
export type SessionSelectionFilters = {
  untitled?: boolean;
  ephemeralProjects?: boolean;
  olderThanDays?: number;
  provider?: string | null;
  projectId?: string | null;
};

/** The `skipped` total broken down by the guard that produced each skip. */
export type BulkSessionSkippedByReason = {
  /** A run is still in flight (the chat-run registry reports processing). */
  running: number;
  /** A live host was found but its process close rejected; the row is retained. */
  hostCloseFailed: number;
  /** The id has no session row (already deleted, or never existed). */
  notFound: number;
  /** The row records a different user than the caller. */
  notOwner: number;
};

export type BulkSessionActionResult = {
  action: 'archive' | 'delete';
  results: Array<{ sessionId: string; action: 'archived' | 'deleted' | 'skipped'; reason?: string }>;
  completed: number;
  skipped: number;
  skippedByReason: BulkSessionSkippedByReason;
};

/**
 * The live resources a selection reports, read through the same pair of
 * judgments the disposal coordinator applies.
 *
 * `lifecycle_mode === 'resident'` is a *stored preference*, not a process: a
 * dead resident row (no run, no live host) is NOT live, which is what lets the
 * Temporary cleanup delete the rows the last restart orphaned. A run still owed
 * (`running`) refuses disposal; a host actually serving the session
 * (`live-host`) is released by it. `running` wins when both apply so the two
 * readings cannot double-count one session.
 */
function liveSessionProtection(sessionId: string): 'running' | 'live-host' | null {
  if (isSessionProcessing(sessionId)) return 'running';
  if (sessionHostManager.liveHostForSession(sessionId) !== null) return 'live-host';
  return null;
}

/** Selection tokens are process-local: they name a frozen, server-computed id list. */
class SessionSelectionStore {
  private readonly selections = new Map<string, string[]>();

  register(sessionIds: string[]): string {
    const token = randomUUID();
    this.selections.set(token, sessionIds);
    return token;
  }

  read(token: string): string[] | null {
    return this.selections.get(token) ?? null;
  }
}

const sessionSelectionStore = new SessionSelectionStore();

export const sessionsService = {
  /**
   * Lists provider ids that can load session history and normalize live messages.
   */
  listProviderIds(): LLMProvider[] {
    return readProviderRegistryPort().listProviders().map((provider) => provider.id);
  },

  /**
   * Returns app-facing ids for provider runs that are currently processing.
   *
   * This is intentionally status-only: callers that only need sidebar activity
   * indicators should not attach to chat streams or request replayed messages.
   */
  listRunningSessions(dshOwnerUserId?: number): RunningSessionSummary[] {
    const running = readChatRunLiveness().listRunningRuns();
    if (dshOwnerUserId === undefined) return running;
    return running.filter((entry) => {
      const session = sessionsDb.getSessionById(entry.sessionId);
      return session?.provider !== 'dsh' || session.user_id === dshOwnerUserId;
    });
  },

  /**
   * Returns the active conversation feed in true global activity order.
   */
  listRecentSessions(limit: number, offset: number, dshOwnerUserId?: number): RecentSessionsPage {
    const page = sessionsDb.getRecentSessionsPage(limit, offset, (sessionName, filterJson) =>
      compileStoredSessionFilter(filterJson)(sessionName),
      dshOwnerUserId,
    );
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();
    const conversations = page.sessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        projectId: project?.project_id ?? null,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        // Carried so the recents list can mark a branch even though the source
        // it was forked from is usually on another project's page.
        forkedFromSessionId: session.forked_from_session_id ?? null,
        ephemeralKind: classifyEphemeralProjectPath(projectPath),
      };
    });

    return {
      conversations,
      total: page.total,
      hasMore: offset + conversations.length < page.total,
    };
  },

  /**
   * Freezes "every session matching this facet" into an opaque token.
   *
   * The browser has usually loaded only the first page. Expanding the facet
   * here, server-side, is what makes "select all matching" mean the whole set
   * rather than the 40 rows in the DOM.
   *
   * `protected` is the live half of the disposal judgment: how many of `count`
   * carry a run in flight (refused) or a live host (released by the action).
   * The browser renders `N selected · M protected` from it and disables Delete
   * when nothing is actionable. A dead resident row is not protected — the
   * stored `resident` mode is a preference, not a process.
   */
  createSessionSelection(
    filters: SessionSelectionFilters,
    dshOwnerUserId?: number,
  ): { selectionToken: string; count: number; protected: { running: number; liveHost: number } } {
    const sessionIds = sessionsDb.listSessionIdsForFacets(filters, dshOwnerUserId);
    let running = 0;
    let liveHost = 0;
    for (const sessionId of sessionIds) {
      const protection = liveSessionProtection(sessionId);
      if (protection === 'running') running += 1;
      else if (protection === 'live-host') liveHost += 1;
    }
    return {
      selectionToken: sessionSelectionStore.register(sessionIds),
      count: sessionIds.length,
      protected: { running, liveHost },
    };
  },

  /**
   * Archives or deletes many sessions at once.
   *
   * A selection token is the whole-facet form; an explicit id list is the
   * "these rows" form. Each row goes through the same disposal coordinator the
   * single-session path uses, so the bulk action differs only in selection and
   * reporting: an owed run is skipped, a live host is released before the row
   * moves, and a failed close leaves the row in place and is counted. A stored
   * `resident` mode with no process behind it is NOT a reason to skip: that row
   * is exactly what cleanup is for.
   */
  async bulkMaintainSessions(
    input: {
      selectionToken?: string;
      sessionIds?: string[];
      action: 'archive' | 'delete';
      deletedFromDisk?: boolean;
    },
    dshOwnerUserId?: number,
  ): Promise<BulkSessionActionResult> {
    if (input.action !== 'archive' && input.action !== 'delete') {
      throw new AppError('action must be "archive" or "delete"', { code: 'INVALID_ACTION', statusCode: 400 });
    }

    let sessionIds: string[] | null = null;
    if (typeof input.selectionToken === 'string' && input.selectionToken.trim() !== '') {
      sessionIds = sessionSelectionStore.read(input.selectionToken);
      if (!sessionIds) {
        throw new AppError('Unknown or expired selection token', {
          code: 'UNKNOWN_SELECTION_TOKEN',
          statusCode: 400,
        });
      }
    } else if (Array.isArray(input.sessionIds)) {
      sessionIds = input.sessionIds;
    }
    if (!sessionIds || sessionIds.length === 0) {
      throw new AppError('No sessions are selected', { code: 'EMPTY_SELECTION', statusCode: 400 });
    }

    const results: BulkSessionActionResult['results'] = [];
    const skippedByReason: BulkSessionSkippedByReason = {
      running: 0,
      hostCloseFailed: 0,
      notFound: 0,
      notOwner: 0,
    };
    for (const sessionId of sessionIds) {
      const session = sessionsDb.getSessionById(sessionId);
      if (!session) {
        skippedByReason.notFound += 1;
        results.push({ sessionId, action: 'skipped', reason: 'session-not-found' });
        continue;
      }
      // Owner scope without a provider-name branch: a row that records a user is
      // only actionable by that user; ownerless rows belong to the single-user UI.
      if (dshOwnerUserId !== undefined && session.user_id !== null && session.user_id !== undefined
        && session.user_id !== dshOwnerUserId) {
        skippedByReason.notOwner += 1;
        results.push({ sessionId, action: 'skipped', reason: 'not-owner' });
        continue;
      }

      const outcome = await sessionDisposal.dispose({
        subject: disposalSubject(session),
        action: input.action,
        deletedFromDisk: input.deletedFromDisk,
      });
      if (outcome.disposed) {
        results.push({ sessionId, action: outcome.action });
        continue;
      }
      if (outcome.reason === 'running') {
        skippedByReason.running += 1;
        results.push({ sessionId, action: 'skipped', reason: 'running' });
        continue;
      }
      if (outcome.reason === 'host-close-failed') {
        skippedByReason.hostCloseFailed += 1;
        results.push({ sessionId, action: 'skipped', reason: 'host-close-failed' });
        continue;
      }
      skippedByReason.notFound += 1;
      results.push({ sessionId, action: 'skipped', reason: 'session-not-found' });
    }

    const skipped = results.filter((result) => result.action === 'skipped').length;
    return {
      action: input.action,
      results,
      completed: results.length - skipped,
      skipped,
      skippedByReason,
    };
  },

  /**
   * Resolves the provider-native session id a runtime needs for resume.
   *
   * Callers hand provider runtimes the stable app session id; the provider
   * CLIs/SDKs only understand their own native id, which lives on the session
   * row. Ids without a row are assumed to be provider-native already (direct
   * API callers that reference sessions the watcher has not indexed yet).
   */
  resolveProviderSessionId(sessionId: string | null | undefined): string | null {
    return resolveProviderSessionIdRow(sessionId);
  },

  /**
   * Normalizes one provider-native event into frontend session message events.
   */
  normalizeMessage(
    providerName: string,
    raw: unknown,
    sessionId: string | null,
  ): NormalizedMessage[] {
    return readProviderRegistryPort().resolveProvider(providerName).sessions.normalizeMessage(raw, sessionId);
  },

  /**
   * Allocates a stable app-facing session id before any provider run happens.
   *
   * This is the entry point of the session gateway: the frontend calls this
   * (via `POST /api/providers/sessions`) when the user starts a brand-new
   * chat, navigates to the returned id immediately, and the id never changes
   * for the lifetime of the conversation. The provider-native id is mapped to
   * this row later, when the provider runtime announces it mid-run. Its title
   * comes directly from the first visible Cloudpit message and is limited to
   * four whole words before any provider-owned storage exists.
   *
   * `selection` is the model/effort/permission-mode the caller is creating the
   * session WITH, written into the row in the same statement. It is what makes a
   * session's launch spec a property of the session rather than a side effect of
   * its first message: a first turn that is NOT a composer send (Live Voice's
   * relayed utterance, an MCP `session_send`) carries no model, and before this
   * parameter the row had none either — so the Claude runtime's fresh-start
   * fallback launched the child with `--model default`, which skips the selected
   * custom model's env rows and spends the host account instead of its gateway.
   *
   * The caller states a selection it has already validated (the model has to be in
   * the provider's catalog, which is an asynchronous read — see
   * `providerModelsService.assertSelectableModel`); this method records what it is
   * handed, the same contract `sessionsDb.setSessionModel` has.
   */
  createAppSession(
    provider: LLMProvider,
    projectPath: string,
    initialMessage: string,
    selection?: SessionLaunchSelection,
    ownerUserId?: number | null,
  ): CreateAppSessionResult {
    const normalizedProjectPath = projectPath.trim();
    if (!normalizedProjectPath) {
      throw new AppError('projectPath is required.', {
        code: 'PROJECT_PATH_REQUIRED',
        statusCode: 400,
      });
    }

    // The mode is resolved HERE — once, for every creation entry point — rather
    // than by each caller. An explicit selection is validated against the
    // provider's own capability matrix (an unsupported or unknown mode is
    // refused, never silently replaced); an omitted one takes the provider's
    // declared default. The row is written with it in the same insert below, so
    // the returned session is already in the mode its first turn will run
    // under — there is no per-run-then-switch window for a caller to race.
    const lifecycleMode = resolveCreateLifecycleMode(provider, selection?.lifecycleMode);
    if (provider === 'dsh' && (typeof ownerUserId !== 'number' || !Number.isSafeInteger(ownerUserId) || ownerUserId <= 0)) {
      throw new AppError('An authenticated owner is required to create a DSH session.', {
        code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 401,
      });
    }

    // The id is minted here, and the row is written before this call returns:
    // no client can name the session before its row exists, which is what keeps
    // a first message's permission mode from ever arriving ahead of the row it
    // belongs to (see the send path's `resolveSendTarget`). The selection is part
    // of that same write for the same reason, one step earlier: a voice
    // connection opened on the returned id must find a session that already knows
    // which model it runs — and, now, which lifecycle mode it lives in.
    const sessionId = randomUUID();
    const sessionName = buildCloudCliSessionName(initialMessage);
    sessionsDb.createAppSession(sessionId, provider, normalizedProjectPath, sessionName, {
      ...selection,
      lifecycleMode,
    }, provider === 'dsh' ? ownerUserId : null);

    return {
      sessionId,
      provider,
      projectPath: normalizedProjectPath,
      sessionName,
      lifecycleMode,
    };
  },

  /**
   * Branches a session into an independent one containing its conversation up
   * to `upToAnchorId` (the whole thing when omitted).
   *
   * The source is left completely untouched — this is the "try two approaches"
   * action, not a destructive one.
   */
  async forkSessionById(
    sessionId: string,
    options: { upToAnchorId?: string; title?: string } = {},
  ): Promise<CreateAppSessionResult> {
    const source = sessionsDb.getSessionById(sessionId);
    if (!source) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const provider = source.provider as LLMProvider;
    const fork = readProviderRegistryPort().resolveProvider(provider).fork;
    if (!fork) {
      throw new AppError(`Sessions cannot be forked for provider "${provider}".`, {
        code: 'FORK_NOT_SUPPORTED',
        statusCode: 409,
      });
    }

    // A session that has never run has no transcript to copy, so there is
    // nothing a fork of it could resume from.
    if (!source.provider_session_id || !source.jsonl_path) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'FORK_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    // A branch keeps its source's name instead of gaining a "(fork)" suffix.
    // The name states the topic and the lineage is structure the sidebar draws,
    // so the marker survives a narrow row: a suffix is the first thing an
    // ellipsis removes. It also does not generalise — a second branch would
    // carry the identical constant suffix and the two would be as
    // indistinguishable as the pair was before.
    const sessionName = options.title?.trim()
      || source.custom_name?.trim()
      || 'Session';

    // The profile the source was selected under travels with the branch: a new
    // provider id allocated on the process default would answer on a different
    // gateway than the conversation it copied.
    const profileBinding = sessionProfileBindingDb.read(sessionId);

    const forked = await fork.forkSession({
      providerSessionId: source.provider_session_id,
      jsonlPath: source.jsonl_path,
      projectPath: source.project_path ?? '',
      upToAnchorId: options.upToAnchorId,
      title: sessionName,
      modelProviderId: source.model_provider_id ?? null,
      serviceProfileId: profileBinding?.service_profile_id ?? null,
    });

    const forkSessionId = randomUUID();
    // The stored preference is read once: it is written to the fork row and
    // returned, so the caller's reading and the row cannot disagree.
    const lifecycleMode = sessionsDb.getSessionLifecycleMode(sessionId);
    sessionsDb.createForkedSession({
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      customName: sessionName,
      providerSessionId: forked.providerSessionId,
      jsonlPath: forked.jsonlPath,
      forkedFromSessionId: sessionId,
      // A fork that silently dropped to the catalog default would answer
      // differently from the conversation it was branched from.
      model: source.model,
      effort: source.effort,
      // The branch continues a thread the provider started under one upstream
      // provider: resuming it under the process default is the mismatch this
      // column exists to prevent, so the binding comes along.
      modelProviderId: source.model_provider_id ?? null,
      // Same reasoning for the permission mode: a fork inherits how the
      // conversation it branches from was actually being run.
      permissionMode: source.permission_mode,
      // The gateway/profile binding is part of the same inherited selection.
      serviceProfileId: profileBinding?.service_profile_id ?? null,
      // And the lifecycle mode: a resident conversation branches into a resident
      // fork (the human ruling of 2026-10-07 overturned AC-169's "a fork does
      // not inherit"). `getSessionLifecycleMode` gives the fallback for free —
      // an unknown stored value reads as `per-run`. This copies the stored
      // preference only: the fork has no host, and its process (if any) starts
      // on the first send, not here.
      lifecycleMode,
    });

    await readSessionBroadcastPort()?.broadcastSessionUpserted(forkSessionId);
    // The session-hosts listing's `sessions[]` half gained this row (and its
    // resident mark is read from there), so its readers are told to re-read the
    // listing rather than waiting for the fallback poll.
    sessionHostManager.notifyHostsChanged();

    return {
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      sessionName,
      lifecycleMode,
    };
  },

  /**
   * Resolves the provider-native id only for an explicit user copy action.
   * Normal session payloads continue to expose only the stable app id.
   */
  getProviderSessionId(sessionId: string): string {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (!session.provider_session_id) {
      throw new AppError('This session ID is not available yet.', {
        code: 'PROVIDER_SESSION_ID_NOT_AVAILABLE',
        statusCode: 409,
      });
    }

    return session.provider_session_id;
  },

  /**
   * Fetches persisted history by app session id.
   *
   * Provider and provider-specific lookup hints are resolved from the indexed
   * session metadata in the database. The provider adapter receives the
   * provider-native session id (the one written into transcripts on disk),
   * and every returned message is remapped back to the app session id so
   * provider ids never reach the frontend.
   */
  /**
   * Resolves where a conversation must resume from so that one already-sent
   * message, and everything after it, is replaced.
   *
   * Returns `null` when the provider cannot do this at all, which is how the
   * chat gateway knows to refuse the request rather than silently sending the
   * edit as a new message at the end of the conversation.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = readProviderRegistryPort().resolveProvider(session.provider as LLMProvider).sessions;
    if (!sessions.resolveEditAnchor) {
      return null;
    }

    return sessions.resolveEditAnchor(sessionId, anchorId);
  },

  /**
   * Whether editing a message on this session's provider means rewinding it on
   * disk first, rather than handing the anchor to the runtime as a resume
   * option.
   *
   * Answering this without doing anything is the point: the rewind moves the
   * session onto a different provider transcript and cannot be undone, so the
   * gateway has to know which shape the run takes before it commits to one.
   */
  providerRewindsForEdit(sessionId: string): boolean {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    return Boolean(readProviderRegistryPort().resolveProvider(session.provider as LLMProvider).sessions.rewindSession);
  },

  /**
   * Rewinds a session's provider storage; `replacementText` stages the edit.
   *
   * Only call this once the run is admitted — see `providerRewindsForEdit`.
   */
  async rewindSessionForEdit(sessionId: string, keepThroughId: string | null, replacementText?: string): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }
    const sessions = readProviderRegistryPort().resolveProvider(session.provider as LLMProvider).sessions;
    await sessions.rewindSession?.(sessionId, keepThroughId, replacementText);
  },

  async fetchHistory(
    sessionId: string,
    options: Pick<FetchHistoryOptions, 'limit' | 'offset'> = {},
  ): Promise<FetchHistoryResult> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // App-created sessions that never produced a provider transcript yet
    // (e.g. first message still streaming) simply have no history.
    if (!session.provider_session_id) {
      return {
        messages: [],
        startIndex: 0,
        total: 0,
        hasMore: false,
        offset: options.offset ?? 0,
        limit: options.limit ?? null,
      };
    }

    const provider = session.provider as LLMProvider;
    const providerSessions = readProviderRegistryPort().resolveProvider(provider).sessions;
    const providerSessionId = session.provider_session_id;
    const projectPath = session.project_path ?? '';
    const requestedLimit = options.limit ?? null;
    const requestedOffset = options.offset ?? 0;

    // Claude and Codex history readers parse `jsonl_path` itself, so a page
    // can be sliced from the stat-validated full-transcript cache instead of
    // re-parsing the whole file per request. Cursor and OpenCode read their
    // messages from elsewhere (store.db / shared SQLite), so that file's stat
    // says nothing about their history — they stay on the direct path.
    const transcriptPath = providerSessions.transcriptFileBacked ? session.jsonl_path : null;
    // Whether the run is in flight rides every read: the readers withhold the
    // last turn's `forkAnchorId` while it is, and the cache keys on it so a
    // running read is never served back as an idle one.
    const running = isSessionProcessing(sessionId);
    const fullHistory = await sessionHistoryCache.getFullHistory({
      sessionId,
      transcriptPath,
      running,
      loadFull: () => providerSessions.fetchHistory(sessionId, {
        limit: null,
        offset: 0,
        projectPath,
        providerSessionId,
        running,
      }),
    });

    let result: FetchHistoryResult;
    if (fullHistory) {
      // Providers slice with this same helper, so a cached page is identical
      // to what a direct `(limit, offset)` read would have returned.
      const { page, hasMore } = sliceTailPage(fullHistory.messages, requestedLimit, Math.max(0, requestedOffset));
      result = {
        ...fullHistory,
        messages: page,
        hasMore,
        offset: requestedOffset,
        limit: requestedLimit,
      };
    } else {
      result = await providerSessions.fetchHistory(sessionId, {
        limit: requestedLimit,
        offset: requestedOffset,
        projectPath,
        providerSessionId, running,
      });
    }

    // The page's absolute origin. `offset` counts back from the newest row, so
    // the page ending at `total - offset` starts `messages.length` before that;
    // an unlimited read has offset 0 and returns the whole history from 0.
    const pageStartIndex = Math.max(0, result.total - Math.max(0, result.offset ?? requestedOffset) - result.messages.length);

    return {
      ...result,
      startIndex: pageStartIndex,
      messages: result.messages.map((message) => ({
        ...message,
        sessionId,
      })),
    };
  },

  /**
   * Returns a window of messages centered on one message id.
   *
   * The id is resolved against the *same* full normalized history `fetchHistory`
   * pages over (claude/codex through the stat-validated transcript cache; Cursor
   * and OpenCode through their own full read) and by the same identity rule the
   * outline uses: the provider's own `transcriptAnchorId` when present, else the
   * synthesized message id. That makes both an outline turn id and the id of a
   * non-user message addressable, which is what lets a client load the
   * neighborhood of a turn it has never fetched.
   *
   * Unlike the `offset` page, `startIndex`/`total` are absolute subscripts, so
   * the window does not move when newer messages are appended. An id that is not
   * present is an explicit `MESSAGE_NOT_FOUND` refusal — never a fall back to the
   * newest page, which would silently answer a different question.
   */
  async fetchWindowAround(
    sessionId: string,
    options: { aroundId: string; before: number; after: number },
  ): Promise<SessionMessageWindow> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // A session with no provider transcript cannot contain the id; say so rather
    // than answer with an empty — or, worse, the newest — page.
    if (!session.provider_session_id) {
      throw new AppError(
        `No message with id "${options.aroundId}" was found in session "${sessionId}".`,
        { code: 'MESSAGE_NOT_FOUND', statusCode: 404 },
      );
    }

    const provider = session.provider as LLMProvider;
    const providerSessions = readProviderRegistryPort().resolveProvider(provider).sessions;
    const providerSessionId = session.provider_session_id;
    const projectPath = session.project_path ?? '';

    // Same cache split as `fetchHistory`: only the providers whose history reader
    // parses `jsonl_path` itself may use the stat-validated cache.
    const transcriptPath = providerSessions.transcriptFileBacked ? session.jsonl_path : null;
    // The same running signal as `fetchHistory`, so both share one cache entry
    // rather than thrashing it: the window draws the same rows, anchor included.
    const running = isSessionProcessing(sessionId);
    const loadFull = () => providerSessions.fetchHistory(sessionId, {
      limit: null,
      offset: 0,
      projectPath,
      providerSessionId,
      running,
    });
    const fullHistory = await sessionHistoryCache.getFullHistory({
      sessionId,
      transcriptPath,
      running,
      loadFull,
    });
    const full = fullHistory ?? await loadFull();

    const located = sliceAroundIndex(
      full.messages,
      (message) => (message.transcriptAnchorId ?? message.id) === options.aroundId,
      options.before,
      options.after,
    );

    if (!located) {
      throw new AppError(
        `No message with id "${options.aroundId}" was found in session "${sessionId}".`,
        { code: 'MESSAGE_NOT_FOUND', statusCode: 404 },
      );
    }

    return {
      messages: located.page.map((message) => ({ ...message, sessionId })),
      startIndex: located.startIndex,
      total: located.total,
      hasMoreBefore: located.hasMoreBefore,
      hasMoreAfter: located.hasMoreAfter,
    };
  },

  /**
   * Returns every user turn of a session in absolute order, for the navigation
   * rail.
   *
   * The turns are read from the *same* full normalized history the paginated
   * messages route serves: claude/codex through the stat-validated transcript
   * cache, so an outline costs no extra parse and — the point of the shared
   * read — its `total` is identical to the page's; Cursor and OpenCode, whose
   * file stat says nothing about where their messages live, through their own
   * full read. `index` is the message's subscript in that full array, so it is
   * stable across an append, unlike a tail offset.
   *
   * Only a person's turn is a turn: a message carrying an `origin` was opened
   * by the host layer on its own behalf (a background task reporting back,
   * another session writing in), so it is excluded here on the same fact the
   * transcript view reads to draw it differently — the two read surfaces agree
   * on one normalized history rather than each deciding for itself.
   *
   * A turn's id prefers the provider's own stable anchor (`transcriptAnchorId`)
   * and falls back to the synthesized message id, which keeps the two
   * same-millisecond turns of one transcript distinct instead of letting a
   * timestamp stand in for identity.
   */
  async fetchOutline(sessionId: string): Promise<SessionTurnOutline> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // App-created sessions that never produced a provider transcript yet have
    // nothing to index; `ready: false` says the empty answer is not authoritative.
    if (!session.provider_session_id) {
      return { ready: false, total: 0, turns: [] };
    }

    const provider = session.provider as LLMProvider;
    const providerSessions = readProviderRegistryPort().resolveProvider(provider).sessions;
    const providerSessionId = session.provider_session_id;
    const projectPath = session.project_path ?? '';

    // Same split as `fetchHistory`: only the providers whose history reader
    // parses `jsonl_path` itself may use the cache.
    const transcriptPath = providerSessions.transcriptFileBacked ? session.jsonl_path : null;
    const running = isSessionProcessing(sessionId);
    const loadFull = () => providerSessions.fetchHistory(sessionId, {
      limit: null,
      offset: 0,
      projectPath,
      providerSessionId,
      running,
    });
    const fullHistory = await sessionHistoryCache.getFullHistory({
      sessionId,
      transcriptPath,
      running,
      loadFull,
    });
    const full = fullHistory ?? await loadFull();

    const turns: SessionTurnOutlineTurn[] = [];
    full.messages.forEach((message, index) => {
      if (message.kind !== 'text' || message.role !== 'user' || message.origin) {
        return;
      }

      turns.push({
        id: message.transcriptAnchorId ?? message.id,
        index,
        timestamp: message.timestamp,
        preview: buildTurnPreview(message.content),
      });
    });

    return { ready: true, total: full.total, turns };
  },

  /**
   * Resolves one session (by app id, falling back to the provider-native id)
   * to its metadata plus the owning project.
   *
   * This backs deep links like `/session/:sessionId`: the frontend's paginated
   * project payloads only carry each project's first session page, so a
   * session opened directly by URL may not be present client-side at all —
   * this lookup is the authoritative way to learn which project owns it.
   */
  getSessionDetailsById(sessionId: string): SessionDetails {
    const session =
      sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const projectPath = session.project_path?.trim() ? session.project_path : null;
    const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;

    return {
      sessionId: session.session_id,
      provider: session.provider as LLMProvider,
      summary: session.custom_name?.trim() || '',
      createdAt: session.created_at ?? null,
      updatedAt: session.updated_at ?? null,
      lastActivity: session.updated_at ?? session.created_at ?? null,
      isArchived: Boolean(session.isArchived),
      project: project && projectPath
        ? {
            projectId: project.project_id,
            path: projectPath,
            fullPath: projectPath,
            displayName: resolveProjectDisplayName(projectPath, project.custom_project_name),
            isStarred: Boolean(project.isStarred),
            isArchived: Boolean(project.isArchived),
            hasQuayConfig: quayService.detectQuayConfig(projectPath),
          }
        : null,
    };
  },

  /**
   * Returns archived sessions with enough project metadata for the sidebar to
   * group, filter, open, and restore them without a per-row follow-up query.
   */
  listArchivedSessions(dshOwnerUserId?: number): ArchivedSessionListItem[] {
    const archivedSessions = sessionsDb.getArchivedSessions(dshOwnerUserId);
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();

    return archivedSessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        projectId: project?.project_id ?? null,
        projectPath,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        createdAt: session.created_at ?? null,
        updatedAt: session.updated_at ?? null,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        isProjectArchived: Boolean(project?.isArchived),
        forkedFromSessionId: session.forked_from_session_id ?? null,
      };
    });
  },

  /**
   * Archives or permanently deletes one persisted session row by id.
   *
   * Soft-delete mirrors the project behavior by toggling `isArchived` so the
   * row disappears from active lists but remains restorable. Force-delete
   * optionally removes the transcript file before deleting the database row.
   *
   * The decision itself belongs to the disposal coordinator, the same one the
   * bulk path calls: an owed run refuses, a live host is released before the
   * row moves, and a failed close keeps the row so the failure can be reported.
   */
  async deleteOrArchiveSessionById(
    sessionId: string,
    options: {
      force?: boolean;
      deletedFromDisk?: boolean;
    } = {},
  ): Promise<{ sessionId: string; action: 'archived' | 'deleted'; deletedFromDisk: boolean }> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const outcome = await sessionDisposal.dispose({
      subject: disposalSubject(session),
      action: options.force ? 'delete' : 'archive',
      deletedFromDisk: options.deletedFromDisk,
    });
    if (!outcome.disposed) {
      throw disposalRefusalError(sessionId, outcome.reason);
    }
    return {
      sessionId,
      action: outcome.action,
      deletedFromDisk: outcome.deletedFromDisk,
    };
  },
  /**
   * Restores one archived session back into the active sidebar lists.
   */
  restoreSessionById(sessionId: string): { sessionId: string; isArchived: false } {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    sessionsDb.updateSessionIsArchived(sessionId, false);
    return { sessionId, isArchived: false };
  },

  /**
   * Renames one session by id without requiring the caller to pass provider.
   *
   * The provider's own store is written first and a rejection from it fails the
   * request: the name a session has belongs to Claude Code, and this app's copy
   * of it is a cache. Storing a name the provider refused would leave the two
   * sides permanently disagreeing, because nothing downstream re-reads the
   * transcript over an explicit override.
   *
   * What is then stored is what the provider *reports*, not what was asked for
   * (`getSessionInfo(...).summary`). A provider that keeps no writable title is
   * a skip rather than a rejection, and the requested name is stored — there is
   * nothing on the other side for it to disagree with.
   *
   * The new name is announced like any other session change: a rename made on
   * one client has to appear on the others without them refetching, and the
   * `session_upserted` delta is the same one the on-disk watcher sends when a
   * transcript renames a session by itself.
   */
  async renameSessionById(
    sessionId: string,
    summary: string,
  ): Promise<{ sessionId: string; summary: string }> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const writeback = await writeRenameToProviderTranscript(session, summary).catch((error: unknown) => {
      console.warn(
        `[sessions] the "${session.provider}" store refused the rename of session "${sessionId}":`,
        error,
      );
      throw new AppError(
        `The "${session.provider}" store did not accept the new name for session "${sessionId}".`,
        {
          code: 'SESSION_RENAME_NOT_ACCEPTED',
          statusCode: 502,
          details: { provider: session.provider, reason: error instanceof Error ? error.message : String(error) },
        },
      );
    });
    if (writeback.outcome === 'skipped') {
      console.log(
        `[sessions] rename of session "${sessionId}" had nothing to write to the "${session.provider}" store (${writeback.reason})`,
      );
    }
    const storedName = writeback.outcome === 'written' ? writeback.reportedName ?? summary : summary;
    if (storedName !== summary) {
      // The provider accepted the write and then answered with a different
      // name. Its answer is the one that stands — that is what "cache" means —
      // but a disagreement is worth a line, because it is the shape of a rename
      // that quietly did not take.
      console.warn(
        `[sessions] the "${session.provider}" store reports session "${sessionId}" as "${storedName}" after a rename to "${summary}"; storing the provider's answer`,
      );
    }

    sessionsDb.updateSessionCustomName(sessionId, storedName);
    await readSessionBroadcastPort()?.broadcastSessionUpserted(sessionId);
    // The listing names this session on its resident-mark row, so a rename is a
    // change to it too — announced here for the same reason a creation is.
    sessionHostManager.notifyHostsChanged();
    return { sessionId, summary: storedName };
  },

  /**
   * Reads the two facts a host-lifecycle verb needs about one session: the
   * provider whose driver would serve it, and the lifecycle mode the user asked
   * for.
   *
   * Consumed by `session-hosts`' `/start` and `/close` routes, which receive it
   * as an injected reader rather than importing this module — that direction is
   * closed (this module already imports the host layer), so the composition root
   * wires the two together. The mode is read through
   * `getSessionLifecycleMode` and never off the raw column: a row written before
   * the column existed carries NULL, and the reader is what turns that into the
   * `per-run` every caller is promised.
   *
   * Returns null for an unknown id. The two refusals that follow from that —
   * "no such session" and "this session's mode forbids the verb" — are
   * deliberately not collapsed here; the route needs them apart.
   */
  readSessionLifecycle(sessionId: string): SessionLifecycleReading | null {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      return null;
    }

    return {
      provider: session.provider as LLMProvider,
      mode: sessionsDb.getSessionLifecycleMode(sessionId),
    };
  },

  /**
   * Records a new lifecycle-mode preference for one session and moves any live
   * host out of the way.
   *
   * The three facts the write is checked against, in the order they are checked:
   *
   *  1. **The provider's declaration.** A preference is a promise about how a
   *     turn will run, and only a provider that declared the mode can keep it.
   *     Checked against `lifecycleModes` rather than a literal list, so the
   *     matrix stays the single statement of what each integration supports —
   *     and checked before the session is looked up, because the request is
   *     invalid for this provider whether or not that particular row exists.
   *  2. **The session's existence.** Nothing to record a preference against.
   *  3. **The host's state.** A live process cannot become the other mode — the
   *     two modes differ in who owns the process — so the transition ends the
   *     old host and lets the new mode open its own. That is only honest when
   *     no turn is in flight: closing a resident host mid-turn kills the turn,
   *     and a preference that arrives during one must not do that. `busy` is
   *     therefore a refusal with a named code rather than a deferred write; the
   *     caller retries once the turn ends, which is the same "not on a running
   *     turn" invariant stated the other way round.
   *
   * The ordered steps are the reason this is a service and not a route: the
   * route parses, calls this, and formats what it returns.
   */
  switchSessionLifecycleMode(
    provider: LLMProvider,
    sessionId: string,
    mode: HostMode,
  ): LifecycleModeSwitchResult {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // The matrix that decides is the *session's own* provider's, not the one in
    // the path. The route family passes `provider` as a label — `active-model`
    // and `active-effort` write the same way — but a mode is not a label: it
    // decides whether a process exists at all. Consulting the path's provider
    // would let a caller name a provider whose matrix does list `resident` and
    // store that mode on a session running under one that does not, which is
    // exactly the write this refusal exists to stop.
    //
    // The read goes through `resolveLifecycleModes` rather than dereferencing
    // the union table: a row's provider can be a runtime-registered id (the
    // debug agent), which has no union row. The resolver reads the union matrix
    // first and the runtime declarations second, so such a provider is refused
    // on its OWN declaration — or with the documented 409 when it declared
    // nothing — instead of a TypeError from a missing row.
    const owner = session.provider;
    const declared = providerCapabilitiesService.resolveLifecycleModes(owner);
    if (!declared.includes(mode)) {
      throw new AppError(
        `Provider "${owner}" does not implement "${mode}" lifecycle mode.`,
        { code: 'LIFECYCLE_MODE_NOT_SUPPORTED', statusCode: 409 },
      );
    }

    const current = sessionsDb.getSessionLifecycleMode(sessionId);
    if (current === mode) {
      // A write that would change nothing must not close the host serving the
      // session: the preference already says what the caller asked for, so the
      // only effect of continuing would be ending a process for a no-op.
      return { provider, sessionId, mode, changed: false, closedHostReason: null };
    }

    const host = sessionHostManager.liveHostForSession(sessionId);
    if (host?.state === 'busy') {
      throw new AppError(
        `Session "${sessionId}" is mid-turn; its lifecycle mode cannot change under it.`,
        { code: 'LIFECYCLE_MODE_HOST_BUSY', statusCode: 409 },
      );
    }

    // The host transition, before the write: a stored preference that moved
    // while the old process was still alive would describe a session running
    // under a mode it is not running under. Each target mode has its own close
    // reason, because the reason is the record of *why* the process ended —
    // `mode-change` for the resident host the mode itself retired, `superseded`
    // for the per-run host a resident session's process replaces.
    let closedHostReason: HostCloseReason | null = null;
    if (host) {
      closedHostReason = mode === 'per-run' ? 'mode-change' : 'superseded';
      sessionHostManager.closeHost(host.hostId, closedHostReason);
    }

    if (!sessionsDb.setSessionLifecycleMode(sessionId, mode)) {
      // Unreachable while the row above was found — the write is addressed by
      // the same id — but a failed write must not be reported as a success.
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // The stored mode is listed on the session-hosts `sessions[]` row, so the
    // write is announced even when no host existed to close (the close path
    // above announces its own change; this one guarantees the post-write
    // listing is what a reader re-fetches).
    sessionHostManager.notifyHostsChanged();

    return { provider, sessionId, mode, changed: true, closedHostReason };
  },
};

/**
 * What one mode switch did.
 *
 * A result rather than a bare boolean because the two halves are separately
 * interesting: `changed: false` is a successful no-op (the preference already
 * said what was asked), while `closedHostReason` says what happened to the
 * process that was serving the session, which a client cannot infer from the
 * stored mode alone.
 */
export type LifecycleModeSwitchResult = {
  provider: LLMProvider;
  sessionId: string;
  mode: HostMode;
  /** Whether the stored preference moved; false when it already read `mode`. */
  changed: boolean;
  /** The reason the previous host was closed with, or null when none was serving. */
  closedHostReason: HostCloseReason | null;
};

