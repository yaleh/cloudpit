/**
 * AC (gap-shared-instance-client-endpoint-inventory-parity): the client endpoint census.
 *
 * Parses the client endpoint map (`src/shared/api/*.ts`) with the TypeScript compiler API and
 * resolves every `/api` literal through the runtime matcher. A shape must be `public` or carry a
 * non-null operation; anything else needs a backlog entry naming its owning parity task or a
 * `hide`/`deny` disposition, and an entry reds as soon as its shape becomes classified or stops
 * being called. Negative controls: `SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=omit-oauth-consent`
 * names the missing consent row; `=stale-backlog` names a now-classified backlog shape.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import ts from 'typescript';

import { createRestGate } from '../shared-instance/rest-gate.js';
import { REST_ROUTE_RULES, matchRestRoute } from '../shared-instance/rest-inventory.js';
import type { RestRouteRule } from '../shared-instance/rest-inventory.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const CLIENT_API_DIR = path.join(REPO_ROOT, 'src/shared/api');
/** The helpers whose first argument is a request URL; fetch/authenticatedFetch read options.method. */
const REQUEST_METHODS: Readonly<Record<string, string>> = {
  get: 'GET', post: 'POST', put: 'PUT', del: 'DELETE', patch: 'PATCH', authenticatedFetch: 'GET', fetch: 'GET',
};
type ClientEndpoint = { readonly method: string; readonly path: string; readonly site: string };
type UnresolvedCallSite = { readonly site: string; readonly file: string; readonly reason: string };
/** Query dropped; `${expr}` as a whole segment is `:param`; a glued substitution is a query suffix. */
function readUrl(node: ts.Expression, constants: ReadonlyMap<string, string>): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text.split('?')[0];
  if (!ts.isTemplateExpression(node)) return null;
  let value = node.head.text;
  for (const span of node.templateSpans) {
    const constant = ts.isIdentifier(span.expression) ? constants.get(span.expression.text) : undefined;
    if (constant !== undefined) value += constant;
    else if (value === '' || value.endsWith('/')) value += ':param';
    value += span.literal.text;
  }
  return value.split('?')[0];
}

function readMethod(name: string, call: ts.CallExpression): string {
  const options = call.arguments[1];
  if ((name === 'fetch' || name === 'authenticatedFetch') && options && ts.isObjectLiteralExpression(options)) {
    for (const property of options.properties) {
      if (ts.isPropertyAssignment(property) && property.name.getText() === 'method' && ts.isStringLiteral(property.initializer)) {
        return property.initializer.text.toUpperCase();
      }
    }
  }
  return REQUEST_METHODS[name];
}

function unresolvedReason(argument: ts.Expression | undefined): string {
  if (argument && ts.isCallExpression(argument) && ts.isIdentifier(argument.expression)) return `the URL comes from the ${argument.expression.text} helper`;
  if (argument && ts.isIdentifier(argument)) return 'the transport helper takes its URL as a parameter';
  return 'the URL argument is not a literal';
}

