/**
 * The shared-instance REST route definitions (GOAL-067 / MU-12).
 *
 * The MU-04 inventory and the real Express routers drifted into two hand-written
 * path tables: `/api/providers` and `/api/reply-suggestions` served routes the
 * inventory never named, so the gate refused them as UNCLASSIFIED before it could
 * even answer 401. This file is the ONE declared table for the migrated mounts.
 *
 * A `RouteDefinition` carries the operation it authorizes. `route-registry.ts`
 * resolves a real `method + path` against these definitions, `rest-inventory.ts`
 * compiles the SAME definitions into the runtime matcher, and
 * `tests/shared-instance-route-coverage.test.ts` walks the real `router.stack` of
 * every migrated mount and reds when the tree holds a route no definition names.
 * One table, three readers — a route cannot be added to a migrated router without
 * a definition, and a definition cannot relabel a contract operation.
 *
 * Unmigrated mounts stay in `PENDING_ROUTE_DEFINITIONS`: each row states why that
 * mount is frozen and which phase-2 task clears it. The coverage criterion checks
 * every row carries both fields; clearing the list is phase 2's job, not this
 * task's.
 */

import type { OperationClass, Surface } from './contract.js';
import { resolveOperation } from './contract.js';

/** The guard a matched request receives before its handler runs. */
export type RouteGuard = 'public' | 'authorize';

/** One declared route: the operation the gate authorizes is part of the route. */
export type RouteDefinition = {
  readonly mount: string;
  readonly method: string;
  readonly path: string;
  readonly operation: string | null;
  readonly guard: RouteGuard;
};

/** The row shape `rest-inventory.ts` compiles; operation class/surface come from the catalog. */
export type RestRouteRow = [
  mount: string,
  method: string,
  pattern: string,
  operationClass: OperationClass,
  operation: string | null,
  guard?: RouteGuard,
  surface?: Surface,
];

/** A protected route: the gate must authorize it against the named operation. */
export function protectedRoute(
  mount: string,
  method: string,
  path: string,
  operation: string,
): RouteDefinition {
  return { mount, method, path, operation, guard: 'authorize' };
}

/** A public route: its own transport proves identity, so the gate hands it over untouched. */
export function publicRoute(mount: string, method: string, path: string): RouteDefinition {
  return { mount, method, path, operation: null, guard: 'public' };
}

/**
 * The provider mount's full route table (`/api/providers`). Root session routes
 * (`/sessions/...`) and provider-scoped routes (`/:provider/...`) are both named
 * because both are real; a literal path precedes the parameterized sibling so a
 * resolve never lets `/sessions/:sessionId` swallow `/sessions/recent`.
 */
