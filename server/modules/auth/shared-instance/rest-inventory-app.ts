/**
 * App-UI REST rows for shared-instance mode (gap-shared-instance-app-ui-rest-parity).
 *
 * The remaining application UI surfaces were default-denied: architecture reads,
 * cockpit card actions, the git panel's writes, worktree management, the observation
 * wall/pins/seen cursor, plugin assets/manifests and the browser-use status/session
 * surface. This family classifies every shape those routers actually serve, with one
 * row per real method + path — never a mount-wide allow — so an unlisted shape still
 * falls through to its mount's default-deny row.
 *
 * The rows are composed by `rest-inventory.groups.ts` before the Settings family so
 * this task's re-decisions win where the mounts overlap (the browser-use reads are
 * `metadata.read` here). The runtime matcher and the independent security audit read
 * the same composed table, so a dropped import surfaces as missing rows.
 *
 * Policy:
 *   - BROWSE READS, every role: the architecture graph/mentions/search POSTs are reads
 *     (`projects.detail`), the refresh status, the observation wall, the worktrees list,
 *     plugin manifest/asset bytes and browser-use status/settings/sessions are
 *     `metadata.read`/`projects.detail`.
 *   - WRITER, `project.write`: architecture refresh, git's enumerated mutations and
 *     worktree create/open/merge/remove are `projects.update`; the cockpit confirm is
 *     the approval decision (`approvals.decide.rest`) and dismiss/feedback-resend are
 *     the narrow `cockpit.cards.act` (`message.write`).
 *   - PERSONAL, every role: the observation seen cursor, watch pins and the caller's own
 *     view-event batch are own-account state (`personal.manage`).
 *   - OWNER, `settings.manage`: plugin management and the browser-use settings/runtime.
 *     Browser-use session stop/delete keeps the Writer `sessions.update` capability.
 *   - DENIED: plugin RPC proxies plugin code, so every method stays explicitly refused;
 *     `/api/browser-use-mcp` is untouched; notifications has no SPA caller and stays on
 *     its mount fallback (recorded in docs/security/shared-instance.md).
 *
 * Consumers: `rest-inventory.groups.ts` (composition) and, through it, `rest-inventory.ts`
 * (the runtime matcher) and the independent security audit.
 */
import type { RestInventoryRow } from './rest-inventory-oauth.js';

/** The app-UI shapes; each precedes its mount's default-deny fallback. */
export const APP_UI_ROWS: readonly RestInventoryRow[] = [
  // Architecture: the POST reads drive the graph/mentions/search views; refresh starts
  // an analysis job and its status is polled as server metadata.
  ['/api/architecture', 'POST', '/graph', 'read', 'projects.detail'],
  ['/api/architecture', 'POST', '/mentions', 'read', 'projects.detail'],
  ['/api/architecture', 'POST', '/search', 'read', 'projects.detail'],
  ['/api/architecture', 'POST', '/refresh', 'write', 'projects.update'],
  ['/api/architecture', 'GET', '/refresh/status', 'read', 'metadata.read'],

  // Cockpit cards: confirm is a real approval decision; dismiss/resend act on the same
  // card without running an action twice, so they keep a narrow message capability.
  ['/api/cockpit/cards', 'POST', '/confirm', 'write', 'approvals.decide.rest'],
  ['/api/cockpit/cards', 'POST', '/dismiss', 'write', 'cockpit.cards.act'],
  ['/api/cockpit/cards', 'POST', '/feedback/resend', 'write', 'cockpit.cards.act'],

  // Git: every mutation the UI calls changes the project's working tree. Reads stay on
  // the mount's `GET *` projects.detail row.
  ['/api/git', 'POST', '/init', 'write', 'projects.update'],
  ['/api/git', 'POST', '/initial-commit', 'write', 'projects.update'],
  ['/api/git', 'POST', '/commit', 'write', 'projects.update'],
  ['/api/git', 'POST', '/stage', 'write', 'projects.update'],
  ['/api/git', 'POST', '/unstage', 'write', 'projects.update'],
  ['/api/git', 'POST', '/revert-local-commit', 'write', 'projects.update'],
  ['/api/git', 'POST', '/checkout', 'write', 'projects.update'],
  ['/api/git', 'POST', '/create-branch', 'write', 'projects.update'],
  ['/api/git', 'POST', '/delete-branch', 'write', 'projects.update'],
  ['/api/git', 'POST', '/generate-commit-message', 'write', 'projects.update'],
  ['/api/git', 'POST', '/fetch', 'write', 'projects.update'],
  ['/api/git', 'POST', '/pull', 'write', 'projects.update'],
  ['/api/git', 'POST', '/push', 'write', 'projects.update'],
  ['/api/git', 'POST', '/publish', 'write', 'projects.update'],
  ['/api/git', 'POST', '/discard', 'write', 'projects.update'],
  ['/api/git', 'POST', '/delete-untracked', 'write', 'projects.update'],

  // Worktrees: listing is project detail; create/open/merge/remove mutate the filesystem.
  ['/api/worktrees', 'GET', '/', 'read', 'projects.detail'],
  ['/api/worktrees', 'POST', '/create', 'write', 'projects.update'],
  ['/api/worktrees', 'POST', '/open', 'write', 'projects.update'],
  ['/api/worktrees', 'POST', '/merge', 'write', 'projects.update'],
  ['/api/worktrees', 'POST', '/remove', 'write', 'projects.update'],

  // Observation: the wall is a read; seen/watch/view-events are the caller's own state,
  // so every role reaches them through `personal.manage` (never shared session state).
  ['/api/observation', 'GET', '/wall', 'read', 'metadata.read'],
  ['/api/observation', 'POST', '/seen', 'write', 'personal.observation.seen'],
  ['/api/observation', 'PUT', '/watch/:uri', 'write', 'personal.observation.watch'],
  ['/api/observation', 'DELETE', '/watch/:uri', 'write', 'personal.observation.watch'],

  // Plugins: manifest/assets are served bytes (metadata); management is Owner. RPC
  // proxies arbitrary plugin code, so it is explicitly denied for every method.
  ['/api/plugins', 'GET', '/:name/manifest', 'read', 'metadata.read'],
  ['/api/plugins', 'GET', '/:name/assets/:asset', 'read', 'metadata.read'],
  ['/api/plugins', '*', '/:name/rpc/:method', 'write', null],

  // Browser-use: status/settings/sessions reads are metadata; settings/runtime are Owner;
  // stopping or deleting a session keeps the Writer `sessions.update` capability.
  ['/api/browser-use', 'GET', '/status', 'read', 'metadata.read'],
  ['/api/browser-use', 'GET', '/settings', 'read', 'metadata.read'],
  ['/api/browser-use', 'PUT', '/settings', 'write', 'settings.manage'],
  ['/api/browser-use', 'POST', '/runtime/install', 'write', 'settings.manage'],
  ['/api/browser-use', 'GET', '/sessions', 'read', 'metadata.read'],
  ['/api/browser-use', 'POST', '/sessions/:sessionId/stop', 'write', 'sessions.update'],
  ['/api/browser-use', 'DELETE', '/sessions/:sessionId', 'write', 'sessions.update'],
];
