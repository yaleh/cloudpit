/**
 * AC (MU-04, GOAL-067 / AC-533): the shared-instance REST authorization gate.
 *
 * A real Express app over a real temp database mounts the shipped production wiring
 * (`mountSharedInstanceRestGate`), which installs the shared-instance identity
 * router and the one REST gate ahead of representative handlers for the real
 * route shapes. The criterion pins:
 *
 *   · the inventory covers every `/api` mount in `server/http-routes-wiring.ts`,
 *     every row carries a contract operation class, and a synthetic new mount is
 *     reported as uninventoried (the default-deny ratchet);
 *   · Reader browses the whitelist (projects, sessions, transcripts, live output,
 *     metadata) and is refused 403 on project/session/message/file/settings/plugin
 *     writes WITHOUT reaching the handler;
 *   · Writer keeps project/session/message operations while account management
 *     stays Owner-only (Writer/Reader get 403 from the account routes);
 *   · an unclassified route is refused 403 for every role and the refusal body
 *     carries no path or internal reason;
 *   · single-user mode mounts nothing, so its REST behavior is unchanged.
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';

process.env.NODE_ENV = 'test';
process.env.SHARED_INSTANCE = '1';
// The multi-user composition requires an explicit session secret (no JWT fallback).
process.env.SHARED_INSTANCE_SESSION_SECRET = 'shared-instance-rest-criterion-secret';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-rest-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'rest.db');

const { closeConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { AppError } = await import('@/shared/utils.js');
const {
  SHARED_INSTANCE_SESSION_SECRET_MISSING,
  createSharedInstanceServices,
  mountSharedInstanceRestGate,
  resolveSharedInstanceSessionSecret,
} = await import('../shared-instance-rest-wiring.js');
const { REST_ROUTE_RULES, findUninventoriedMounts, matchRestRoute } = await import('../shared-instance/rest-inventory.js');
const { resolveOperation } = await import('../shared-instance/contract.js');
const { authorize } = await import('../shared-instance/gate.js');

const counters: Record<string, number> = {};
function counter(name: string): number {
  counters[name] ??= 0;
  return counters[name];
}

const app = express();
app.use(express.json());

const wires = mountSharedInstanceRestGate(app);
assert.ok(wires !== null, 'shared-instance mode must install the REST surface');

/** Mounts a handler AFTER the gate, so reaching it proves the decision allowed. */
function mountRoute(method: 'get' | 'post' | 'put' | 'delete' | 'patch', route: string, name: string): void {
  const register = app[method] as unknown as (
    path: string,
    handler: (request: ExpressRequest, response: ExpressResponse) => void,
  ) => void;
  register.call(app, route, (_request, response) => {
    counters[name] = counter(name) + 1;
    response.json({ success: true, handler: name });
  });
}

const READER_GETS: readonly [string, string][] = [
  ['/api/projects', 'projects-list'],
  ['/api/projects/archived', 'projects-archived'],
  ['/api/projects/p1/sessions', 'project-sessions'],
  ['/api/projects/p1/taskmaster', 'project-detail'],
  ['/api/providers/sessions/recent', 'sessions-recent'],
  ['/api/providers/sessions/s1/messages', 'transcripts-read'],
  ['/api/providers/sessions/s1', 'session-detail'],
  ['/api/sessions/s1/activity', 'realtime-activity'],
  ['/api/settings/features', 'metadata-features'],
  ['/api/system/info', 'metadata-system'],
  ['/api/commands', 'metadata-commands'],
  ['/api/user', 'metadata-user'],
  ['/api/assets/a.png', 'transcript-asset'],
  ['/api/git/status', 'project-git-status'],
  ['/api/quay/fleet-summary', 'quay-fleet-summary'],
  ['/api/quay/initiatives', 'quay-initiatives'],
  ['/api/quay/p1/status', 'quay-status'],
  ['/api/quay/p1/snapshot', 'quay-snapshot'],
  ['/api/quay/p1/lanes', 'quay-lanes'],
  ['/api/quay/p1/session-task-chain', 'quay-session-task-chain'],
  ['/api/quay/p1/session-mentions', 'quay-session-mentions'],
  ['/api/quay/p1/interface-session', 'quay-interface-session'],
  ['/api/session-hosts', 'session-hosts-list'],
  ['/api/session-hosts/probe', 'session-hosts-show'],
  // The active shared-instance UI reads the incident named (plugin list, TaskMaster
  // status, browser-use settings, voice config/health, scheduled messages, drafts).
  ['/api/plugins', 'plugins-list'],
  ['/api/taskmaster/installation-status', 'taskmaster-installation-status'],
  ['/api/voice/config', 'voice-config'],
  ['/api/voice/runtime-config', 'voice-runtime-config'],
  ['/api/voice/health', 'voice-health'],
  ['/api/scheduled-messages', 'scheduled-messages-list'],
  ['/api/user/drafts', 'user-drafts-read'],
  // gap-shared-instance-app-ui-rest-parity: the residual app-UI browse reads.
  ['/api/worktrees', 'app-worktrees-list'],
  ['/api/observation/wall', 'app-observation-wall'],
  ['/api/architecture/refresh/status', 'app-architecture-refresh-status'],
  ['/api/plugins/probe/manifest', 'app-plugin-manifest'],
  ['/api/plugins/probe/assets/icon.svg', 'app-plugin-asset'],
  ['/api/browser-use/status', 'app-browser-use-status'],
  ['/api/browser-use/sessions', 'app-browser-use-sessions'],
];
for (const [route, name] of READER_GETS) mountRoute('get', route, name);

const WRITES: readonly [('post' | 'put' | 'delete'), string, string][] = [
  ['post', '/api/projects/create-project', 'project-create'],
  ['delete', '/api/projects/p1', 'project-delete'],
  ['post', '/api/providers/sessions', 'session-create'],
  ['put', '/api/providers/sessions/s1', 'session-update'],
  ['delete', '/api/providers/sessions/s1', 'session-delete'],
  ['post', '/api/providers/sessions/s1/messages', 'message-write'],
  ['put', '/api/file-tree/projects/p1/file', 'file-write'],
  ['post', '/api/file-tree/projects/p1/files/upload', 'file-upload'],
  ['post', '/api/assets/files', 'asset-upload'],
  ['put', '/api/settings/credentials', 'settings-write'],
  ['post', '/api/plugins/install', 'plugin-write'],
  ['put', '/api/quay/p1/interface-session', 'quay-pin'],
  ['delete', '/api/quay/p1/interface-session', 'quay-unpin'],
  ['post', '/api/quay/p1/task-history-report/refresh', 'quay-report-refresh'],
  ['post', '/api/quay/initiatives/i1/decide', 'quay-initiative-decide'],
  ['post', '/api/session-hosts/probe/start', 'session-host-start'],
  ['post', '/api/session-hosts/probe/close', 'session-host-close'],
  // The two narrow per-user UI writes: a composer draft save stays Writer+; the
  // view-event batch moved to own-account state (checked in the active-UI test).
  ['put', '/api/user/drafts', 'user-drafts-save'],
];
for (const [method, route, name] of WRITES) mountRoute(method, route, name);

// gap-shared-instance-app-ui-rest-parity: the architecture reads are POSTs, and the
// cockpit/git/worktree/browser-use writes are mounted at the exact paths the shipped
// routers serve, so this task's classification is proven at the request boundary.
const APP_READ_POSTS: readonly [string, string][] = [
  ['/api/architecture/graph', 'app-architecture-graph'],
  ['/api/architecture/mentions', 'app-architecture-mentions'],
  ['/api/architecture/search', 'app-architecture-search'],
];
for (const [route, name] of APP_READ_POSTS) mountRoute('post', route, name);

const APP_WRITES: readonly [('post' | 'delete'), string, string][] = [
  ['post', '/api/architecture/refresh', 'app-architecture-refresh'],
  ['post', '/api/cockpit/cards/confirm', 'app-cockpit-confirm'],
  ['post', '/api/cockpit/cards/dismiss', 'app-cockpit-dismiss'],
  ['post', '/api/cockpit/cards/feedback/resend', 'app-cockpit-resend'],
  ['post', '/api/git/commit', 'app-git-commit'],
  ['post', '/api/git/stage', 'app-git-stage'],
  ['post', '/api/git/push', 'app-git-push'],
  ['post', '/api/worktrees/create', 'app-worktree-create'],
  ['post', '/api/worktrees/open', 'app-worktree-open'],
  ['post', '/api/worktrees/merge', 'app-worktree-merge'],
  ['post', '/api/worktrees/remove', 'app-worktree-remove'],
  ['post', '/api/browser-use/sessions/probe/stop', 'app-browser-session-stop'],
  ['delete', '/api/browser-use/sessions/probe', 'app-browser-session-delete'],
];
for (const [method, route, name] of APP_WRITES) mountRoute(method, route, name);

// Own-account observation state: every role reaches its own seen cursor and pins.
const APP_PERSONAL_WRITES: readonly [('post' | 'put' | 'delete'), string, string][] = [
  ['post', '/api/observation/view-events', 'observation-view-events'],
  ['post', '/api/observation/seen', 'app-observation-seen'],
  ['put', '/api/observation/watch/probe-uri', 'app-observation-watch'],
  ['delete', '/api/observation/watch/probe-uri', 'app-observation-watch'],
];
for (const [method, route, name] of APP_PERSONAL_WRITES) mountRoute(method, route, name);

