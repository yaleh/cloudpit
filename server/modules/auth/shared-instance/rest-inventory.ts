/**
 * The REST route inventory for shared-instance mode (GOAL-067 / MU-04).
 *
 * Every `/api/*` mount the HTTP wiring file installs is classified here before the
 * gate may authorize it. A request that no row matches is UNCLASSIFIED, and the
 * gate refuses it — a new mount stays refused until it is named in this table.
 *
 * The rows are the single source for the runtime matcher AND for the inventory
 * criterion: the test parses `server/http-routes-wiring.ts`, asserts every mount is
 * covered, and checks each operation against the contract table so a row cannot
 * relabel a write as a read. `guard: 'public'` is limited to the identity surfaces
 * (legacy JWT auth, the PAT self-check and the shared-instance login/session
 * router) whose own middleware proves identity; every other row authorizes through
 * the ONE gate in `gate.ts`.
 */

import type { OperationClass, Surface } from './contract.js';
import { MIGRATED_ROUTE_DEFINITIONS, toRestRouteRows } from './route-definition.js';
import { REST_ROUTE_ROW_GROUPS } from './rest-inventory.groups.js';

/** The guard a matched request receives before its handler runs. */
export type RestRouteGuard = 'public' | 'authorize';

/** One classified REST request shape: mount + method + mount-relative path pattern. */
export type RestRouteRule = {
  readonly mount: string;
  readonly method: string;
  readonly pattern: RegExp;
  readonly operationClass: OperationClass;
  readonly operation: string | null;
  readonly surface: Surface;
  readonly guard: RestRouteGuard;
};

type Row = [
  mount: string, method: string, pattern: string, operationClass: OperationClass,
  operation: string | null, guard?: RestRouteGuard, surface?: Surface,
];

