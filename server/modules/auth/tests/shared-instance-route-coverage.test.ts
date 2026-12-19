/**
 * AC (GOAL-067 / MU-12): the real router-stack route-coverage criterion.
 *
 * The MU-04 inventory and the Express routers were two hand-written path tables and
 * drifted: `/api/providers` and `/api/reply-suggestions` served routes the inventory
 * never named, so the gate refused them as UNCLASSIFIED. This criterion walks the
 * REAL `router.stack` of every migrated mount — including the `/:provider/approvals`
 * sub-router and the agy `service-profile` route — and asserts each actual
 * `method + path` resolves through `route-registry.ts` to a declared operation or an
 * explicit public route, then cross-checks the SAME path against the runtime
 * `rest-inventory` matcher so the declaration and the gate cannot diverge.
 *
 * NEGATIVE CONTROL. `findRouteViolations` is a pure function; one test feeds it a
 * fixture route (`POST /api/providers/fixture/unclassified`) and asserts it is named,
 * proving the check is not vacuous. Setting `SHARED_INSTANCE_ROUTE_COVERAGE_FIXTURE=1`
 * injects that fixture into the coverage run itself: the same criterion then exits 1
 * naming the route, and exits 0 without it.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import type { Router } from 'express';

process.env.NODE_ENV = 'test';
const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-route-coverage-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'coverage.db');

const { closeConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();

const { providerRoutes } = await import('@/modules/providers/index.js');
// oxlint-disable-next-line boundaries/dependencies
const { createReplySuggestionsRoutes } = await import('@/modules/reply-suggestions/reply-suggestions.routes.js');
const { matchRestRoute } = await import('../shared-instance/rest-inventory.js');
const { resolveOperation } = await import('../shared-instance/contract.js');
const {
  MIGRATED_ROUTE_DEFINITIONS,
  PENDING_ROUTE_DEFINITIONS,
} = await import('../shared-instance/route-definition.js');
const { SHARED_INSTANCE_ROUTE_REGISTRY } = await import('../shared-instance/route-registry.js');

after(async () => {
  closeConnection();
  await rm(tempDirectory, { recursive: true, force: true });
});

type ActualRoute = { readonly method: string; readonly path: string };

/** The Express 4 Layer internals this walk reads; not part of the public typings. */
type LayerLike = {
  readonly route?: { readonly path: string | string[]; readonly methods: Record<string, boolean> };
  readonly handle?: { readonly stack?: readonly LayerLike[] };
  readonly regexp?: { readonly source: string };
  readonly keys?: readonly { readonly name: string }[];
};

function joinPath(base: string, suffix: string): string {
  if (!suffix || suffix === '/') return base;
  const left = base.endsWith('/') ? base.slice(0, -1) : base;
  const right = suffix.startsWith('/') ? suffix : `/${suffix}`;
  return `${left}${right}`;
}

/**
 * Recovers a mounted sub-router's path from its `regexp.source`. path-to-regexp
 * encodes each `:param` as `(?:\/([^/]+?))` and keeps the names in `layer.keys`,
 * so substituting the captures back to `:name` restores the literal mount path.
 */
function decodeLayerMount(layer: LayerLike): string {
  const keys = layer.keys ?? [];
  let source = String(layer.regexp?.source ?? '').replace(/^\^/, '');
  let index = 0;
  source = source.replace(/\(\?:\\\/\(\[\^\/\]\+\?\)\??\)\??/g, () => `/:${keys[index++]?.name ?? 'param'}`);
  source = source.split('\\/').join('/');
  source = source.replace(/\/\?\(\?=\/\|\$\)$/, '').replace(/\/\?\$$/, '');
  return source;
}

