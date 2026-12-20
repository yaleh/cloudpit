/**
 * AC1 (gap-shared-instance-app-ui-rest-parity): the real app-UI router walk.
 *
 * The architecture, cockpit-card, git, worktree, observation, plugin and browser-use
 * mounts were refused as UNCLASSIFIED because no inventory row named their real
 * shapes. This criterion builds the SHIPPED router factories (fake services, real
 * `router.stack`) and walks every actual `method + path`, then resolves it through the
 * runtime matcher:
 *
 *   · `classified`     — a non-null operation that resolves in the contract catalog
 *                        with the same class and surface the row declares;
 *   · `explicit-deny`  — a named row that deliberately keeps the shape refused (the
 *                        plugin RPC proxy), not a mount-wide fallback;
 *   · `fallback`       — no named row: the mount's trailing `*` tail row. This REDS,
 *                        because the whole point is that an app-UI route has a stated
 *                        disposition rather than being silently default-denied.
 *
 * NEGATIVE CONTROL: a fixture `POST /api/architecture/fixture-unclassified` reds by
 * name; prepending one classified row for it greens the SAME walk, so the check is not
 * vacuous. Route counts per mount are recorded as diagnostics.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Router } from 'express';

import type { RestRouteRule } from '../shared-instance/rest-inventory.js';

const { createArchitectureModule } = await import('@/modules/architecture/index.js');
const { createCockpitCardsModule } = await import('@/modules/cockpit/index.js');
const { createGitModule } = await import('@/modules/git/index.js');
const { worktreesRoutes } = await import('@/modules/worktrees/index.js');
const { createObservationModule } = await import('@/modules/observation/index.js');
const { pluginsRoutes } = await import('@/modules/plugins/index.js');
// oxlint-disable-next-line boundaries/dependencies -- the browser-use barrel may not export the router (evaluating it pulls the provider graph).
const { default: browserUseRoutes } = await import('@/modules/browser-use/browser-use.routes.js');
const { REST_ROUTE_RULES, matchRestRoute } = await import('../shared-instance/rest-inventory.js');
const { resolveOperation } = await import('../shared-instance/contract.js');

type ActualRoute = { readonly method: string; readonly path: string };
type LayerLike = {
  readonly route?: { readonly path: string | string[]; readonly methods: Record<string, boolean> };
  readonly handle?: { readonly stack?: readonly LayerLike[] };
  readonly regexp?: { readonly source: string };
  readonly keys?: readonly { readonly name: string }[];
};

/** Builds the shipped routers with unused services; construction registers no request. */
function realRouters(): readonly [string, Router][] {
  const architecture = createArchitectureModule({
    resolveProjectPath: () => '/tmp',
    readSessionHistory: async () => [],
  });
  const cockpitCards = createCockpitCardsModule({ fixtureCards: false }).router;
  const git = createGitModule({ queryClaude: (async () => '') as never, queryCursor: (async () => '') as never });
  const observation = createObservationModule({});
  return [
    ['/api/architecture', architecture],
    ['/api/cockpit/cards', cockpitCards],
    ['/api/git', git],
    ['/api/worktrees', worktreesRoutes],
    ['/api/observation', observation],
    ['/api/plugins', pluginsRoutes],
    ['/api/browser-use', browserUseRoutes],
  ];
}

function joinPath(base: string, suffix: string): string {
  if (!suffix || suffix === '/') return base;
  const left = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${left}${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
}

/** Recovers a nested router mount path from its `regexp.source`, as the MU-12 walk does. */
function decodeLayerMount(layer: LayerLike): string {
  const keys = layer.keys ?? [];
  let source = String(layer.regexp?.source ?? '').replace(/^\^/, '');
  let index = 0;
  source = source.replace(/\(\?:\\\/\(\[\^\/\]\+\?\)\??\)\??/g, () => `/:${keys[index++]?.name ?? 'param'}`);
  source = source.split('\\/').join('/');
  return source.replace(/\/\?\(\?=\/\|\$\)$/, '').replace(/\/\?\$$/, '');
}

function collectRouterRoutes(router: Router, mount: string): ActualRoute[] {
  const layers = (router as unknown as { stack?: readonly LayerLike[] }).stack ?? [];
  const routes: ActualRoute[] = [];
  for (const layer of layers) {
    if (layer.route !== undefined) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const declared = Object.keys(layer.route.methods).filter((method) => method !== '_all');
      // `router.all(...)` records only `_all`; it serves every method, so the walk
      // records it once as the wildcard method the inventory can classify explicitly.
      const methods = declared.length === 0 && layer.route.methods._all === true ? ['*'] : declared;
      for (const method of methods) {
        for (const matchedPath of paths) {
          routes.push({ method: method === '*' ? '*' : method.toUpperCase(), path: joinPath(mount, matchedPath) });
        }
      }
      continue;
    }
    if (layer.handle?.stack !== undefined) {
      routes.push(...collectRouterRoutes(layer.handle as unknown as Router, joinPath(mount, decodeLayerMount(layer))));
    }
  }
  return routes;
}