function collectClientEndpoints(directory: string): { endpoints: ClientEndpoint[]; unresolved: UnresolvedCallSite[] } {
  const found = new Map<string, ClientEndpoint>();
  const unresolved: UnresolvedCallSite[] = [];
  const add = (method: string, url: string | null, site: string): void => {
    if (url === null || !url.startsWith('/api')) return;
    if (!found.has(`${method} ${url}`)) found.set(`${method} ${url}`, { method, path: url, site });
  };
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).sort()) {
    const full = path.join(directory, file);
    const source = ts.createSourceFile(full, readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const constants = new Map<string, string>();
    (function collect(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const value = readUrl(node.initializer, constants);
        if (value !== null) constants.set(node.name.text, value);
      }
      ts.forEachChild(node, collect);
    })(source);
    const siteOf = (node: ts.Node): string => `${path.relative(REPO_ROOT, full)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    (function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && REQUEST_METHODS[node.expression.text]) {
        const argument = node.arguments[0];
        const url = argument ? readUrl(argument, constants) : null;
        if (url === null) unresolved.push({ site: siteOf(node), file, reason: unresolvedReason(argument) });
        else add(readMethod(node.expression.text, node), url, siteOf(node));
      } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) add('GET', readUrl(node.body, constants), siteOf(node));
      else if (ts.isReturnStatement(node) && node.expression) add('GET', readUrl(node.expression, constants), siteOf(node));
      ts.forEachChild(node, visit);
    })(source);
  }
  return { endpoints: [...found.values()], unresolved };
}

const APP_UI = 'gap-shared-instance-app-ui-rest-parity';
const SETTINGS = 'gap-shared-instance-settings-rest-parity';
const APP_UI_BACKLOG = [
  'DELETE /api/browser-use/sessions/:param', 'DELETE /api/plugins/:param', 'GET /api/browser-use/sessions',
  'GET /api/browser-use/status', 'GET /api/plugins/:param/assets/:param', 'GET /api/plugins/:param/rpc/:param',
  'GET /api/worktrees', 'POST /api/architecture/graph', 'POST /api/architecture/mentions',
  'POST /api/architecture/refresh', 'POST /api/architecture/search', 'POST /api/browser-use/runtime/install',
  'POST /api/browser-use/sessions/:param/stop', 'POST /api/cockpit/cards/confirm', 'POST /api/cockpit/cards/dismiss',
  'POST /api/cockpit/cards/feedback/resend', 'POST /api/git/checkout', 'POST /api/git/commit',
  'POST /api/git/create-branch', 'POST /api/git/delete-branch', 'POST /api/git/delete-untracked',
  'POST /api/git/discard', 'POST /api/git/fetch', 'POST /api/git/generate-commit-message',
  'POST /api/git/init', 'POST /api/git/initial-commit', 'POST /api/git/publish',
  'POST /api/git/pull', 'POST /api/git/push', 'POST /api/git/revert-local-commit',
  'POST /api/git/stage', 'POST /api/git/unstage', 'POST /api/plugins/:param/update',
  'POST /api/plugins/install', 'POST /api/worktrees/create', 'POST /api/worktrees/merge',
  'POST /api/worktrees/open', 'POST /api/worktrees/remove', 'PUT /api/browser-use/settings',
  'PUT /api/plugins/:param/enable',
];
/** Unclassified client shapes owned by the settings parity task (personal, provider, Owner instance). */
const SETTINGS_BACKLOG = [
  'DELETE /api/settings/access-tokens/:param', 'DELETE /api/settings/credentials/:param', 'GET /api/diagnostics/bundle',
  'GET /api/diagnostics/features', 'GET /api/diagnostics/logs', 'GET /api/diagnostics/logs/sources',
  'GET /api/diagnostics/recent-failures', 'GET /api/settings/access-tokens', 'GET /api/settings/cockpit/session-start',
  'GET /api/settings/credentials', 'GET /api/settings/mcp-gateway', 'GET /api/settings/push/vapid-public-key',
  'PATCH /api/settings/credentials/:param/toggle', 'PATCH /api/user/preferences', 'POST /api/settings/access-tokens',
  'POST /api/settings/credentials', 'POST /api/settings/push/subscribe', 'POST /api/settings/push/unsubscribe',
  'POST /api/system/deploy', 'POST /api/system/update', 'POST /api/user/complete-onboarding',
  'POST /api/user/git-config', 'PUT /api/settings/cockpit/session-start',
];
/** Shapes no parity task claims yet: the explicit decision is to keep the mount's fallback refusal. */
const DENY_BACKLOG = [
  'DELETE /api/scheduled-messages/:param', 'DELETE /api/voice/data', 'GET /api/maintenance/projects/jobs/:param',
  'GET /api/maintenance/projects/summary', 'GET /api/providers/model-env-status', 'GET /api/taskmaster/prd/:param',
  'GET /api/taskmaster/prd/:param/:param', 'GET /api/voice-realtime/speaker-model', 'GET /api/voice/capture',
  'GET /api/voice/client-assets', 'PATCH /api/voice/data/:param', 'POST /api/assets/files',
  'POST /api/maintenance/projects/jobs', 'POST /api/maintenance/projects/jobs/:param/cancel', 'POST /api/maintenance/projects/preview',
  'POST /api/notices/:param/dismiss', 'POST /api/scheduled-messages', 'POST /api/taskmaster/prd/:param',
  'POST /api/voice-realtime/speaker-model/download', 'POST /api/voice/capture/raw', 'POST /api/voice/transcribe',
  'POST /api/voice/tts', 'PUT /api/taskmaster/update-task/:param/:param', 'PUT /api/voice/config',
];
const SHARED_INSTANCE_CLIENT_ENDPOINT_BACKLOG = [[APP_UI, APP_UI_BACKLOG], [SETTINGS, SETTINGS_BACKLOG], ['deny', DENY_BACKLOG]] as const;
/** The OAuth consent / connected-app shapes the predecessor task already classified. */
const OAUTH_SHAPES = [
  'GET /api/oauth/authorize/context', 'POST /api/oauth/authorize/decision', 'GET /api/settings/oauth-tokens',
  'GET /api/settings/oauth-grants', 'DELETE /api/settings/oauth-grants/:param', 'GET /api/settings/oauth-clients',
  'PATCH /api/settings/oauth-clients/:param/disable', 'POST /api/oauth/clients',
] as const;

type BacklogShape = { readonly method: string; readonly path: string; readonly owner: string };
function backlogEntries(): BacklogShape[] {
  return SHARED_INSTANCE_CLIENT_ENDPOINT_BACKLOG.flatMap(([owner, shapes]) => shapes.map((shape) => {
    const separator = shape.indexOf(' ');
    return { method: shape.slice(0, separator), path: shape.slice(separator + 1), owner };
  }));
}
function findClientEndpointViolations(
  endpoints: readonly ClientEndpoint[],
  rules: readonly RestRouteRule[],
  backlog: readonly BacklogShape[] = backlogEntries(),
): string[] {
  const violations: string[] = [];
  const called = new Set(endpoints.map((endpoint) => `${endpoint.method} ${endpoint.path}`));
  const owned = new Set(backlog.map((entry) => `${entry.method} ${entry.path}`));
  for (const entry of backlog) {
    const key = `${entry.method} ${entry.path}`;
    if (!/^(hide|deny|gap-[a-z0-9-]+)$/.test(entry.owner)) violations.push(`backlog entry ${key} has no owner or disposition`);
    if (!called.has(key)) violations.push(`stale backlog entry ${key} (${entry.owner}) — no client call site matches it`);
  }
  for (const endpoint of endpoints) {
    const key = `${endpoint.method} ${endpoint.path}`;
    const rule = matchRestRoute(endpoint.method, endpoint.path, rules);
    const classified = rule !== null && (rule.guard === 'public' || rule.operation !== null);
    if (!classified && !owned.has(key)) violations.push(`unclassified client endpoint ${key} at ${endpoint.site} — add a route row or a backlog entry with an owner or disposition`);
    else if (classified && owned.has(key)) violations.push(`stale backlog entry ${key} — already classified (${rule?.guard === 'public' ? 'public' : rule?.operation}); remove it from the backlog`);
  }
  return violations;
}

/** The negative-control seams: real red runs, not only the synthetic pure-function check below. */
const FIXTURE = process.env.SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE ?? '';
const STALE_BACKLOG_RULE: RestRouteRule = {
  mount: '/api/git', method: 'POST', pattern: /^\/commit\/?$/, operationClass: 'write', operation: 'projects.update', surface: 'rest', guard: 'authorize',
};
const fixtureRules: readonly RestRouteRule[] = FIXTURE === 'omit-oauth-consent'
  ? REST_ROUTE_RULES.filter((rule) => rule.mount !== '/api/oauth/authorize')
  : FIXTURE === 'stale-backlog' ? [STALE_BACKLOG_RULE, ...REST_ROUTE_RULES] : REST_ROUTE_RULES;

const { endpoints, unresolved } = collectClientEndpoints(CLIENT_API_DIR);

test('AC1: every client-called /api shape is classified or owned by the backlog', (t) => {
  t.diagnostic(`client endpoints=${endpoints.length} backlog=${backlogEntries().length} unresolved=${unresolved.length}`);
  assert.ok(endpoints.length >= 200, `expected the endpoint map to yield >= 200 unique shapes, saw ${endpoints.length}`);
  assert.deepEqual(findClientEndpointViolations(endpoints, fixtureRules), []);
  for (const shape of OAUTH_SHAPES) {
    const [method, url] = shape.split(' ');
    assert.ok(endpoints.some((endpoint) => `${endpoint.method} ${endpoint.path}` === shape), `${shape} must be a client call site`);
    const rule = matchRestRoute(method, url, fixtureRules);
    assert.ok(rule !== null && rule.operation !== null, `${shape} must resolve to a non-null operation`);
  }
});
test('AC1: dynamic call sites are listed with file:line and a reason, never silently skipped', (t) => {
  for (const site of unresolved) t.diagnostic(`${site.site} — ${site.reason}`);
  const listed = unresolved.map((site) => `${site.file} — ${site.reason}`).sort();
  assert.deepEqual(listed, [
    'clientCore.ts — the URL comes from the fileContentPath helper', 'clientCore.ts — the URL comes from the sessionMessagesUrl helper',
    'clientTail.ts — the URL comes from the pluginAssetPath helper', 'index.ts — the URL argument is not a literal',
    'index.ts — the URL comes from the voiceDirectUrl helper', 'requests.ts — the transport helper takes its URL as a parameter',
    'requests.ts — the transport helper takes its URL as a parameter', 'requests.ts — the transport helper takes its URL as a parameter',
  ].sort());
});
test('AC2/AC3 non-vacuity: the checker names a missing consent row and a stale backlog entry', () => {
  const withoutConsent = REST_ROUTE_RULES.filter((rule) => rule.mount !== '/api/oauth/authorize');
  assert.ok(findClientEndpointViolations(endpoints, withoutConsent).some((violation) => violation.includes('GET /api/oauth/authorize/context')));
  assert.ok(findClientEndpointViolations(endpoints, [STALE_BACKLOG_RULE, ...REST_ROUTE_RULES]).some((violation) => violation.includes('stale backlog entry POST /api/git/commit')));
});
type FakeResponse = { statusCode: number; body: { error?: { code?: string } }; status(code: number): FakeResponse; json(body: unknown): FakeResponse };
function makeGate(principal: unknown): RequestHandler {
  const authenticate: RequestHandler = (request: Request, _response: Response, next: NextFunction) => {
    (request as Request & { sharedInstancePrincipal?: unknown }).sharedInstancePrincipal = principal;
    next();
  };
  const requireCsrf: RequestHandler = (_request: Request, _response: Response, next: NextFunction) => next();
  return createRestGate({ auth: { authenticate, requireCsrf } });
}
/** Drives the shipped middleware with fake identity guards, returning what the caller saw. */
function driveGate(gate: RequestHandler, method: string, url: string) {
  const response: FakeResponse = {
    statusCode: 0, body: {},
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body as FakeResponse['body']; return this; },
  };
  const headers = { cookie: 'secret-cookie-value', authorization: 'Bearer secret-token-value' };
  let passed = false;
  gate({ method, originalUrl: url, headers } as unknown as Request, response as unknown as Response, () => { passed = true; });
  return { statusCode: response.statusCode, code: response.body.error?.code, passed };
}
test('AC4: a capability denial emits one structured, secret-free line per key with a bounded count', () => {
  const captured: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { captured.push(args.map(String).join(' ')); };
  try {
    const gate = makeGate({ userId: 'reader-1', role: 'reader', authMethod: 'session' });
    const first = driveGate(gate, 'POST', '/api/projects/create-project');
    assert.equal(first.statusCode, 403); assert.equal(first.code, 'SHARED_INSTANCE_FORBIDDEN');
    assert.equal(first.passed, false, 'a denied write must not reach its handler');
    const denied = () => captured.filter((line) => line.startsWith('[shared-instance] route-denied'));
    assert.equal(denied().length, 1, `exactly one structured denial line, saw ${captured.length} warn lines`);
    const payload = JSON.parse(denied()[0].slice('[shared-instance] route-denied'.length));
    assert.deepEqual(payload, { operation: 'projects.create', reason: 'reader-not-whitelisted', role: 'reader', authMethod: 'session', count: 1 });
    assert.ok(!JSON.stringify(payload).includes('secret'), 'the denial line must not carry the cookie or token');
    assert.ok(!('path' in payload), 'the denial line must not carry the request path');
    for (let attempt = 0; attempt < 19; attempt += 1) driveGate(gate, 'POST', '/api/projects/create-project');
    assert.equal(denied().length, 3, 'repeated identical denials stop after the bounded repeat count');
    assert.equal(JSON.parse(denied()[2].slice('[shared-instance] route-denied'.length)).count, 3);
    const unclassified = driveGate(gate, 'POST', '/api/fixture-unclassified');
    assert.equal(unclassified.code, 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED');
    const unclassifiedLines = captured.filter((line) => line.includes('[shared-instance] route-unclassified'));
    assert.equal(unclassifiedLines.length, 1, 'an unclassified request keeps its existing route-unclassified line');
    assert.match(unclassifiedLines[0], /"path":"\/api\/fixture-unclassified"/);
    assert.equal(denied().length, 3, 'an unclassified request is NOT a capability denial');
  } finally {
    console.warn = original;
  }
});