// The residual active shared-instance UI shapes (gap-shared-instance-ui-rest-routes-
// observed-denials): the installed browser made these calls after the earlier route
// inventory pass and was refused as UNCLASSIFIED. They are mounted as stubs at the
// exact paths the shipped routers serve so the gate is exercised at the boundary.
mountRoute('delete', '/api/user/drafts', 'user-drafts-delete');
mountRoute('get', '/api/taskmaster/mcp-status', 'taskmaster-mcp-status');
mountRoute('get', '/api/taskmaster/tasks/p1', 'taskmaster-tasks');
mountRoute('get', '/api/settings/notification-preferences', 'notification-preferences-read');
mountRoute('put', '/api/settings/notification-preferences', 'notification-preferences-write');

mountRoute('post', '/api/fixture-unclassified', 'fixture-unclassified');
mountRoute('get', '/api/oauth/token-info', 'pat-self-check');

// OAuth consent and connected-app shapes (gap-shared-instance-oauth-consent-and-
// app-surfaces-inventory): mounted as stubs at the exact paths the shipped routers
// serve, so the gate's classification is proven at the request boundary.
const OAUTH_SELF_SERVICE_READS: readonly [string, string][] = [
  ['/api/oauth/authorize/context', 'oauth-consent-context'],
  ['/api/settings/oauth-tokens', 'oauth-tokens-read'],
  ['/api/settings/oauth-grants', 'oauth-grants-read'],
];
for (const [route, name] of OAUTH_SELF_SERVICE_READS) mountRoute('get', route, name);
mountRoute('post', '/api/oauth/authorize/decision', 'oauth-consent-decide');
mountRoute('delete', '/api/settings/oauth-grants/g1', 'oauth-grant-revoke');
mountRoute('get', '/api/settings/oauth-clients', 'oauth-clients-read');
mountRoute('patch', '/api/settings/oauth-clients/c1/disable', 'oauth-client-disable');
mountRoute('post', '/api/oauth/clients', 'oauth-client-create');

// The MU-12 tracer bullet: the REAL provider/reply-suggestions route shapes (mounted
// as stubs at the exact paths the routers serve), so the gate's classification is
// proven at the runtime request boundary, not only by the coverage walk.
const PROVIDER_READ_PATHS: readonly [string, string][] = [
  ['/api/providers/claude/sessions/probe/active-model', 'provider-active-model-get'],
  ['/api/providers/claude/approvals', 'provider-approvals-list'],
];
for (const [route, name] of PROVIDER_READ_PATHS) mountRoute('get', route, name);

const PROVIDER_WRITE_PATHS: readonly [('post' | 'put'), string, string][] = [
  ['post', '/api/providers/claude/sessions/probe/active-model', 'provider-active-model-post'],
  ['post', '/api/providers/claude/sessions/probe/active-effort', 'provider-active-effort'],
  ['put', '/api/providers/claude/sessions/probe/lifecycle-mode', 'provider-lifecycle-mode'],
  ['post', '/api/providers/claude/sessions/probe/service-profile', 'provider-service-profile'],
  ['post', '/api/providers/claude/approvals/probe/decision', 'provider-approval-decision'],
];
for (const [method, route, name] of PROVIDER_WRITE_PATHS) mountRoute(method, route, name);

const REPLY_SUGGESTION_PATHS: readonly [('get' | 'post' | 'put'), string, string][] = [
  ['get', '/api/reply-suggestions/status', 'reply-status'],
  ['post', '/api/reply-suggestions', 'reply-suggest'],
  ['post', '/api/reply-suggestions/draft-rewrite', 'reply-rewrite'],
  ['post', '/api/reply-suggestions/events', 'reply-event'],
  ['put', '/api/reply-suggestions/debug-log', 'reply-debug-log'],
];
for (const [method, route, name] of REPLY_SUGGESTION_PATHS) mountRoute(method, route, name);

// gap-shared-instance-settings-rest-parity: the personal, provider and Owner instance
// Settings shapes, mounted as stubs at the exact paths the shipped routers serve, so the
// role matrix is proven at the request boundary rather than only by the coverage walk.
const PERSONAL_GETS: readonly [string, string][] = [
  ['/api/settings/access-tokens', 'personal-access-tokens'],
  ['/api/settings/credentials', 'personal-credentials'],
  ['/api/settings/push/vapid-public-key', 'personal-push-key'],
  ['/api/settings/mcp-gateway', 'personal-mcp-gateway'],
  ['/api/settings/mcp-audit', 'personal-mcp-audit'],
  ['/api/user/preferences', 'personal-preferences'],
  ['/api/user/onboarding-status', 'personal-onboarding-status'],
  ['/api/user/git-config', 'personal-git-config'],
];
for (const [route, name] of PERSONAL_GETS) mountRoute('get', route, name);

const PERSONAL_WRITES: readonly [('post' | 'delete' | 'patch' | 'put'), string, string][] = [
  ['post', '/api/settings/access-tokens', 'personal-token-issue'],
  ['delete', '/api/settings/access-tokens/9', 'personal-token-revoke'],
  ['post', '/api/settings/credentials', 'personal-credential-create'],
  ['delete', '/api/settings/credentials/9', 'personal-credential-delete'],
  ['patch', '/api/settings/credentials/9/toggle', 'personal-credential-toggle'],
  ['post', '/api/settings/push/subscribe', 'personal-push-subscribe'],
  ['post', '/api/settings/push/unsubscribe', 'personal-push-unsubscribe'],
  ['patch', '/api/user/preferences', 'personal-preferences-write'],
  ['post', '/api/user/complete-onboarding', 'personal-onboarding-complete'],
  ['post', '/api/user/git-config', 'personal-git-config-write'],
];
for (const [method, route, name] of PERSONAL_WRITES) mountRoute(method, route, name);

const PROVIDER_READS: readonly [string, string][] = [
  ['/api/settings/codex/model-providers', 'provider-codex-read'],
  ['/api/settings/agy/custom-endpoint', 'provider-agy-read'],
  ['/api/settings/codebuddy/models', 'provider-surface-read'],
  ['/api/settings/agy/service-profiles', 'provider-agy-profiles-read'],
  ['/api/settings/dsh/profile', 'provider-dsh-read'],
  ['/api/settings/inference', 'provider-inference-read'],
];
for (const [route, name] of PROVIDER_READS) mountRoute('get', route, name);

const PROVIDER_WRITES: readonly [string, string][] = [
  ['/api/settings/codex/model-providers/test', 'provider-codex-test'],
  ['/api/settings/agy/custom-endpoint/test', 'provider-agy-test'],
  ['/api/settings/codebuddy/models/test', 'provider-surface-test'],
  ['/api/settings/inference/test', 'provider-inference-test'],
];
for (const [route, name] of PROVIDER_WRITES) mountRoute('post', route, name);
const PROVIDER_SAVES: readonly [string, string][] = [
  ['/api/settings/codex/model-providers', 'provider-codex-save'],
  ['/api/settings/agy/custom-endpoint', 'provider-agy-save'],
  ['/api/settings/codebuddy/models', 'provider-surface-save'],
  ['/api/settings/agy/service-profiles', 'provider-agy-profiles-save'],
  ['/api/settings/dsh/profile', 'provider-dsh-save'],
  ['/api/settings/inference', 'provider-inference-save'],
];
for (const [route, name] of PROVIDER_SAVES) mountRoute('put', route, name);

const INSTANCE_READS: readonly [string, string][] = [
  ['/api/settings/cockpit/session-start', 'instance-cockpit-read'],
  ['/api/remote-access/status', 'instance-remote-status'],
  ['/api/remote-access/config', 'instance-remote-config'],
  ['/api/diagnostics/features', 'instance-diagnostics-features'],
  ['/api/diagnostics/recent-failures', 'instance-diagnostics-failures'],
  ['/api/diagnostics/bundle', 'instance-diagnostics-bundle'],
  ['/api/diagnostics/logs/sources', 'instance-diagnostics-sources'],
  ['/api/diagnostics/logs', 'instance-diagnostics-logs'],
];
for (const [route, name] of INSTANCE_READS) mountRoute('get', route, name);
// The browser runtime settings read, mounted at the exact shipped path. The read is
// metadata for every role (app-UI parity); the PUT below stays Owner-only.
mountRoute('get', '/api/browser-use/settings', 'browser-use-settings');
// The plugin administration shapes reuse the existing `/api/plugins/install` mount; every
// other Owner surface below is mounted at its exact shipped path.
const INSTANCE_WRITES: readonly [('post' | 'put' | 'patch' | 'delete'), string, string][] = [
  ['put', '/api/settings/cockpit/session-start', 'instance-cockpit-save'],
  ['patch', '/api/settings/cockpit/session-start', 'instance-cockpit-patch'],
  ['post', '/api/remote-access/config/test', 'instance-remote-config-test'],
  ['put', '/api/remote-access/config', 'instance-remote-config-save'],
  ['post', '/api/remote-access/connect', 'instance-remote-connect'],
  ['post', '/api/remote-access/poll', 'instance-remote-poll'],
  ['post', '/api/remote-access/disconnect', 'instance-remote-disconnect'],
  ['post', '/api/system/update', 'instance-system-update'],
  ['post', '/api/system/deploy', 'instance-system-deploy'],
  ['put', '/api/browser-use/settings', 'instance-browser-settings-save'],
  ['post', '/api/browser-use/runtime/install', 'instance-browser-runtime'],
  ['post', '/api/plugins/install', 'plugin-write'],
  ['post', '/api/plugins/probe/update', 'instance-plugin-update'],
  ['put', '/api/plugins/probe/enable', 'instance-plugin-enable'],
  ['delete', '/api/plugins/probe', 'instance-plugin-uninstall'],
];
for (const [method, route, name] of INSTANCE_WRITES) mountRoute(method, route, name);
mountRoute('get', '/api/system/deploy-readiness', 'instance-deploy-readiness');
// `/api/plugins/install` is already mounted above as `plugin-write`; the plugin
// administration reads/writes below reuse it instead of registering a shadow route.