const MOUNT_CATCH_ALL = /^\/.*$/;

/** `classified` | `explicit-deny` | `fallback` | `uncovered`, from the runtime matcher. */
function disposition(route: ActualRoute, rules: readonly RestRouteRule[]): string {
  const rule = matchRestRoute(route.method, route.path, rules);
  if (rule === null) return 'uncovered';
  if (rule.operation !== null) return 'classified';
  return rule.pattern.source === MOUNT_CATCH_ALL.source ? 'fallback' : 'explicit-deny';
}

function findDispositionViolations(routes: readonly ActualRoute[], rules: readonly RestRouteRule[]): string[] {
  const violations: string[] = [];
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    const kind = disposition(route, rules);
    if (kind === 'uncovered') { violations.push(`uncovered route ${key}`); continue; }
    if (kind === 'fallback') { violations.push(`unlisted route ${key} reaches its mount fallback`); continue; }
    if (kind === 'explicit-deny') continue;
    const rule = matchRestRoute(route.method, route.path, rules)!;
    const definition = resolveOperation(rule.operation);
    if (definition === null) { violations.push(`route ${key} names undeclared operation ${String(rule.operation)}`); continue; }
    if (rule.operationClass !== definition.operationClass || rule.surface !== definition.surface) {
      violations.push(`route ${key} row class/surface drift (${rule.operationClass}/${rule.surface})`);
    }
  }
  return violations;
}

const served: ActualRoute[] = realRouters().flatMap(([mount, router]) => collectRouterRoutes(router, mount));
const routeKey = (route: ActualRoute): string => `${route.method} ${route.path}`;

test('AC1: every shipped app-UI route has a classified or explicit-denied disposition', (t) => {
  const counts = new Map<string, number>();
  for (const route of served) {
    const mount = ['/api/architecture', '/api/cockpit/cards', '/api/git', '/api/worktrees', '/api/observation', '/api/plugins', '/api/browser-use']
      .filter((candidate) => route.path === candidate || route.path.startsWith(`${candidate}/`))
      .sort((left, right) => right.length - left.length)[0] ?? '(unmounted)';
    counts.set(mount, (counts.get(mount) ?? 0) + 1);
  }
  t.diagnostic(`walked routes=${served.length} per-mount=${JSON.stringify(Object.fromEntries([...counts].sort()))}`);
  assert.ok(served.length >= 55, `the walk must see every app-UI route, saw ${served.length}`);

  assert.deepEqual(findDispositionViolations(served, REST_ROUTE_RULES), []);
  const keys = new Set(served.map(routeKey));
  for (const named of [
    'POST /api/architecture/graph', 'POST /api/architecture/refresh', 'GET /api/architecture/refresh/status',
    'POST /api/cockpit/cards/confirm', 'POST /api/cockpit/cards/dismiss', 'POST /api/cockpit/cards/feedback/resend',
    'GET /api/git/status', 'POST /api/git/commit', 'POST /api/git/stage', 'POST /api/git/push', 'POST /api/git/delete-untracked',
    'GET /api/worktrees', 'POST /api/worktrees/create', 'POST /api/worktrees/open', 'POST /api/worktrees/merge', 'POST /api/worktrees/remove',
    'GET /api/observation/wall', 'POST /api/observation/seen', 'PUT /api/observation/watch/:uri', 'POST /api/observation/view-events',
    'GET /api/plugins/:name/manifest', 'GET /api/plugins/:name/assets/*', 'POST /api/plugins/:name/update',
    'GET /api/browser-use/status', 'GET /api/browser-use/sessions', 'POST /api/browser-use/runtime/install',
  ]) {
    assert.ok(keys.has(named), `the walk must discover ${named}`);
  }
});

test('AC1 negative control: an unlisted app-UI route reds by name and one row greens it', () => {
  const fixture: ActualRoute = { method: 'POST', path: '/api/architecture/fixture-unclassified' };
  const red = findDispositionViolations([...served, fixture], REST_ROUTE_RULES);
  assert.equal(red.length, 1, red.join('\n'));
  assert.match(red[0], /POST \/api\/architecture\/fixture-unclassified/);

  const fixtureRow: RestRouteRule = {
    mount: '/api/architecture', method: 'POST', pattern: /^\/fixture-unclassified\/?$/,
    operationClass: 'read', operation: 'projects.detail', surface: 'rest', guard: 'authorize',
  };
  assert.deepEqual(findDispositionViolations([...served, fixture], [fixtureRow, ...REST_ROUTE_RULES]), []);
});

test('AC1: the plugin RPC proxy is explicitly denied, not left on its mount fallback', () => {
  const path = '/api/plugins/probe/rpc/items';
  const rule = matchRestRoute('GET', path);
  assert.ok(rule !== null, `GET ${path} must have a row`);
  assert.notEqual(rule.pattern.source, MOUNT_CATCH_ALL.source, 'the rpc row must be a named row');
  assert.equal(rule.operation, null, 'the rpc proxy stays unclassified (denied for every role)');
  assert.ok(served.some((route) => route.method === '*' && route.path === '/api/plugins/:name/rpc/*'));
});