const PROVIDER_ROUTES: readonly RouteDefinition[] = [
  protectedRoute('/api/providers', 'GET', '/:provider/auth/status', 'metadata.read'),
  protectedRoute('/api/providers', 'GET', '/:provider/models', 'metadata.read'),
  protectedRoute('/api/providers', 'POST', '/:provider/models', 'providers.manage'),
  protectedRoute('/api/providers', 'POST', '/:provider/models/:recordId/duplicate', 'providers.manage'),
  protectedRoute('/api/providers', 'PATCH', '/:provider/models/:recordId', 'providers.manage'),
  protectedRoute('/api/providers', 'DELETE', '/:provider/models/:recordId', 'providers.manage'),
  protectedRoute('/api/providers', 'GET', '/:provider/sessions/:sessionId/active-model', 'sessions.detail'),
  protectedRoute('/api/providers', 'POST', '/:provider/sessions/:sessionId/active-model', 'sessions.update'),
  protectedRoute('/api/providers', 'POST', '/:provider/sessions/:sessionId/active-effort', 'sessions.update'),
  protectedRoute('/api/providers', 'POST', '/:provider/sessions/:sessionId/permission-mode-repair', 'sessions.update'),
  protectedRoute('/api/providers', 'PUT', '/:provider/sessions/:sessionId/lifecycle-mode', 'sessions.update'),
  protectedRoute('/api/providers', 'POST', '/:provider/sessions/:sessionId/service-profile', 'sessions.update'),
  protectedRoute('/api/providers', 'GET', '/:provider/approvals', 'sessions.detail'),
  protectedRoute('/api/providers', 'POST', '/:provider/approvals/:requestId/decision', 'approvals.decide.rest'),
  protectedRoute('/api/providers', 'GET', '/:provider/skills', 'metadata.read'),
  protectedRoute('/api/providers', 'POST', '/:provider/skills', 'providers.manage'),
  protectedRoute('/api/providers', 'DELETE', '/:provider/skills/:directoryName', 'providers.manage'),
  protectedRoute('/api/providers', 'GET', '/:provider/commands', 'metadata.read'),
  protectedRoute('/api/providers', 'GET', '/:provider/mcp/servers', 'metadata.read'),
  protectedRoute('/api/providers', 'POST', '/:provider/mcp/servers', 'providers.manage'),
  protectedRoute('/api/providers', 'DELETE', '/:provider/mcp/servers/:name', 'providers.manage'),
  protectedRoute('/api/providers', 'POST', '/mcp/servers/global', 'providers.manage'),
  protectedRoute('/api/providers', 'GET', '/capabilities', 'metadata.read'),
  protectedRoute('/api/providers', 'GET', '/:provider/capabilities', 'metadata.read'),
  protectedRoute('/api/providers', 'POST', '/sessions', 'sessions.create'),
  protectedRoute('/api/providers', 'POST', '/sessions/selection', 'sessions.create'),
  protectedRoute('/api/providers', 'POST', '/sessions/bulk', 'sessions.create'),
  protectedRoute('/api/providers', 'GET', '/sessions/running', 'sessions.list'),
  protectedRoute('/api/providers', 'GET', '/sessions/recent', 'sessions.list'),
  protectedRoute('/api/providers', 'GET', '/sessions/archived', 'sessions.list'),
  protectedRoute('/api/providers', 'GET', '/sessions/:sessionId/provider-id', 'sessions.detail'),
  protectedRoute('/api/providers', 'GET', '/sessions/:sessionId/token-usage', 'metadata.read'),
  protectedRoute('/api/providers', 'GET', '/sessions/:sessionId', 'sessions.detail'),
  protectedRoute('/api/providers', 'DELETE', '/sessions/:sessionId', 'sessions.delete'),
  protectedRoute('/api/providers', 'POST', '/sessions/:sessionId/restore', 'sessions.update'),
  protectedRoute('/api/providers', 'POST', '/sessions/:sessionId/fork', 'sessions.create'),
  protectedRoute('/api/providers', 'PUT', '/sessions/:sessionId', 'sessions.update'),
  protectedRoute('/api/providers', 'GET', '/sessions/:sessionId/messages', 'transcripts.read'),
  protectedRoute('/api/providers', 'GET', '/sessions/:sessionId/outline', 'transcripts.read'),
  protectedRoute('/api/providers', 'GET', '/search/sessions', 'sessions.list'),
];

/** The reply-suggestions mount: status is Reader-readable, the rest need message/settings rights. */
const REPLY_SUGGESTIONS_ROUTES: readonly RouteDefinition[] = [
  protectedRoute('/api/reply-suggestions', 'GET', '/status', 'metadata.read'),
  protectedRoute('/api/reply-suggestions', 'POST', '/', 'replySuggestions.suggest'),
  protectedRoute('/api/reply-suggestions', 'POST', '/draft-rewrite', 'replySuggestions.rewrite'),
  protectedRoute('/api/reply-suggestions', 'POST', '/events', 'replySuggestions.event'),
  protectedRoute('/api/reply-suggestions', 'PUT', '/debug-log', 'settings.manage'),
];

/** The migrated mounts' complete, declared route table. */
export const MIGRATED_ROUTE_DEFINITIONS: readonly RouteDefinition[] = Object.freeze([
  ...PROVIDER_ROUTES,
  ...REPLY_SUGGESTIONS_ROUTES,
]);

/** A mount this task deliberately froze; phase 2 clears the list one mount at a time. */
export type PendingRouteDefinition = {
  readonly mount: string;
  readonly reason: string;
  readonly followUp: string;
};

/**
 * Mounts not migrated in this task. Each row names why it stays on the MU-04 row
 * table and the phase-2 task that will move it onto `RouteDefinition`s. The
 * coverage criterion asserts both fields are non-empty, so "pending" can never
 * mean "forgotten".
 */