app.use((error: unknown, _request: ExpressRequest, response: ExpressResponse, _next: NextFunction) => {
  if (error instanceof AppError) {
    response.status(error.statusCode).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  response.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

const BOOTSTRAP = { userId: 'bootstrap', role: 'owner' as const, authMethod: 'session' as const };
const PASSWORD = 'shared-instance-rest-password';

async function createAccounts(): Promise<void> {
  assert.ok(wires !== null);
  for (const role of ['owner', 'writer', 'reader'] as const) {
    await wires.accounts.createAccount(BOOTSTRAP, { username: role, password: PASSWORD, role });
  }
}

function cookieFrom(response: globalThis.Response): string {
  const setCookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  const raw = setCookies[0] ?? response.headers.get('set-cookie') ?? '';
  return raw.split(';')[0];
}

type Session = { cookie: string; csrf: string; role: string };

async function login(username: string): Promise<Session> {
  const response = await fetch(`${base}/api/shared-instance/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(response.status, 200, `${username} must be able to log in`);
  const body = (await response.json()) as { role: string; csrfToken: string };
  return { cookie: cookieFrom(response), csrf: body.csrfToken, role: body.role };
}

function headers(session: Session, withCsrf: boolean): Record<string, string> {
  const result: Record<string, string> = { cookie: session.cookie };
  if (withCsrf) result['x-csrf-token'] = session.csrf;
  return result;
}

test('setup: owner, writer and reader accounts exist', async () => {
  await createAccounts();
  assert.ok(wires !== null);
  assert.equal(wires.accounts.listAccounts(BOOTSTRAP).length, 3);
});

test('inventory: every wiring mount is classified and rows agree with the contract', async () => {
  const source = await readFile(new URL('../../../http-routes-wiring.ts', import.meta.url), 'utf8');
  const mounts = [...new Set(
    [...source.matchAll(/app\.use\(\s*'(\/api(?:\/[^']*)?)'/g)].map((match) => match[1]),
  )];
  assert.ok(mounts.length >= 20, `the wiring file must expose its /api mounts, saw ${mounts.length}`);
  assert.deepEqual(findUninventoriedMounts(mounts), [], 'every /api mount must have an inventory row');

  const classes = new Set(['read', 'write', 'middleware', 'mixed', 'static']);
  for (const rule of REST_ROUTE_RULES) {
    assert.ok(classes.has(rule.operationClass), `${rule.mount} carries a declared operation class`);
    if (rule.operation === null) continue;
    const definition = resolveOperation(rule.operation);
    assert.ok(definition !== null, `${rule.mount} names a catalogued operation (${rule.operation})`);
    assert.equal(rule.operationClass, definition.operationClass, `${rule.mount} class must match the catalog`);
    assert.equal(rule.surface, definition.surface, `${rule.mount} surface must match the catalog`);
  }

  // Negative control: a newly mounted router without a row is reported, not admitted.
  assert.deepEqual(
    findUninventoriedMounts(['/api/fixture-unclassified']),
    ['/api/fixture-unclassified'],
    'an unclassified mount must be reported so the criterion reds',
  );
});

test('Reader browses the whitelist over REST', async () => {
  const reader = await login('reader');
  for (const [route, name] of READER_GETS) {
    const response = await fetch(`${base}${route}`, { headers: { cookie: reader.cookie } });
    assert.equal(response.status, 200, `Reader GET ${route} must be allowed`);
    assert.equal(((await response.json()) as { handler: string }).handler, name);
  }
  // The architecture views are POST reads: Reader must reach them when CSRF is present.
  for (const [route, name] of APP_READ_POSTS) {
    const response = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { ...headers(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, `Reader POST ${route} must be allowed as a read`);
    assert.equal(((await response.json()) as { handler: string }).handler, name);
  }
});

test('Reader writes are refused 403 before any handler runs', async () => {
  const reader = await login('reader');
  for (const [method, route, name] of [...WRITES, ...APP_WRITES]) {
    const before = counter(name);
    const response = await fetch(`${base}${route}`, { method: method.toUpperCase(), headers: headers(reader, true), body: '{}' });
    assert.equal(response.status, 403, `Reader ${method.toUpperCase()} ${route} must be refused`);
    assert.equal(counter(name), before, `${route} must not reach its handler`);
  }

  const sample = await fetch(`${base}/api/projects/create-project`, { method: 'POST', headers: headers(reader, true), body: '{}' });
  const sampleText = await sample.text();
  assert.equal(sample.status, 403);
  assert.equal((JSON.parse(sampleText) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
  assert.ok(!sampleText.includes('/api/'), 'a refusal must not echo the internal path');
});

test('Writer keeps project/session/file operations; Reader stays refused', async () => {
  const writer = await login('writer');
  const reader = await login('reader');
  const allowedWrites: [('post' | 'put' | 'delete'), string, string][] = [
    ['post', '/api/projects/create-project', 'project-create'],
    ['delete', '/api/projects/p1', 'project-delete'],
    ['post', '/api/providers/sessions', 'session-create'],
    ['put', '/api/providers/sessions/s1', 'session-update'],
    ['delete', '/api/providers/sessions/s1', 'session-delete'],
    ['put', '/api/file-tree/projects/p1/file', 'file-write'],
    ['post', '/api/assets/files', 'asset-upload'],
    ['put', '/api/quay/p1/interface-session', 'quay-pin'],
    ['delete', '/api/quay/p1/interface-session', 'quay-unpin'],
    ['post', '/api/quay/p1/task-history-report/refresh', 'quay-report-refresh'],
    // App-UI writes: the cockpit card actions, the git mutations the panel issues,
    // worktree management, the architecture refresh and browser-session control.
    ['post', '/api/architecture/refresh', 'app-architecture-refresh'],
    ['post', '/api/cockpit/cards/confirm', 'app-cockpit-confirm'],
    ['post', '/api/cockpit/cards/dismiss', 'app-cockpit-dismiss'],
    ['post', '/api/cockpit/cards/feedback/resend', 'app-cockpit-resend'],
    ['post', '/api/git/commit', 'app-git-commit'],
    ['post', '/api/git/stage', 'app-git-stage'],
    ['post', '/api/git/push', 'app-git-push'],
    ['post', '/api/worktrees/create', 'app-worktree-create'],
    ['post', '/api/worktrees/open', 'app-worktree-open'],
    ['post', '/api/worktrees/merge', 'app-worktree-merge'],
    ['post', '/api/worktrees/remove', 'app-worktree-remove'],
    ['post', '/api/browser-use/sessions/probe/stop', 'app-browser-session-stop'],
    ['delete', '/api/browser-use/sessions/probe', 'app-browser-session-delete'],
  ];
  for (const [method, route, name] of allowedWrites) {
    const writerResponse = await fetch(`${base}${route}`, { method: method.toUpperCase(), headers: headers(writer, true), body: '{}' });
    assert.equal(writerResponse.status, 200, `Writer ${method.toUpperCase()} ${route} must be allowed`);

    const afterWriter = counter(name);
    const readerResponse = await fetch(`${base}${route}`, { method: method.toUpperCase(), headers: headers(reader, true), body: '{}' });
    assert.equal(readerResponse.status, 403, `Reader ${method.toUpperCase()} ${route} must stay refused`);
    assert.equal(counter(name), afterWriter, 'only the Writer request may reach the handler');
  }

  // Message writes travel over WS (MU-05); the same gate already decides them.
  const writerPrincipal = { userId: '2', role: 'writer' as const, authMethod: 'token' as const };
  const readerPrincipal = { userId: '3', role: 'reader' as const, authMethod: 'token' as const };
  for (const operation of ['messages.send', 'messages.edit', 'messages.stop']) {
    assert.equal(authorize(writerPrincipal, { operation, operationClass: 'write' }).allowed, true, `Writer keeps ${operation}`);
    assert.equal(authorize(readerPrincipal, { operation, operationClass: 'write' }).allowed, false, `Reader loses ${operation}`);
  }
});

test('a write without CSRF is refused before the handler', async () => {
  const writer = await login('writer');
  const before = counter('project-create');
  const response = await fetch(`${base}/api/projects/create-project`, {
    method: 'POST',
    headers: { cookie: writer.cookie, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(response.status, 403);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_CSRF_INVALID');
  assert.equal(counter('project-create'), before);
});

test('account management is Owner-only', async () => {
  const owner = await login('owner');
  const writer = await login('writer');
  const reader = await login('reader');

  const writerAttempt = await fetch(`${base}/api/shared-instance/accounts`, {
    method: 'POST',
    headers: { ...headers(writer, true), 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'writer-made', password: 'writer-made-password', role: 'reader' }),
  });
  assert.equal(writerAttempt.status, 403, 'Writer must not create accounts');
  assert.equal(((await writerAttempt.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');

  const readerList = await fetch(`${base}/api/shared-instance/accounts`, { headers: { cookie: reader.cookie } });
  assert.equal(readerList.status, 403, 'Reader must not list accounts');

  const ownerAttempt = await fetch(`${base}/api/shared-instance/accounts`, {
    method: 'POST',
    headers: { ...headers(owner, true), 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner-made', password: 'owner-made-password', role: 'reader' }),
  });
  assert.equal(ownerAttempt.status, 201, 'Owner may create accounts');
});

test('AC1 negative control: the composed OAuth row module is what classifies the consent shapes', () => {
  // Every named shape resolves through the row module.
  for (const [method, route, operation] of [
    ['GET', '/api/oauth/authorize/context', 'mcp.consent.read'],
    ['POST', '/api/oauth/authorize/decision', 'mcp.consent.decide'],
    ['GET', '/api/settings/oauth-tokens', 'mcp.grants.read'],
    ['GET', '/api/settings/oauth-grants', 'mcp.grants.read'],
    ['DELETE', '/api/settings/oauth-grants/g1', 'mcp.grants.revoke'],
    ['GET', '/api/settings/oauth-clients', 'settings.manage'],
    ['PATCH', '/api/settings/oauth-clients/c1/disable', 'settings.manage'],
    ['POST', '/api/oauth/clients', 'settings.manage'],
  ] as const) {
    assert.equal(matchRestRoute(method, route)?.operation, operation, `${method} ${route} comes from the row module`);
  }
  // Dropping the rows leaves each shape UNCLASSIFIED at the operation level: the
  // mount fallback matches but names no operation, which the gate denies.
  const withoutOauthRows = REST_ROUTE_RULES.filter((rule) => rule.mount !== '/api/oauth/authorize');
  assert.equal(
    matchRestRoute('GET', '/api/oauth/authorize/context', withoutOauthRows)?.operation ?? null,
    null,
    'without the row module the consent context has no classified operation',
  );
  const withoutSettingsRows = REST_ROUTE_RULES.filter(
    (rule) => rule.mount !== '/api/settings' || rule.operation !== 'mcp.grants.read',
  );
  assert.equal(
    matchRestRoute('GET', '/api/settings/oauth-grants', withoutSettingsRows)?.operation ?? null,
    null,
    'without the grant rows an own-account grant read is unclassified',
  );
});

test('the PAT self-check stays public; OAuth consent is authenticated self-service, not public', async () => {
  const selfCheck = await fetch(`${base}/api/oauth/token-info`);
  assert.equal(selfCheck.status, 200, 'the token self-check verifies its own bearer credential');

  const query = '?client_id=c1&redirect_uri=https%3A%2F%2Fexample.test%2Fcb&response_type=code';
  // Classified ⇒ an unauthenticated request asks for identity instead of being
  // refused as an unclassified mount.
  const anonymous = await fetch(`${base}/api/oauth/authorize/context${query}`);
  assert.equal(anonymous.status, 401, 'the consent context is not a public surface');
  assert.equal(
    ((await anonymous.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_UNAUTHENTICATED',
  );

  const owner = await login('owner');
  const unlisted = await fetch(`${base}/api/oauth/authorize/context`, {
    method: 'POST',
    headers: headers(owner, true),
  });
  assert.equal(unlisted.status, 403, 'an unlisted method on a classified path is still refused');
  assert.equal(
    ((await unlisted.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
    'the mount is not widened wholesale',
  );
});

test('OAuth consent/grant shapes are least-privilege: self-service for every role, clients Owner-only', async () => {
  const query = '?client_id=c1&redirect_uri=https%3A%2F%2Fexample.test%2Fcb&response_type=code';
  // Each row names a catalogued operation whose class and surface agree with the
  // contract: no row relabels an administrative write as a read.
  for (const [method, route, operation] of [
    ['GET', '/api/oauth/authorize/context', 'mcp.consent.read'],
    ['POST', '/api/oauth/authorize/decision', 'mcp.consent.decide'],
    ['GET', '/api/settings/oauth-tokens', 'mcp.grants.read'],
    ['GET', '/api/settings/oauth-grants', 'mcp.grants.read'],
    ['DELETE', '/api/settings/oauth-grants/g1', 'mcp.grants.revoke'],
    ['GET', '/api/settings/oauth-clients', 'settings.manage'],
    ['PATCH', '/api/settings/oauth-clients/c1/disable', 'settings.manage'],
    ['POST', '/api/oauth/clients', 'settings.manage'],
  ] as const) {
    const rule = matchRestRoute(method, route);
    assert.ok(rule !== null, `${method} ${route} must have an inventory row`);
    assert.equal(rule.operation, operation, `${method} ${route} must name ${operation}`);
    const definition = resolveOperation(operation);
    assert.ok(definition !== null, `${operation} must be catalogued`);
    assert.equal(rule.operationClass, definition.operationClass, `${method} ${route} class must agree`);
    assert.equal(rule.surface, definition.surface, `${method} ${route} surface must agree`);
  }
  assert.equal(resolveOperation('mcp.consent.decide')?.capability, 'mcp.authorize');
  assert.equal(resolveOperation('mcp.grants.revoke')?.capability, 'mcp.authorize');
  assert.equal(resolveOperation('settings.manage')?.capability, 'account.manage');

  const owner = await login('owner');
  const writer = await login('writer');
  const reader = await login('reader');

  // Self-service: every role reaches the consent context/decision and its OWN grants.
  for (const session of [owner, writer, reader]) {
    for (const [route, name, withQuery] of [
      ['/api/oauth/authorize/context', 'oauth-consent-context', true],
      ['/api/settings/oauth-tokens', 'oauth-tokens-read', false],
      ['/api/settings/oauth-grants', 'oauth-grants-read', false],
    ] as const) {
      const response = await fetch(`${base}${route}${withQuery ? query : ''}`, { headers: { cookie: session.cookie } });
      assert.equal(response.status, 200, `${session.role} GET ${route} must reach its handler`);
      assert.equal(((await response.json()) as { handler: string }).handler, name);
    }
    for (const [method, route, name] of [
      ['POST', '/api/oauth/authorize/decision', 'oauth-consent-decide'],
      ['DELETE', '/api/settings/oauth-grants/g1', 'oauth-grant-revoke'],
    ] as const) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headers(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${session.role} ${method} ${route} must be self-service`);
      assert.equal(counter(name), before + 1, `${method} ${route} must reach its handler for a ${session.role}`);
    }
  }

  // Client administration stays Owner-only: Writer and Reader are 403 FORBIDDEN,
  // not UNCLASSIFIED, and never reach the handler.
  for (const [method, route, name] of [
    ['GET', '/api/settings/oauth-clients', 'oauth-clients-read'],
    ['PATCH', '/api/settings/oauth-clients/c1/disable', 'oauth-client-disable'],
    ['POST', '/api/oauth/clients', 'oauth-client-create'],
  ] as const) {
    for (const session of [writer, reader]) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, {
        method,
        headers: headers(session, method !== 'GET'),
        body: method === 'GET' ? undefined : '{}',
      });
      assert.equal(response.status, 403, `${session.role} ${method} ${route} must be refused`);
      assert.equal(
        ((await response.json()) as { error: { code: string } }).error.code,
        'SHARED_INSTANCE_FORBIDDEN',
        `${method} ${route} must be a capability denial`,
      );
      assert.equal(counter(name), before, `${method} ${route} must not reach its handler for a ${session.role}`);
    }
    const allowed = await fetch(`${base}${route}`, {
      method,
      headers: headers(owner, method !== 'GET'),
      body: method === 'GET' ? undefined : '{}',
    });
    assert.equal(allowed.status, 200, `Owner ${method} ${route} must be allowed`);
    assert.equal(((await allowed.json()) as { handler: string }).handler, name);
  }

  // Adjacent method/path shapes stay UNCLASSIFIED — the rows classify the named
  // shapes only, never the whole mount.
  for (const [method, route] of [
    ['PUT', '/api/settings/oauth-grants'],
    ['DELETE', '/api/settings/oauth-clients'],
    ['GET', '/api/oauth/clients'],
  ] as const) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(owner, true), 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });
    assert.equal(response.status, 403, `${method} ${route} must stay refused even for the Owner`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
      `${method} ${route} must reach its mount's default-deny row`,
    );
  }
});

