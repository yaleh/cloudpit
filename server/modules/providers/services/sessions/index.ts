/**
 * Sessions subpackage barrel — the session-scoped services and projections:
 * the app-session facade, the filesystem watcher that indexes provider
 * transcripts, conversation search, and the session synchronizer/coalescer.
 * It also re-exports the `/cost` view derivation and the UI's
 * last-opened-session pointer. The history-load cache the Claude provider
 * reads lives in the `runtime/` sink (both this package and `list/claude`
 * import it), so it is re-exported from there rather than owned here.
 *
 * The barrel also composes the transcript source-availability contract into the
 * history read: `sessionsService.fetchHistory` is wrapped so every page it
 * serves carries `sourceAvailability` (state + identity + read errors). The
 * pinned, already-oversize `sessions.service.ts` is left alone; the wrapper is
 * composition, and the pure contract lives in the sibling leaf
 * `transcript-source-availability.ts`.
 *
 * Dependency direction: `sessions/` may import `server/shared/**`,
 * `modules/database`, and the sibling `runtime/` leaf, plus the package root's
 * `provider-capabilities.service`. It never imports the package root's runtime
 * service or `modules/providers` (the composition root), and the package root
 * no longer imports this directory: `provider-runtime.service` reads the
 * `runtime/provider-session-id` leaf instead of the sessions facade, so the
 * directory graph stays acyclic (AC-394).
 */

import { sessionsDb } from '@/modules/database/index.js';
import { readChatRunRegistryPort } from '@/shared/ports/chat-run-registry.port.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { FetchHistoryOptions } from '@/shared/types.js';

import { sessionsService as baseSessionsService } from './sessions.service.js';
import {
  probeTranscriptSourceFile,
  resolveTranscriptSourceAvailability,
  type TranscriptSourceAvailability,
  type TranscriptSourceFileProbe,
  type TranscriptSourceReadProbe,
  type SessionHistoryRead,
} from './transcript-source-availability.js';

export { buildCostView } from './cost-view.js';
export type {
  CostView,
  CostViewContext,
  CostViewReading,
  CostViewSession,
} from './cost-view.js';

export { SessionHistoryCache, sessionHistoryCache, createSessionHistoryCache, takeHistoryLoadContext } from '../runtime/session-history-cache.service.js';
export type { HistoryLoadContext } from '../runtime/session-history-cache.service.js';

export { uiLastOpenedSessionService } from './ui-last-opened-session.service.js';

export {
  TRANSCRIPT_SOURCE_STATES,
  TRANSCRIPT_SOURCE_ERROR_CATEGORIES,
  resolveTranscriptSourceAvailability,
  probeTranscriptSourceFile,
} from './transcript-source-availability.js';
export type {
  TranscriptSourceState,
  TranscriptSourceErrorCategory,
  TranscriptSourceIdentity,
  TranscriptSourceReadError,
  TranscriptSourceAvailability,
  TranscriptSourceFileProbe,
  TranscriptSourceReadProbe,
  TranscriptSourceReading,
  SessionHistoryRead,
} from './transcript-source-availability.js';

export type { LifecycleModeSwitchResult } from './sessions.service.js';

/** The chat-run registry's session-addressed liveness read, degraded to false. */
function isSessionRunning(sessionId: string): boolean {
  return readChatRunRegistryPort({
    getRun: () => undefined,
    isProcessing: () => false,
    listRunningRuns: () => [],
    getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
    getRunBootId: () => null,
  }).isProcessing?.(sessionId) ?? false;
}

/**
 * Reads the availability of one session's transcript source.
 *
 * It observes the same row and provider facet the history reader reads, and the
 * filesystem directly — it never parses the transcript itself, so it cannot
 * become a second history reader. A session with no bound provider session id,
 * a provider without the transcript capability, and a file-backed source whose
 * file is absent/unreadable each resolve to their own state, which is what stops
 * an empty page from impersonating an empty transcript.
 */
async function readTranscriptSourceAvailability(
  sessionId: string,
  read: TranscriptSourceReadProbe,
): Promise<TranscriptSourceAvailability> {
  const session = sessionsDb.getSessionById(sessionId);
  const provider = session?.provider ?? 'unknown';
  const providerSessionId = session?.provider_session_id ?? null;

  let capability: 'present' | 'missing' = 'missing';
  let fileBacked = false;
  if (session) {
    try {
      const sessions = readProviderRegistryPort().resolveProvider(provider).sessions;
      capability = sessions ? 'present' : 'missing';
      fileBacked = capability === 'present' && sessions.transcriptFileBacked === true;
    } catch {
      capability = 'missing';
    }
  }

  const transcriptPath = fileBacked ? session?.jsonl_path ?? null : null;
  const file: TranscriptSourceFileProbe = fileBacked
    ? await probeTranscriptSourceFile(transcriptPath)
    : { status: 'not-probed' };

  return resolveTranscriptSourceAvailability({
    identity: { provider, providerSessionId, transcriptPath, fileBacked },
    capability,
    file,
    read,
    running: isSessionRunning(sessionId),
  });
}

/**
 * The session facade, with the source-availability contract composed into
 * `fetchHistory`. Everything else is the same service object.
 */
export const sessionsService = {
  ...baseSessionsService,

  async fetchHistory(
    sessionId: string,
    options: Pick<FetchHistoryOptions, 'limit' | 'offset'> = {},
  ): Promise<SessionHistoryRead> {
    // The base read runs first: on a missing session it throws the same
    // SESSION_NOT_FOUND it always did, which is an identity error, not a source
    // state. Availability is read from the row and the filesystem afterward.
    const page = await baseSessionsService.fetchHistory(sessionId, options);
    const sourceAvailability = await readTranscriptSourceAvailability(sessionId, {
      status: 'ok',
      messageCount: page.total,
    });
    return { ...page, sourceAvailability };
  },
};

export { sessionSynchronizerService } from './session-synchronizer.service.js';

export { createKeyedChangeCoalescer } from './journal-change-coalescer.js';

export {
  initializeSessionsWatcher,
  startSessionsWatcherSafely,
  closeSessionsWatcher,
  registerDshOwnerSessionRoot,
  resolveProviderWatchPaths,
  ensureProviderWatchRoots,
  readActiveWatcherModes,
} from './sessions-watcher.service.js';
export type { ProviderWatchPath, WatcherMode } from './sessions-watcher.service.js';

export {
  searchConversations,
  sessionConversationsSearchService,
} from './session-conversations-search.service.js';