export const PENDING_ROUTE_DEFINITIONS: readonly PendingRouteDefinition[] = Object.freeze([
  { mount: '/api/settings', reason: 'settings writes are Owner policy not yet split per verb', followUp: 'phase 2: define settings RouteDefinitions and keep writes Owner-only' },
  { mount: '/api/observation', reason: 'observation wall reads need a shared transcript reader seam', followUp: 'phase 2: classify observation reads and writes' },
  { mount: '/api/cockpit/cards', reason: 'cards mix read projection and one confirmation write', followUp: 'phase 2: split the card read from the confirmation write' },
  { mount: '/api/assets', reason: 'asset reads are history but uploads are not', followUp: 'phase 2: define the upload verbs explicitly' },
  { mount: '/api/git', reason: 'git reads are project reads; mutating verbs are undecided', followUp: 'phase 2: classify each git verb' },
  { mount: '/api/architecture', reason: 'derived graph reads await a stable operation name', followUp: 'phase 2: map graph reads to projects.detail' },
  { mount: '/api/user', reason: 'user profile reads and writes share one mount', followUp: 'phase 2: split the profile write' },
  { mount: '/api/notices', reason: 'notice dismissal is a write without an operation', followUp: 'phase 2: name the dismissal operation' },
  { mount: '/api/system', reason: 'system reads are metadata; no writes are declared', followUp: 'phase 2: define the system write surface' },
  { mount: '/api/oauth', reason: 'consent API stays default-denied until its flows are audited', followUp: 'phase 2: audit the OAuth consent flows' },
  { mount: '/api/diagnostics', reason: 'operator diagnostics reads await a role decision', followUp: 'phase 2: classify diagnostics reads' },
  { mount: '/api/maintenance/projects', reason: 'census and jobs mutate files on one mount', followUp: 'phase 2: split census from the jobs' },
  { mount: '/api/plugins', reason: 'plugin install mutates the host', followUp: 'phase 2: name the plugin management operations' },
  { mount: '/api/worktrees', reason: 'worktree lifecycle verbs are not yet named', followUp: 'phase 2: classify worktree verbs' },
  { mount: '/api/taskmaster', reason: 'taskmaster reads and writes share one mount', followUp: 'phase 2: classify taskmaster reads and writes' },
  { mount: '/api/voice', reason: 'voice settings and assets need an Owner policy', followUp: 'phase 2: split the voice settings write' },
  { mount: '/api/voice-realtime', reason: 'diagnosis reads and maintenance writes are mixed', followUp: 'phase 2: split diagnosis from maintenance' },
  { mount: '/api/browser-use', reason: 'browser control is a privileged surface', followUp: 'phase 2: define the browser control operation' },
  { mount: '/api/browser-use-mcp', reason: 'local token bridge is not a shared role surface', followUp: 'phase 2: confirm the bridge stays out of role policy' },
  { mount: '/api/remote-access', reason: 'connector lifecycle needs a session-write operation', followUp: 'phase 2: classify the connector verbs' },
  { mount: '/api/scheduled-messages', reason: 'scheduling writes are message writes', followUp: 'phase 2: map scheduled sends to message.write' },
  { mount: '/api/session-hosts', reason: 'host lifecycle mirrors session lifecycle', followUp: 'phase 2: map host verbs to session operations' },
  { mount: '/api/liaison', reason: 'liaison sends messages across initiatives', followUp: 'phase 2: classify liaison delivery' },
  { mount: '/api/debug-agent', reason: 'debug tools are a privileged operator surface', followUp: 'phase 2: give debug tools an Owner operation' },
  { mount: '/api/notifications', reason: 'notifications reads await a metadata decision', followUp: 'phase 2: classify notification reads' },
]);

/**
 * Compiles `MIGRATED_ROUTE_DEFINITIONS` into the row tuples `rest-inventory.ts`
 * consumes. The operation class and surface are read from the ONE contract
 * catalog, so a definition cannot declare a class the gate would reject.
 *
 * @throws when a definition names an operation the contract does not declare —
 *         fail closed at module load rather than ship an unclassified route.
 */
export function toRestRouteRows(
  definitions: readonly RouteDefinition[],
): RestRouteRow[] {
  return definitions.map((definition): RestRouteRow => {
    if (definition.operation === null) {
      throw new Error(`route ${definition.method} ${definition.mount}${definition.path} has no operation`);
    }
    const operation = resolveOperation(definition.operation);
    if (operation === null) {
      throw new Error(`route ${definition.method} ${definition.mount}${definition.path} names undeclared operation ${definition.operation}`);
    }
    return [
      definition.mount,
      definition.method,
      definition.path,
      operation.operationClass,
      definition.operation,
      definition.guard,
      operation.surface,
    ];
  });
}