/** `:param` is one segment, `*` is every path, everything else is a literal. */
function toRegExp(pattern: string): RegExp {
  if (pattern === '*' || pattern === '/**') return /^\/.*$/;
  const body = pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body === '' ? '/' : body}/?$`);
}

/** Compiles the rows; the longest mount is tried first so a nested mount overrides its parent. */
function compile(rows: readonly Row[]): readonly RestRouteRule[] {
  const rules = rows.map(([mount, method, pattern, operationClass, operation, guard = 'authorize', surface = 'rest']) =>
    ({ mount, method, pattern: toRegExp(pattern), operationClass, operation, guard, surface }));
  return Object.freeze(rules.sort((left, right) => right.mount.length - left.mount.length));
}

/**
 * The complete REST inventory.
 *
 * A row's operation is the contract operation the gate authorizes; `null` is a
 * deliberately unclassified route (default deny for every role). Rows are ordered
 * specific-first inside a mount because the compiler keeps the input order for
 * equal mounts, so the trailing `*` row is the mount's default-deny fallback.
 *
 * The migrated mounts (`/api/providers`, `/api/reply-suggestions`) are NOT written
 * here by hand: their rows are compiled from `route-definition.ts`, the same table
 * the coverage criterion walks against the real routers. A route can therefore
 * never exist in one table and be missing from the other.
 */
const MIGRATED_ROUTE_ROWS = toRestRouteRows(MIGRATED_ROUTE_DEFINITIONS);

export const REST_ROUTE_RULES: readonly RestRouteRule[] = compile([
  // Identity surfaces: their own transports prove identity, so the gate never
  // authorizes them (the shared-instance router runs authenticate + requireCsrf).
  ['/api/auth', '*', '*', 'middleware', null, 'public'],
  // The PAT self-check verifies the bearer token itself. The OAuth consent JSON API
  // is NOT public: its own rows (the row groups below) keep it authenticated per shape.
  ['/api/oauth', 'GET', '/token-info', 'read', null, 'public'],
  ['/api/oauth', '*', '*', 'write', null],
  ['/api/shared-instance', '*', '*', 'middleware', null, 'public'],
  ...REST_ROUTE_ROW_GROUPS,

  // Migrated tracer-bullet mounts: rows generated from the one route-definition table.
  ...MIGRATED_ROUTE_ROWS,

  // Projects: browse routes are Reader-readable; every mutation is a Writer operation.
  ['/api/projects', 'GET', '/', 'read', 'projects.list'],
  ['/api/projects', 'GET', '/archived', 'read', 'projects.list'],
  ['/api/projects', 'GET', '/:projectId/sessions', 'read', 'sessions.list'],
  ['/api/projects', 'GET', '/:projectId/taskmaster', 'read', 'projects.detail'],
  ['/api/projects', 'GET', '/clone-progress', 'write', 'projects.create'],
  ['/api/projects', 'PUT', '/:projectId/session-filter', 'write', 'projects.update'],
  ['/api/projects', 'PUT', '/:projectId/rename', 'write', 'projects.update'],
  ['/api/projects', 'POST', '/create-project', 'write', 'projects.create'],
  ['/api/projects', 'POST', '/migrate-legacy-stars', 'write', 'projects.update'],
  ['/api/projects', 'POST', '/:projectId/session-filter/preview', 'write', 'projects.update'],
  ['/api/projects', 'POST', '/:projectId/toggle-star', 'write', 'projects.update'],
  ['/api/projects', 'POST', '/:projectId/restore', 'write', 'projects.update'],
  ['/api/projects', 'DELETE', '/:projectId', 'write', 'projects.delete'],
  ['/api/projects', '*', '*', 'write', null],

  // Cleanup center: census is a read, the jobs mutate files; neither is whitelisted.
  ['/api/maintenance/projects', '*', '*', 'write', null],

  // File tree: project-scoped reads are `projects.detail`; writes are the file surface.
  ['/api/file-tree', 'GET', '/projects/:projectId/file', 'read', 'projects.detail'],
  ['/api/file-tree', 'GET', '/projects/:projectId/files', 'read', 'projects.detail'],
  ['/api/file-tree', 'GET', '/projects/:projectId/files/content', 'read', 'projects.detail'],
  ['/api/file-tree', 'GET', '/projects/:projectId/files-index', 'read', 'projects.detail'],
  ['/api/file-tree', 'GET', '/projects/:projectId/files-search-index', 'read', 'projects.detail'],
  ['/api/file-tree', '*', '*', 'write', 'files.write', 'authorize', 'file'],

  // Transcript attachments are history; the composer's upload is a Writer write.
  ['/api/assets', 'GET', '*', 'read', 'transcripts.read'],
  ['/api/assets', 'POST', '/files', 'write', 'attachments.upload'],
  ['/api/assets', '*', '*', 'write', null],
  // Git reads are project reads; mutating git verbs remain unclassified.
  ['/api/git', 'GET', '*', 'read', 'projects.detail'],
  ['/api/git', '*', '*', 'write', null],

  // Worktrees, TaskMaster, notifications, plugins, browser bridges and connector surfaces:
  // writes stay denied; the named reads below are Reader metadata, every other shape denied.
  ['/api/worktrees', 'GET', '*', 'read', null],
  ['/api/worktrees', '*', '*', 'write', null],
  ['/api/taskmaster', 'GET', '/installation-status', 'read', 'metadata.read'],
  // The active TaskMaster panel also probes the Claude MCP configuration and loads a
  // project's `.taskmaster` task list. The probe is server metadata; the task list is
  // project-scoped data, so it authorizes as project detail rather than a wider read.
  ['/api/taskmaster', 'GET', '/mcp-status', 'read', 'metadata.read'],
  ['/api/taskmaster', 'GET', '/tasks/:projectId', 'read', 'projects.detail'],
  ['/api/taskmaster', 'GET', '*', 'read', null],
  ['/api/taskmaster', '*', '*', 'write', null],
  ['/api/notifications', '*', '*', 'read', null],
  ['/api/plugins', 'GET', '/', 'read', 'metadata.read'],
  ['/api/plugins', '*', '*', 'write', null],
  ['/api/browser-use-mcp', '*', '*', 'write', null],
  ['/api/browser-use', 'GET', '/settings', 'read', 'metadata.read'],
  ['/api/browser-use', '*', '*', 'write', null],
  ['/api/liaison', '*', '*', 'write', null],
  ['/api/scheduled-messages', 'GET', '/', 'read', 'metadata.read'],
  ['/api/scheduled-messages', '*', '*', 'write', null],
  ['/api/remote-access', '*', '*', 'write', null],
  ['/api/voice', 'GET', '/config', 'read', 'metadata.read'],
  ['/api/voice', 'GET', '/runtime-config', 'read', 'metadata.read'],
  ['/api/voice', 'GET', '/health', 'read', 'metadata.read'],
  ['/api/voice', '*', '*', 'write', null],
  ['/api/voice-realtime', '*', '*', 'write', null],
  ['/api/oauth/clients', '*', '*', 'write', null],

  // Read-only metadata the client shell needs before it can render a browse view.
  ['/api/commands', '*', '*', 'read', 'metadata.read'],
  ['/api/system', 'GET', '*', 'read', 'metadata.read'],
  ['/api/system', '*', '*', 'write', null],
  ['/api/user', 'GET', '*', 'read', 'metadata.read'],
  ['/api/user', 'PUT', '/drafts', 'write', 'drafts.write'],
  // Deleting one scope is the same capability as overwriting it: the caller's own draft.
  ['/api/user', 'DELETE', '/drafts', 'write', 'drafts.write'],
  ['/api/user', '*', '*', 'write', null],
  ['/api/notices', 'GET', '*', 'read', 'metadata.read'],
  ['/api/notices', '*', '*', 'write', null],
  ['/api/settings', 'GET', '/features', 'read', 'metadata.read'],
  // Settings → Notifications reads and writes only the caller's own per-user preferences
  // (the handler is scoped by the authenticated principal, never a client-supplied id).
  ['/api/settings', 'GET', '/notification-preferences', 'read', 'metadata.read'],
  ['/api/settings', 'PUT', '/notification-preferences', 'write', 'notificationPreferences.write'],
  ['/api/settings', '*', '*', 'write', null],
  ['/api/cockpit/cards', 'GET', '*', 'read', 'metadata.read'],
  ['/api/cockpit/cards', '*', '*', 'write', null],
  ['/api/sessions', 'GET', '*', 'read', 'metadata.read'],
  ['/api/sessions', '*', '*', 'write', null],
  ['/api/architecture', 'GET', '*', 'read', 'projects.detail'],
  ['/api/architecture', '*', '*', 'write', null],
  ['/api/reply-suggestions', '*', '*', 'write', null],
  ['/api/diagnostics', '*', '*', 'read', null],

  // Sessions and transcripts under the providers mount are generated from
  // `route-definition.ts` above; this fallback keeps every unnamed provider shape refused.
  ['/api/providers', '*', '*', 'write', null],

  // Discussions: the lane is a read-only fork, but creating one forks a session and the
  // lifecycle actions (end/continue/open/return) write its record — Writer operations.
  ['/api/discussions', 'GET', '/', 'read', 'sessions.list'],
  ['/api/discussions', 'GET', '/by-session/:sessionId', 'read', 'sessions.detail'],
  ['/api/discussions', 'POST', '/', 'write', 'sessions.create'],
  ['/api/discussions', 'POST', '/:id/end', 'write', 'sessions.update'],
  ['/api/discussions', 'POST', '/:id/continue', 'write', 'sessions.update'],
  ['/api/discussions', 'POST', '/:id/open', 'write', 'sessions.update'],
  ['/api/discussions', 'POST', '/:id/return', 'write', 'sessions.update'],
  ['/api/discussions', '*', '*', 'write', null],

  // Quay: every reading is Reader-browsable project metadata (task/goal counts, lanes,
  // session→task chain, mentions, the pinned interface conversation). The three mutation
  // verbs — pinning that conversation and starting a task-history generation — are Writer
  // operations; the trailing row keeps every unnamed quay shape refused.
  ['/api/quay', 'GET', '/fleet-summary', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/resolve', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/summary', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/last-opened-session', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/initiatives', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/initiatives/:attentionId/counter-voice', 'read', 'metadata.read'],
  ['/api/quay', 'POST', '/initiatives/:slug/decide', 'write', 'projects.update'],
  ['/api/quay', 'GET', '/:projectId/interface-session', 'read', 'metadata.read'],
  ['/api/quay', 'PUT', '/:projectId/interface-session', 'write', 'projects.update'],
  ['/api/quay', 'DELETE', '/:projectId/interface-session', 'write', 'projects.update'],
  ['/api/quay', 'GET', '/:projectId/status', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/:projectId/task-history-report', 'read', 'metadata.read'],
  ['/api/quay', 'POST', '/:projectId/task-history-report/refresh', 'write', 'projects.update'],
  ['/api/quay', 'GET', '/:projectId/task-history-report/generation', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/:projectId/snapshot', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/:projectId/session-task-chain', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/:projectId/session-mentions', 'read', 'metadata.read'],
  ['/api/quay', 'GET', '/:projectId/lanes', 'read', 'metadata.read'],
  ['/api/quay', '*', '*', 'write', null],

  // Session hosts: the listing and one-session read back the Resident marker, the
  // address-copy payload and the lifecycleMode reading, so they are Reader-browsable
  // project metadata. Starting/closing a resident host spawns or reaps a provider
  // process, so those stay Writer operations. The trailing row keeps every unnamed
  // shape on the mount refused (no widen: DELETE etc. remain UNCLASSIFIED).
  ['/api/session-hosts', 'GET', '/', 'read', 'metadata.read'],
  ['/api/session-hosts', 'GET', '/:sessionId', 'read', 'metadata.read'],
  ['/api/session-hosts', 'POST', '/:sessionId/start', 'write', 'sessions.update'],
  ['/api/session-hosts', 'POST', '/:sessionId/close', 'write', 'sessions.update'],
  ['/api/session-hosts', '*', '*', 'write', null],

  // Composition-table mounts: the view-event log is the only named write; the debug tools stay denied.
  ['/api/observation', 'POST', '/view-events', 'write', 'viewEvents.record'],
  ['/api/observation', '*', '*', 'write', null],
  ['/api/debug-agent', '*', '*', 'write', null],
]);

/** @returns the first matching rule, or null when the request is unclassified. */
export function matchRestRoute(
  method: string,
  pathname: string,
  rules: readonly RestRouteRule[] = REST_ROUTE_RULES,
): RestRouteRule | null {
  const upperMethod = method.toUpperCase();
  for (const rule of rules) {
    if (rule.method !== '*' && rule.method !== upperMethod) continue;
    if (pathname !== rule.mount && !pathname.startsWith(`${rule.mount}/`)) continue;
    const relative = pathname === rule.mount ? '/' : pathname.slice(rule.mount.length);
    if (rule.pattern.test(relative)) return rule;
  }
  return null;
}

/** @returns true when at least one row classifies `mount` (exact or as a parent). */
export function isMountInventoried(mount: string, rules: readonly RestRouteRule[] = REST_ROUTE_RULES): boolean {
  return rules.some((rule) => mount === rule.mount || mount.startsWith(`${rule.mount}/`));
}

/** @returns the mounts no row classifies; `/api` is excluded, so a newly mounted router
 * makes this non-empty — the criterion's negative control. */
export function findUninventoriedMounts(
  mounts: readonly string[],
  rules: readonly RestRouteRule[] = REST_ROUTE_RULES,
): string[] {
  return mounts.filter((mount) => mount !== '/api' && !isMountInventoried(mount, rules));
}
