/**
 * Sessions subpackage barrel — the session-scoped services and projections:
 * the app-session facade, the filesystem watcher that indexes provider
 * transcripts, conversation search, and the session synchronizer/coalescer.
 * It also re-exports the `/cost` view derivation and the UI's
 * last-opened-session pointer. The history-load cache the Claude provider
 * reads lives in the `runtime/` sink (both this package and `list/claude`
 * import it), so it is re-exported from there rather than owned here.
 *
 * Dependency direction: `sessions/` may import `server/shared/**`,
 * `modules/database`, and the sibling `runtime/` leaf, plus the package root's
 * `provider-capabilities.service`. It never imports the package root's runtime
 * service or `modules/providers` (the composition root), and the package root
 * no longer imports this directory: `provider-runtime.service` reads the
 * `runtime/provider-session-id` leaf instead of the sessions facade, so the
 * directory graph stays acyclic (AC-394).
 */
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

export { sessionsService } from './sessions.service.js';
export type { LifecycleModeSwitchResult } from './sessions.service.js';

export { sessionSynchronizerService, synchronizeDshOwnerSessions } from './session-synchronizer.service.js';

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