test('an unclassified route is refused for every role and leaks no path', async () => {
  const owner = await login('owner');
  const before = counter('fixture-unclassified');
  const response = await fetch(`${base}/api/fixture-unclassified`, {
    method: 'POST',
    headers: { ...headers(owner, true), 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(response.status, 403);
  assert.equal(counter('fixture-unclassified'), before, 'the unclassified handler must never run');

  const text = await response.text();
  const body = JSON.parse(text) as { success: boolean; error: { code: string; message: string } };
  assert.deepEqual(Object.keys(body).sort(), ['error', 'success']);
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message']);
  assert.equal(body.error.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  assert.ok(!text.includes('/api/'), 'the refusal must not echo the request path');
  assert.ok(!text.includes('reader-not-whitelisted'), 'the refusal must not expose the internal reason');

  const unauthenticated = await fetch(`${base}/api/fixture-unclassified`, { method: 'POST' });
  assert.equal(unauthenticated.status, 403, 'an unauthenticated unclassified request is still refused');

  // The quay mount is classified per route, not widened wholesale: a quay shape with no row
  // still falls through to that mount's default-deny row.
  const quayUnknown = await fetch(`${base}/api/quay/p1/unknown-shape`, { headers: { cookie: owner.cookie } });
  assert.equal(quayUnknown.status, 403, 'an unnamed quay route stays refused even for the Owner');
  assert.equal(
    ((await quayUnknown.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
  );
});

test('a classified route without a Principal is refused 401', async () => {
  const response = await fetch(`${base}/api/projects`);
  assert.equal(response.status, 401);
});

test('session-hosts is classified per route: 401 when unauthenticated instead of 403 UNCLASSIFIED', async () => {
  // Before the rows existed the gate refused these as UNCLASSIFIED before it ever
  // looked for identity. Now every named shape reaches authentication, so a request
  // with no credential is a 401 — the same answer any other classified read gives.
  const cases: readonly [('get' | 'post'), string][] = [
    ['get', '/api/session-hosts?scope=active'],
    ['get', '/api/session-hosts/probe'],
    ['post', '/api/session-hosts/probe/start'],
    ['post', '/api/session-hosts/probe/close'],
  ];
  for (const [method, route] of cases) {
    const response = await fetch(`${base}${route}`, { method: method.toUpperCase() });
    assert.equal(response.status, 401, `${method.toUpperCase()} ${route} must ask for identity, not be unclassified`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_UNAUTHENTICATED',
      `${route} must answer the missing-identity code`,
    );
  }
});

test('session-hosts is not widened: an unnamed shape on the mount stays UNCLASSIFIED', async () => {
  const owner = await login('owner');
  const before = counter('session-hosts-list');

  const response = await fetch(`${base}/api/session-hosts/probe`, {
    method: 'DELETE',
    headers: headers(owner, true),
  });
  assert.equal(response.status, 403, 'DELETE has no row and must reach the mount default-deny');
  assert.equal(
    ((await response.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
    'the tail row must still refuse, so the mount is classified per route not opened wholesale',
  );

  const unauthenticated = await fetch(`${base}/api/session-hosts/probe`, { method: 'PATCH' });
  assert.equal(unauthenticated.status, 403, 'the tail deny runs before authentication');
  assert.equal(
    ((await unauthenticated.json()) as { error: { code: string } }).error.code,
    'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
  );
  assert.equal(counter('session-hosts-list'), before, 'the listing handler must not run for an unnamed shape');
});

test('active shared-instance UI routes are classified per shape with least-privilege operations', async () => {
  const owner = await login('owner');
  const writer = await login('writer');
  const reader = await login('reader');

  // Every active UI shape resolves to a catalogued operation whose class and surface
  // agree with the contract — a row cannot relabel an administrative write as a read.
  const uiShapes: readonly [string, string][] = [
    ['GET', '/api/plugins'],
    ['GET', '/api/taskmaster/installation-status'],
    ['GET', '/api/browser-use/settings'],
    ['GET', '/api/voice/config'],
    ['GET', '/api/voice/runtime-config'],
    ['GET', '/api/voice/health'],
    ['GET', '/api/scheduled-messages'],
    ['GET', '/api/user/drafts'],
    ['PUT', '/api/user/drafts'],
    ['POST', '/api/observation/view-events'],
    // gap-shared-instance-app-ui-rest-parity shapes.
    ['GET', '/api/worktrees'],
    ['GET', '/api/observation/wall'],
    ['POST', '/api/observation/seen'],
    ['POST', '/api/architecture/graph'],
    ['GET', '/api/architecture/refresh/status'],
    ['POST', '/api/cockpit/cards/dismiss'],
    ['POST', '/api/git/commit'],
    ['POST', '/api/worktrees/create'],
    ['GET', '/api/plugins/probe/manifest'],
    ['GET', '/api/plugins/probe/assets/icon.svg'],
    ['GET', '/api/browser-use/status'],
    ['GET', '/api/browser-use/sessions'],
  ];
  for (const [method, route] of uiShapes) {
    const rule = matchRestRoute(method, route);
    assert.ok(rule !== null, `${method} ${route} must have an inventory row`);
    assert.notEqual(rule.operation, null, `${method} ${route} must name an operation`);
    const definition = resolveOperation(rule.operation);
    assert.ok(definition !== null, `${method} ${route} names a catalogued operation`);
    assert.equal(rule.operationClass, definition.operationClass, `${method} ${route} class must match the catalog`);
    assert.equal(rule.surface, definition.surface, `${method} ${route} surface must match the catalog`);
  }

  // Least privilege: browsing reads consume `metadata.read`/`project.read`; the caller's
  // own draft keeps `message.write`, while the view-event batch and the observation
  // seen/watch writes are own-account state (`personal.manage`) reachable by every role.
  for (const route of [
    '/api/plugins',
    '/api/taskmaster/installation-status',
    '/api/voice/config',
    '/api/voice/runtime-config',
    '/api/voice/health',
    '/api/scheduled-messages',
    '/api/user/drafts',
    '/api/observation/wall',
    '/api/architecture/refresh/status',
    '/api/plugins/probe/manifest',
    '/api/plugins/probe/assets/icon.svg',
    '/api/browser-use/status',
    '/api/browser-use/sessions',
  ]) {
    assert.equal(matchRestRoute('GET', route)?.operation, 'metadata.read', `GET ${route} must be a metadata read`);
  }
  assert.equal(resolveOperation('metadata.read')?.capability, 'metadata.read');
  // The worktrees list is project detail.
  assert.equal(matchRestRoute('GET', '/api/worktrees')?.operation, 'projects.detail');
  // The browser-use settings read was re-decided as metadata by this task: its app-UI
  // row is composed before the earlier settings row, so the former Owner-only read now
  // answers to the browse capability.
  assert.equal(matchRestRoute('GET', '/api/browser-use/settings')?.operation, 'metadata.read');
  // The architecture reads are POSTs but carry the browse read capability.
  for (const route of ['/api/architecture/graph', '/api/architecture/mentions', '/api/architecture/search']) {
    assert.equal(matchRestRoute('POST', route)?.operation, 'projects.detail', `POST ${route} must be a project read`);
    assert.equal(matchRestRoute('POST', route)?.operationClass, 'read', `POST ${route} must be read-class`);
  }
  assert.equal(matchRestRoute('PUT', '/api/user/drafts')?.operation, 'drafts.write');
  assert.equal(resolveOperation('drafts.write')?.capability, 'message.write');
  assert.equal(matchRestRoute('POST', '/api/observation/view-events')?.operation, 'viewEvents.record');
  assert.equal(resolveOperation('viewEvents.record')?.capability, 'personal.manage');
  for (const [method, route, operation] of [
    ['POST', '/api/observation/seen', 'personal.observation.seen'],
    ['PUT', '/api/observation/watch/probe-uri', 'personal.observation.watch'],
    ['DELETE', '/api/observation/watch/probe-uri', 'personal.observation.watch'],
  ] as const) {
    assert.equal(matchRestRoute(method, route)?.operation, operation, `${method} ${route} must be own-account state`);
    assert.equal(resolveOperation(operation)?.capability, 'personal.manage');
  }

  // Request-boundary arm: the draft save stays Writer+; the own view-event batch and the
  // observation seen/watch are reached by EVERY role.
  for (const [method, route, name] of [['PUT', '/api/user/drafts', 'user-drafts-save']] as const) {
    for (const session of [writer, owner]) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headers(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${session.role} ${method} ${route} must be allowed`);
      assert.equal(counter(name), before + 1, `${route} must reach its handler for a ${session.role}`);
    }

    const before = counter(name);
    const refused = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(refused.status, 403, `Reader ${method} ${route} must be refused`);
    assert.equal(
      ((await refused.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_FORBIDDEN',
      `${route} must be a role denial, not an unclassified route`,
    );
    assert.equal(counter(name), before, `${route} must not reach its handler for a Reader`);
  }
  for (const [method, route, name] of [
    ['POST', '/api/observation/view-events', 'observation-view-events'],
    ['POST', '/api/observation/seen', 'app-observation-seen'],
    ['PUT', '/api/observation/watch/probe-uri', 'app-observation-watch'],
    ['DELETE', '/api/observation/watch/probe-uri', 'app-observation-watch'],
  ] as const) {
    for (const session of [writer, owner, reader]) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headers(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${session.role} ${method} ${route} must be self-service`);
      assert.equal(counter(name), before + 1, `${method} ${route} must reach its handler for a ${session.role}`);
    }
  }

  for (const [route, name] of [
    ['/api/plugins', 'plugins-list'],
    ['/api/taskmaster/installation-status', 'taskmaster-installation-status'],
    ['/api/voice/config', 'voice-config'],
    ['/api/voice/runtime-config', 'voice-runtime-config'],
    ['/api/voice/health', 'voice-health'],
    ['/api/scheduled-messages', 'scheduled-messages-list'],
    ['/api/user/drafts', 'user-drafts-read'],
    ['/api/worktrees', 'app-worktrees-list'],
    ['/api/observation/wall', 'app-observation-wall'],
    ['/api/architecture/refresh/status', 'app-architecture-refresh-status'],
    ['/api/plugins/probe/manifest', 'app-plugin-manifest'],
    ['/api/plugins/probe/assets/icon.svg', 'app-plugin-asset'],
    ['/api/browser-use/status', 'app-browser-use-status'],
    ['/api/browser-use/sessions', 'app-browser-use-sessions'],
    ['/api/browser-use/settings', 'browser-use-settings'],
  ] as const) {
    for (const session of [writer, owner, reader]) {
      const response = await fetch(`${base}${route}`, { headers: { cookie: session.cookie } });
      assert.equal(response.status, 200, `${session.role} GET ${route} must be browsable`);
      assert.equal(((await response.json()) as { handler: string }).handler, name);
    }
  }
});

test('active UI mounts are not widened: an unlisted method/path stays UNCLASSIFIED and the catch-all survives', async () => {
  const owner = await login('owner');
  const unlisted: readonly [string, string][] = [
    ['GET', '/api/plugins/unknown-shape'],
    ['POST', '/api/plugins'],
    ['GET', '/api/taskmaster/unknown-shape'],
    ['POST', '/api/taskmaster/installation-status'],
    ['PATCH', '/api/browser-use/settings'],
    ['GET', '/api/voice/unknown-shape'],
    ['POST', '/api/scheduled-messages'],
    ['POST', '/api/user/drafts'],
    ['GET', '/api/observation/view-events'],
  ];
  for (const [method, route] of unlisted) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(owner, true), 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });
    assert.equal(response.status, 403, `${method} ${route} must stay refused even for the Owner`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
      `${method} ${route} must reach its mount's default-deny row`,
    );
  }

  // The default-deny tail row stays in every touched mount, so classification is per
  // shape and never a wholesale allow.
  for (const mount of [
    '/api/plugins',
    '/api/taskmaster',
    '/api/browser-use',
    '/api/voice',
    '/api/scheduled-messages',
    '/api/user',
    '/api/observation',
  ]) {
    assert.ok(
      REST_ROUTE_RULES.some(
        (rule) =>
          rule.mount === mount &&
          rule.method === '*' &&
          rule.guard === 'authorize' &&
          rule.operation === null &&
          rule.pattern.test('/any-unlisted-shape'),
      ),
      `${mount} must keep its default-deny catch-all row`,
    );
  }
});

test('residual observed UI routes are classified per shape with least-privilege operations', async () => {
  // The installed UI's own `[shared-instance] route-unclassified` log named these calls.
  // Each must resolve to a catalogued operation whose capability is the narrow
  // one the request actually needs — never a mount-wide allow.
  const shapes: readonly [string, string, string, string][] = [
    ['DELETE', '/api/user/drafts', 'drafts.write', 'message.write'],
    ['GET', '/api/taskmaster/mcp-status', 'metadata.read', 'metadata.read'],
    ['GET', '/api/taskmaster/tasks/p1', 'projects.detail', 'project.read'],
    ['GET', '/api/settings/notification-preferences', 'metadata.read', 'metadata.read'],
    // gap-shared-instance-settings-rest-parity: the caller's own Settings → Notifications
    // switches are personal self-service for every role, not a Writer operation.
    ['PUT', '/api/settings/notification-preferences', 'notificationPreferences.write', 'personal.manage'],
    // The 2026-12-21 composer attachment report: uploading a file before the first
    // send is a Writer message operation, not a transcript read and not a route the
    // inventory leaves unclassified.
    ['POST', '/api/assets/files', 'attachments.upload', 'message.write'],
  ];
  for (const [method, route, operation, capability] of shapes) {
    const rule = matchRestRoute(method, route);
    assert.ok(rule !== null, `${method} ${route} must have an inventory row`);
    assert.equal(rule.operation, operation, `${method} ${route} must name ${operation}`);
    const definition = resolveOperation(operation);
    assert.ok(definition !== null, `${operation} must be catalogued`);
    assert.equal(definition.capability, capability, `${operation} must consume ${capability}`);
    assert.equal(rule.operationClass, definition.operationClass, `${method} ${route} class must agree with the catalog`);
    assert.equal(rule.surface, definition.surface, `${method} ${route} surface must agree with the catalog`);
  }
  // The draft delete is the caller's own message state; the notification save is
  // own-account personal state. Neither is ever a project/session/admin write.
  assert.equal(resolveOperation('drafts.write')?.capability, 'message.write');
  assert.equal(resolveOperation('notificationPreferences.write')?.capability, 'personal.manage');
  for (const operation of ['drafts.write', 'notificationPreferences.write']) {
    assert.equal(resolveOperation(operation)?.surface, 'rest');
  }

  const owner = await login('owner');
  const writer = await login('writer');
  const reader = await login('reader');

  // Authorized callers reach the handler: the browse reads are open to every role,
  // and each per-user write reaches its handler for Writer and Owner.
  for (const [route, name] of [
    ['/api/taskmaster/mcp-status', 'taskmaster-mcp-status'],
    ['/api/taskmaster/tasks/p1', 'taskmaster-tasks'],
    ['/api/settings/notification-preferences', 'notification-preferences-read'],
  ] as const) {
    for (const session of [reader, writer, owner]) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, { headers: { cookie: session.cookie } });
      assert.equal(response.status, 200, `${session.role} GET ${route} must be allowed`);
      assert.equal(((await response.json()) as { handler: string }).handler, name);
      assert.equal(counter(name), before + 1, `${route} must reach its handler for a ${session.role}`);
    }
  }

  for (const [method, route, name] of [
    ['DELETE', '/api/user/drafts', 'user-drafts-delete'],
  ] as const) {
    for (const session of [writer, owner]) {
      const before = counter(name);
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { ...headers(session, true), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200, `${session.role} ${method} ${route} must be allowed`);
      assert.equal(counter(name), before + 1, `${route} must reach its handler for a ${session.role}`);
    }

    const before = counter(name);
    const refused = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(refused.status, 403, `Reader ${method} ${route} must be refused`);
    assert.equal(
      ((await refused.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_FORBIDDEN',
      `${method} ${route} must be a capability denial, not an unclassified route`,
    );
    assert.equal(counter(name), before, `Reader ${method} ${route} must not reach its handler`);
  }

  // The caller's own notification-preference save is personal self-service: every role
  // reaches its handler (gap-shared-instance-settings-rest-parity).
  for (const session of [reader, writer, owner]) {
    const before = counter('notification-preferences-write');
    const response = await fetch(`${base}/api/settings/notification-preferences`, {
      method: 'PUT',
      headers: { ...headers(session, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, `${session.role} PUT notification preferences must be self-service`);
    assert.equal(counter('notification-preferences-write'), before + 1);
  }
  // Per-user data isolation is exercised against the REAL Settings/User routers and
  // SQLite stores in e2e/shared-instance-ui-rest-residuals.spec.ts: two Writer sessions
  // cannot read or mutate each other's drafts or notification preferences.
});

test('residual UI mounts are not widened: an adjacent shape stays UNCLASSIFIED', async () => {
  const owner = await login('owner');
  // Adjacent method/path shapes under each touched mount still reach its default-deny
  // row, so the new rows classify the observed shapes only — never the whole mount.
  const unlisted: readonly [string, string][] = [
    ['PATCH', '/api/user/drafts'],
    ['DELETE', '/api/user/unknown-shape'],
    ['GET', '/api/taskmaster/tasks'],
    ['POST', '/api/taskmaster/mcp-status'],
    ['PATCH', '/api/settings/notification-preferences'],
    ['GET', '/api/settings/notification-preferences/extra'],
    ['DELETE', '/api/settings/notification-preferences'],
  ];
  for (const [method, route] of unlisted) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(owner, true), 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });
    assert.equal(response.status, 403, `${method} ${route} must stay refused even for the Owner`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
      `${method} ${route} must reach the mount's default-deny row`,
    );
  }

  for (const mount of ['/api/user', '/api/taskmaster', '/api/settings']) {
    assert.ok(
      REST_ROUTE_RULES.some(
        (rule) =>
          rule.mount === mount &&
          rule.method === '*' &&
          rule.guard === 'authorize' &&
          rule.operation === null &&
          rule.pattern.test('/any-unlisted-shape'),
      ),
      `${mount} must keep its default-deny catch-all row`,
    );
  }
});

test('single-user mode mounts no gate', async () => {
  const previous = process.env.SHARED_INSTANCE;
  process.env.SHARED_INSTANCE = '0';
  try {
    const plain = express();
    plain.use(express.json());
    assert.equal(mountSharedInstanceRestGate(plain), null, 'single-user mode must not build the shared surface');

    let calls = 0;
    plain.post('/api/projects/create-project', (_request, response) => {
      calls += 1;
      response.json({ success: true });
    });
    const listener = plain.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = (listener.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/projects/create-project`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 200, 'the single-user path must behave exactly as before');
    assert.equal(calls, 1);
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  }
});

test('the legacy /api/auth credential routes are a public handover and answer 404 when unmounted', async () => {
  // ADR-008 §5: in multi-user mode `auth.module.ts` mounts only `/status`, and the
  // legacy credential routes are absent. The gate must NOT turn that absence into a
  // 403 (which would confirm the path exists): `/api/auth` is a public handover, so an
  // unmounted route reaches the app and is a plain 404.
  for (const route of ['/api/auth/register', '/api/auth/login', '/api/auth/refresh']) {
    const method = 'POST';
    assert.equal(matchRestRoute(method, route)?.guard, 'public', `${route} must stay a public handover`);
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(response.status, 404, `${route} must be 404 in multi-user (the legacy router is not mounted)`);
  }
});

test('the shared session secret is explicit: a missing or whitespace-only value refuses to compose, naming both preconditions', () => {
  const previous = process.env.SHARED_INSTANCE_SESSION_SECRET;
  try {
    assert.equal(
      resolveSharedInstanceSessionSecret(),
      'shared-instance-rest-criterion-secret',
      'the configured secret is returned verbatim',
    );

    const assertRefusal = (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.equal(
        (error as { code?: string }).code,
        SHARED_INSTANCE_SESSION_SECRET_MISSING,
        'the refusal carries the stable code',
      );
      assert.ok(message.includes(SHARED_INSTANCE_SESSION_SECRET_MISSING), `message names the code: ${message}`);
      assert.match(message, /openssl rand -hex 32/, 'the refusal must give the generation hint');
      assert.ok(
        message.includes('node scripts/shared-instance/provision-accounts.mjs'),
        'the refusal must name the Owner-provisioning command too',
      );
      return true;
    };

    delete process.env.SHARED_INSTANCE_SESSION_SECRET;
    assert.throws(() => createSharedInstanceServices(), assertRefusal, 'a missing secret must fail closed');

    process.env.SHARED_INSTANCE_SESSION_SECRET = '   ';
    assert.throws(() => createSharedInstanceServices(), assertRefusal, 'a whitespace-only secret must fail closed');
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE_SESSION_SECRET;
    else process.env.SHARED_INSTANCE_SESSION_SECRET = previous;
  }
});

// ── MU-12: the provider and reply-suggestions tracer bullets at the request boundary ──
const ALL_PROVIDER_PATHS: readonly [string, string][] = [
  ...PROVIDER_READ_PATHS.map(([route]) => ['GET', route] as [string, string]),
  ...PROVIDER_WRITE_PATHS.map(([method, route]) => [method.toUpperCase(), route] as [string, string]),
];
const ALL_REPLY_PATHS: readonly [string, string][] = REPLY_SUGGESTION_PATHS.map(
  ([method, route]) => [method.toUpperCase(), route] as [string, string],
);

test('MU-12: migrated provider/reply-suggestions routes answer 401 UNAUTHENTICATED, never 403 UNCLASSIFIED', async () => {
  for (const [method, route] of [...ALL_PROVIDER_PATHS, ...ALL_REPLY_PATHS]) {
    const response = await fetch(`${base}${route}`, { method });
    assert.equal(response.status, 401, `${method} ${route} must be 401 for an unauthenticated caller`);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'SHARED_INSTANCE_UNAUTHENTICATED', `${method} ${route} must authenticate before classifying`);
    assert.notEqual(body.error.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  }
});

test('MU-12: Writer keeps provider writes; Reader gets 403 SHARED_INSTANCE_FORBIDDEN on them, 200 on the reads', async () => {
  const writer = await login('writer');
  const reader = await login('reader');

  for (const [method, route, name] of PROVIDER_WRITE_PATHS) {
    const writerResponse = await fetch(`${base}${route}`, {
      method: method.toUpperCase(),
      headers: { ...headers(writer, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(writerResponse.status, 200, `Writer ${method.toUpperCase()} ${route} must be allowed`);
    assert.equal(((await writerResponse.json()) as { handler: string }).handler, name);

    const before = counter(name);
    const readerResponse = await fetch(`${base}${route}`, {
      method: method.toUpperCase(),
      headers: { ...headers(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(readerResponse.status, 403, `Reader ${method.toUpperCase()} ${route} must be refused`);
    assert.equal(((await readerResponse.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
    assert.equal(counter(name), before, 'a Reader write must not reach its handler');
  }

  for (const [route, name] of PROVIDER_READ_PATHS) {
    const response = await fetch(`${base}${route}`, { headers: { cookie: reader.cookie } });
    assert.equal(response.status, 200, `Reader GET ${route} is on the browse whitelist`);
    assert.equal(((await response.json()) as { handler: string }).handler, name);
  }
});

test('MU-12: reply-suggestions chips/Polish/events are Writer/Reader matrixed; status is Reader-readable', async () => {
  const writer = await login('writer');
  const reader = await login('reader');
  const owner = await login('owner');

  for (const [method, route, name] of REPLY_SUGGESTION_PATHS) {
    if (name === 'reply-status') {
      for (const session of [writer, reader, owner]) {
        const response = await fetch(`${base}${route}`, { headers: { cookie: session.cookie } });
        assert.equal(response.status, 200, `GET ${route} must be readable by ${session.role}`);
        assert.equal(((await response.json()) as { handler: string }).handler, name);
      }
      continue;
    }
    if (name === 'reply-debug-log') {
      // Owner-only settings switch: Writer and Reader are refused, the Owner may set it.
      for (const session of [writer, reader]) {
        const refused = await fetch(`${base}${route}`, {
          method: method.toUpperCase(),
          headers: { ...headers(session, true), 'content-type': 'application/json' },
          body: '{"enabled":false}',
        });
        assert.equal(refused.status, 403, `${session.role} PUT ${route} must be refused`);
        assert.equal(((await refused.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
      }
      const allowed = await fetch(`${base}${route}`, {
        method: method.toUpperCase(),
        headers: { ...headers(owner, true), 'content-type': 'application/json' },
        body: '{"enabled":false}',
      });
      assert.equal(allowed.status, 200, `Owner PUT ${route} must be allowed`);
      continue;
    }
    const writerResponse = await fetch(`${base}${route}`, {
      method: method.toUpperCase(),
      headers: { ...headers(writer, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(writerResponse.status, 200, `Writer ${method.toUpperCase()} ${route} must not be refused`);
    assert.equal(((await writerResponse.json()) as { handler: string }).handler, name);

    const before = counter(name);
    const readerResponse = await fetch(`${base}${route}`, {
      method: method.toUpperCase(),
      headers: { ...headers(reader, true), 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(readerResponse.status, 403, `Reader ${method.toUpperCase()} ${route} must be refused`);
    assert.equal(((await readerResponse.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_FORBIDDEN');
    assert.equal(counter(name), before, 'a refused reply-suggestion write must not reach its handler');
  }
});

test('MU-12: an unclassified rejection emits one structured method+path line with no secret', async () => {
  const captured: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    captured.push(args.map((value) => String(value)).join(' '));
  };
  try {
    const response = await fetch(`${base}/api/fixture-unclassified`, {
      method: 'POST',
      headers: {
        cookie: 'cp_shared_session=secret-cookie-value',
        'x-csrf-token': 'secret-csrf-value',
      },
    });
    assert.equal(response.status, 403);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
  } finally {
    console.warn = original;
  }

  const lines = captured.filter((line) => line.includes('[shared-instance] route-unclassified'));
  assert.equal(lines.length, 1, `exactly one structured line, saw ${captured.length} warn lines`);
  assert.match(lines[0], /"method":"POST"/);
  assert.match(lines[0], /"path":"\/api\/fixture-unclassified"/);
  assert.match(lines[0], /"count":\d+/);
  assert.ok(!lines[0].includes('secret-cookie-value'), 'the log must not carry a cookie');
  assert.ok(!lines[0].includes('secret-csrf-value'), 'the log must not carry a CSRF token');
});

// ── gap-shared-instance-settings-rest-parity: personal / provider / instance matrix ──
const SETTINGS_MATRIX: readonly [string, string, string, string][] = [
  // [method, path, operation, capability]
  ['GET', '/api/settings/access-tokens', 'personal.tokens.list', 'personal.manage'],
  ['POST', '/api/settings/access-tokens', 'personal.tokens.issue', 'personal.manage'],
  ['DELETE', '/api/settings/access-tokens/9', 'personal.tokens.revoke', 'personal.manage'],
  ['GET', '/api/settings/credentials', 'personal.credentials.list', 'personal.manage'],
  ['POST', '/api/settings/credentials', 'personal.credentials.create', 'personal.manage'],
  ['DELETE', '/api/settings/credentials/9', 'personal.credentials.delete', 'personal.manage'],
  ['PATCH', '/api/settings/credentials/9/toggle', 'personal.credentials.toggle', 'personal.manage'],
  ['GET', '/api/settings/push/vapid-public-key', 'personal.push.key', 'personal.manage'],
  ['POST', '/api/settings/push/subscribe', 'personal.push.subscribe', 'personal.manage'],
  ['POST', '/api/settings/push/unsubscribe', 'personal.push.unsubscribe', 'personal.manage'],
  ['GET', '/api/settings/mcp-gateway', 'personal.mcpGateway.read', 'metadata.read'],
  ['GET', '/api/settings/mcp-audit', 'personal.mcpAudit.read', 'metadata.read'],
  ['GET', '/api/user/preferences', 'personal.preferences.read', 'personal.manage'],
  ['PATCH', '/api/user/preferences', 'personal.preferences.write', 'personal.manage'],
  ['GET', '/api/user/onboarding-status', 'personal.preferences.read', 'personal.manage'],
  ['POST', '/api/user/complete-onboarding', 'personal.onboarding.complete', 'personal.manage'],
  ['GET', '/api/user/git-config', 'personal.gitConfig.read', 'personal.manage'],
  ['POST', '/api/user/git-config', 'personal.gitConfig.write', 'personal.manage'],
  ['GET', '/api/settings/codex/model-providers', 'metadata.read', 'metadata.read'],
  ['POST', '/api/settings/codex/model-providers/test', 'providers.manage', 'project.write'],
  ['PUT', '/api/settings/codex/model-providers', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/agy/custom-endpoint', 'metadata.read', 'metadata.read'],
  ['POST', '/api/settings/agy/custom-endpoint/test', 'providers.manage', 'project.write'],
  ['PUT', '/api/settings/agy/custom-endpoint', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/codebuddy/models', 'metadata.read', 'metadata.read'],
  ['PUT', '/api/settings/codebuddy/models', 'providers.manage', 'project.write'],
  ['POST', '/api/settings/codebuddy/models/test', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/agy/service-profiles', 'metadata.read', 'metadata.read'],
  ['PUT', '/api/settings/agy/service-profiles', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/dsh/profile', 'metadata.read', 'metadata.read'],
  ['PUT', '/api/settings/dsh/profile', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/inference', 'metadata.read', 'metadata.read'],
  ['PUT', '/api/settings/inference', 'providers.manage', 'project.write'],
  ['POST', '/api/settings/inference/test', 'providers.manage', 'project.write'],
  ['GET', '/api/settings/cockpit/session-start', 'settings.manage', 'account.manage'],
  ['PUT', '/api/settings/cockpit/session-start', 'settings.manage', 'account.manage'],
  ['PATCH', '/api/settings/cockpit/session-start', 'settings.manage', 'account.manage'],
  ['GET', '/api/remote-access/status', 'settings.manage', 'account.manage'],
  ['GET', '/api/remote-access/config', 'settings.manage', 'account.manage'],
  ['POST', '/api/remote-access/config/test', 'settings.manage', 'account.manage'],
  ['PUT', '/api/remote-access/config', 'settings.manage', 'account.manage'],
  ['POST', '/api/remote-access/connect', 'settings.manage', 'account.manage'],
  ['POST', '/api/remote-access/poll', 'settings.manage', 'account.manage'],
  ['POST', '/api/remote-access/disconnect', 'settings.manage', 'account.manage'],
  ['GET', '/api/diagnostics/features', 'settings.manage', 'account.manage'],
  ['GET', '/api/diagnostics/recent-failures', 'settings.manage', 'account.manage'],
  ['GET', '/api/diagnostics/bundle', 'settings.manage', 'account.manage'],
  ['GET', '/api/diagnostics/logs/sources', 'settings.manage', 'account.manage'],
  ['GET', '/api/diagnostics/logs', 'settings.manage', 'account.manage'],
  ['GET', '/api/system/deploy-readiness', 'metadata.read', 'metadata.read'],
  ['POST', '/api/system/update', 'settings.manage', 'account.manage'],
  ['POST', '/api/system/deploy', 'settings.manage', 'account.manage'],
  ['POST', '/api/plugins/install', 'settings.manage', 'account.manage'],
  ['POST', '/api/plugins/probe/update', 'settings.manage', 'account.manage'],
  ['PUT', '/api/plugins/probe/enable', 'settings.manage', 'account.manage'],
  ['DELETE', '/api/plugins/probe', 'settings.manage', 'account.manage'],
  ['GET', '/api/browser-use/status', 'metadata.read', 'metadata.read'],
  // gap-shared-instance-app-ui-rest-parity re-decided the browser settings read as
  // server metadata: its row is composed ahead of the settings family's Owner row.
  ['GET', '/api/browser-use/settings', 'metadata.read', 'metadata.read'],
  ['PUT', '/api/browser-use/settings', 'settings.manage', 'account.manage'],
  ['POST', '/api/browser-use/runtime/install', 'settings.manage', 'account.manage'],
];

test('settings parity rows: every personal/provider/instance shape names its policy operation', () => {
  for (const [method, route, operation, capability] of SETTINGS_MATRIX) {
    const rule = matchRestRoute(method, route);
    assert.ok(rule !== null, `${method} ${route} must have an inventory row`);
    assert.equal(rule.operation, operation, `${method} ${route} must name ${operation}`);
    const definition = resolveOperation(operation);
    assert.ok(definition !== null, `${operation} must be catalogued`);
    assert.equal(definition.capability, capability, `${operation} must consume ${capability}`);
    assert.equal(rule.operationClass, definition.operationClass, `${method} ${route} class must match the catalog`);
    assert.equal(rule.surface, definition.surface, `${method} ${route} surface must match the catalog`);
  }
});

test('settings parity matrix: personal is self-service, provider writes are Writer+, instance is Owner-only', async () => {
  const owner = await login('owner');
  const writer = await login('writer');
  const reader = await login('reader');
  const sessions = [owner, writer, reader] as const;

  /** Drives one call and, when it must be allowed, proves the handler really ran. */
  async function callAs(session: Session, method: string, route: string, name: string, allowed: boolean) {
    const before = counter(name);
    const response = await fetch(`${base}${route}`, {
      method,
      headers: method === 'GET' ? { cookie: session.cookie } : { ...headers(session, true), 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });
    if (allowed) {
      assert.equal(response.status, 200, `${session.role} ${method} ${route} must be allowed`);
      assert.equal(counter(name), before + 1, `${method} ${route} must reach its handler for a ${session.role}`);
    } else {
      const body = (await response.json()) as { error: { code: string } };
      assert.equal(response.status, 403, `${session.role} ${method} ${route} must be refused`);
      assert.equal(body.error.code, 'SHARED_INSTANCE_FORBIDDEN', `${method} ${route} must be a capability denial`);
      assert.equal(counter(name), before, `${method} ${route} must not reach its handler for a ${session.role}`);
    }
  }

  // Personal reads and writes are self-service for EVERY role, Reader included.
  for (const [route, name] of PERSONAL_GETS) {
    for (const session of sessions) await callAs(session, 'GET', route, name, true);
  }
  for (const [method, route, name] of PERSONAL_WRITES) {
    for (const session of sessions) await callAs(session, method.toUpperCase(), route, name, true);
  }
  assert.equal(matchRestRoute('PUT', '/api/settings/notification-preferences')?.operation, 'notificationPreferences.write');

  // Provider reads are metadata for every role; saves and real probes are Writer+.
  for (const [route, name] of PROVIDER_READS) {
    for (const session of sessions) await callAs(session, 'GET', route, name, true);
  }
  for (const [method, route, name] of [
    ...PROVIDER_WRITES.map(([r, n]) => ['POST', r, n] as const),
    ...PROVIDER_SAVES.map(([r, n]) => ['PUT', r, n] as const),
  ]) {
    await callAs(writer, method, route, name, true);
    await callAs(owner, method, route, name, true);
    await callAs(reader, method, route, name, false);
  }

  // Owner instance surfaces: Owner may read/write; Writer and Reader are refused.
  for (const [route, name] of INSTANCE_READS) {
    await callAs(owner, 'GET', route, name, true);
    for (const session of [writer, reader]) await callAs(session, 'GET', route, name, false);
  }
  // The browser status/settings reads are server metadata (gap-shared-instance-app-ui-
  // rest-parity re-decided settings): every role reaches them; only the writes are Owner.
  for (const session of [owner, writer, reader]) {
    await callAs(session, 'GET', '/api/browser-use/settings', 'browser-use-settings', true);
  }
  for (const [method, route, name] of INSTANCE_WRITES) {
    await callAs(owner, method.toUpperCase(), route, name, true);
    for (const session of [writer, reader]) await callAs(session, method.toUpperCase(), route, name, false);
  }
  await callAs(owner, 'GET', '/api/system/deploy-readiness', 'instance-deploy-readiness', true);
  await callAs(owner, 'GET', '/api/browser-use/status', 'app-browser-use-status', true);
  await callAs(reader, 'GET', '/api/system/deploy-readiness', 'instance-deploy-readiness', true);
  await callAs(reader, 'GET', '/api/browser-use/status', 'app-browser-use-status', true);

  // A credential/config reading carries no secret: the stub answers only its handler id,
  // and neither the response nor the denial reflects the cookie or CSRF token.
  for (const [route, name] of [
    ['/api/settings/credentials', 'personal-credentials'],
    ['/api/remote-access/config', 'instance-remote-config'],
  ] as const) {
    const response = await fetch(`${base}${route}`, { headers: { cookie: owner.cookie } });
    const text = await response.text();
    assert.equal((JSON.parse(text) as { handler: string }).handler, name);
    assert.ok(!text.includes(owner.cookie), `${route} must not echo the session cookie`);
    assert.ok(!text.includes(owner.csrf), `${route} must not echo the CSRF token`);
  }

  // An adjacent, unlisted shape stays UNCLASSIFIED — the rows classify named shapes only.
  for (const [method, route] of [
    ['PUT', '/api/settings/access-tokens'],
    ['DELETE', '/api/settings/push/vapid-public-key'],
    ['POST', '/api/settings/cockpit/session-start'],
    ['GET', '/api/remote-access/unknown-shape'],
    ['POST', '/api/plugins/probe/install'],
  ] as const) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...headers(owner, true), 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : '{}',
    });
    assert.equal(response.status, 403, `${method} ${route} must stay refused even for the Owner`);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      'SHARED_INSTANCE_ROUTE_UNCLASSIFIED',
      `${method} ${route} must reach its mount's default-deny row`,
    );
  }
});