/** Walks a real router depth-first, including every nested `router.use` router. */
function collectRouterRoutes(router: Router, mount: string): ActualRoute[] {
  const layers = (router as unknown as { stack?: readonly LayerLike[] }).stack ?? [];
  const routes: ActualRoute[] = [];
  for (const layer of layers) {
    if (layer.route !== undefined) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const method of Object.keys(layer.route.methods)) {
        if (method === '_all') continue;
        for (const matchedPath of paths) {
          routes.push({ method: method.toUpperCase(), path: joinPath(mount, matchedPath) });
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

/** The migrated mounts, traversed from the routers production actually mounts. */
function realRoutes(): ActualRoute[] {
  return [
    ...collectRouterRoutes(providerRoutes, '/api/providers'),
    ...collectRouterRoutes(createReplySuggestionsRoutes({} as never), '/api/reply-suggestions'),
  ];
}

const routeKey = (route: ActualRoute): string => `${route.method} ${route.path}`;

/**
 * Every actual route must resolve to a declared operation (or explicit public), and
 * the declaration must agree with the runtime inventory matcher: same operation,
 * and an operation class + surface the contract catalog actually declares.
 */
function findRouteViolations(routes: readonly ActualRoute[]): string[] {
  const violations: string[] = [];
  for (const route of routes) {
    const definition = SHARED_INSTANCE_ROUTE_REGISTRY.resolve(route.method, route.path);
    if (definition === null) {
      violations.push(`unregistered route ${routeKey(route)}`);
      continue;
    }
    if (definition.guard !== 'public' && definition.operation === null) {
      violations.push(`unclassified route ${routeKey(route)}`);
      continue;
    }
    if (definition.guard === 'public') continue;

    const operation = definition.operation as string;
    const catalogued = resolveOperation(operation);
    if (catalogued === null) {
      violations.push(`route ${routeKey(route)} names undeclared operation ${operation}`);
      continue;
    }
    const rule = matchRestRoute(route.method, route.path);
    if (rule === null) {
      violations.push(`inventory has no row for ${routeKey(route)}`);
      continue;
    }
    if (rule.operation !== operation) {
      violations.push(`inventory operation ${String(rule.operation)} != declared ${operation} for ${routeKey(route)}`);
    }
    if (rule.operationClass !== catalogued.operationClass || rule.surface !== catalogued.surface) {
      violations.push(`inventory class/surface drift for ${routeKey(route)}`);
    }
  }
  return violations;
}

/** A declared route that no real router serves is stale — the other direction of drift. */
function findStaleDefinitions(routes: readonly ActualRoute[]): string[] {
  const actual = new Set(routes.map(routeKey));
  const stale: string[] = [];
  for (const definition of MIGRATED_ROUTE_DEFINITIONS) {
    const key = routeKey({ method: definition.method, path: joinPath(definition.mount, definition.path) });
    if (!actual.has(key)) stale.push(`stale definition ${key}`);
  }
  return stale;
}

const fixtureRoutes: readonly ActualRoute[] = process.env.SHARED_INSTANCE_ROUTE_COVERAGE_FIXTURE === '1'
  ? [{ method: 'POST', path: '/api/providers/fixture/unclassified' }]
  : [];
const actuallyServed = realRoutes();

test('every real provider/reply-suggestions route resolves to a declared operation', () => {
  const routes = [...actuallyServed, ...fixtureRoutes];
  const violations = findRouteViolations(routes);
  assert.deepEqual(violations, [], violations.join('\n'));
  assert.deepEqual(findStaleDefinitions(routes), [], findStaleDefinitions(routes).join('\n'));
  assert.ok(actuallyServed.length >= 45, `the walk must see every real route, saw ${actuallyServed.length}`);
  // The walk really reaches the nested sub-router and the agy route, not just the flat ones.
  const keys = new Set(actuallyServed.map(routeKey));
  for (const named of [
    'GET /api/providers/:provider/approvals',
    'POST /api/providers/:provider/approvals/:requestId/decision',
    'POST /api/providers/:provider/sessions/:sessionId/service-profile',
    'PUT /api/reply-suggestions/debug-log',
  ]) {
    assert.ok(keys.has(named), `the router walk must discover ${named}`);
  }
});

test('negative control: an undefined fixture route is reported by name', () => {
  const violations = findRouteViolations([
    ...actuallyServed,
    { method: 'POST', path: '/api/providers/fixture/unclassified' },
  ]);
  assert.equal(violations.length, 1, violations.join('\n'));
  assert.match(violations[0], /POST \/api\/providers\/fixture\/unclassified/);
});

test('PENDING_ROUTE_DEFINITIONS: each frozen mount carries a reason and a phase-2 follow-up', () => {
  assert.ok(PENDING_ROUTE_DEFINITIONS.length > 0, 'the pending list must name the mounts still on the MU-04 table');
  for (const pending of PENDING_ROUTE_DEFINITIONS) {
    assert.ok(pending.mount.startsWith('/api/'), `pending mount must be an /api mount: ${pending.mount}`);
    assert.ok(pending.reason.trim().length > 0, `${pending.mount} must state why it is frozen`);
    assert.ok(pending.followUp.trim().length > 0, `${pending.mount} must name its phase-2 follow-up`);
    assert.ok(pending.followUp.includes('phase 2'), `${pending.mount} follow-up must name phase 2`);
  }
});
