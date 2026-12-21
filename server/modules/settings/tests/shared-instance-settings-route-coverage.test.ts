/**
 * AC (gap-shared-instance-settings-rest-parity): the REAL Settings router walk.
 *
 * `shared-instance-rest.test.ts` mounts stub handlers at the paths the shipped routers
 * serve, so a row can be proven at the request boundary — but a surface the settings
 * module mounts GENERICALLY (today CodeBuddy's `models` panel, plus dsh/inference/agy)
 * has no hand-written path in that file. This criterion walks the actual router stack
 * `createSettingsRouter` builds and resolves every enumerated route through the runtime
 * matcher: every settings route must name a catalogued operation with the declared class.
 *
 * The negative control mounts a fixture surface with an unlisted `mountPath`, so a new
 * provider surface reds until an inventory row names it, and removing the fixture greens
 * again. The walk enumerates data, so it never duplicates the router's table by hand.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { matchRestRoute } from '@/modules/auth/index.js';
import { providerRegistry } from '@/modules/providers/index.js';
import type { IProviderSettingsSurface } from '@/shared/interfaces.js';

import { createSettingsRouter } from '../settings.routes.js';

type EnumeratedRoute = { readonly method: string; readonly path: string };

/** The Express-4 layer shape the walk reads (express does not export its Layer type). */
type LayerLike = {
  readonly route?: { readonly path: string; readonly methods: Readonly<Record<string, boolean>> };
  readonly regexp?: RegExp;
  readonly handle?: { readonly stack?: readonly LayerLike[] };
};

/** Express 4 stores a `use()` mount as a regexp; decode its literal prefix. */
function layerMount(layer: LayerLike): string {
  const source = layer.regexp?.source ?? '';
  const match = /^\^\\\/(.*?)\\\/\?\(\?=\\\/\|\$\)$/.exec(source);
  if (match === null) return '';
  return `/${match[1].replace(/\\\//g, '/')}`;
}

/** Enumerates `/api/settings`-relative routes from the real router stack, recursively. */
function collectRoutes(stack: readonly LayerLike[], prefix = ''): EnumeratedRoute[] {
  const found: EnumeratedRoute[] = [];
  for (const layer of stack) {
    if (layer.route !== undefined) {
      for (const method of Object.keys(layer.route.methods)) {
        const full = `${prefix}${layer.route.path}`.replace(/\/$/, '') || '/';
        found.push({ method: method.toUpperCase(), path: full });
      }
      continue;
    }
    if (layer.handle?.stack !== undefined) {
      found.push(...collectRoutes(layer.handle.stack, `${prefix}${layerMount(layer)}`));
    }
  }
  return found;
}

/** The operation policy for one enumerated settings route. */
function expectedOperations(path: string): readonly string[] {
  if (path.startsWith('/access-tokens') || path.startsWith('/credentials')
    || path.startsWith('/push/') || path.startsWith('/preferences')) return ['personal.'];
  if (path === '/mcp-gateway' || path === '/mcp-audit') return ['personal.'];
  if (path === '/command-receipts') return ['metadata.read'];
  if (path === '/notification-preferences') return ['notificationPreferences.', 'metadata.read'];
  if (path.startsWith('/cockpit/')) return ['settings.manage'];
  if (path.startsWith('/codex/') || path.startsWith('/agy/') || path.startsWith('/dsh/')
    || path.startsWith('/inference') || path.includes('/models')) return ['metadata.read', 'providers.manage'];
  if (path.startsWith('/oauth-')) return ['mcp.grants.', 'settings.manage'];
  return [];
}

/** Route shapes the walk reports as unclassified, with the real path so a row can be added. */
function unclassifiedRoutes(routes: readonly EnumeratedRoute[]): string[] {
  return routes
    .filter((route) => {
      const rule = matchRestRoute(route.method, `/api/settings${route.path}`);
      return rule === null || rule.operation === null;
    })
    .map((route) => `${route.method} /api/settings${route.path}`);
}

const service = {} as Parameters<typeof createSettingsRouter>[0];
const routerStack = (router: unknown): readonly LayerLike[] => (router as { stack: readonly LayerLike[] }).stack;
const REAL_ROUTES = collectRoutes(routerStack(createSettingsRouter(service)));

/** One fixture provider surface whose mountPath has no inventory row. */
const FIXTURE_SURFACE: IProviderSettingsSurface = {
  mountPath: 'fixture-unlisted',
  read: () => ({ version: 'fixture', value: null }),
  write: () => ({ version: 'fixture', value: null }),
};

test('AC4: every route the real settings router mounts resolves to a catalogued operation', (t) => {
  t.diagnostic(`settings routes=${REAL_ROUTES.length}`);
  assert.ok(REAL_ROUTES.length >= 30, `expected the settings router to mount >= 30 routes, saw ${REAL_ROUTES.length}`);
  assert.deepEqual(unclassifiedRoutes(REAL_ROUTES), [], 'every real settings route must name an operation');

  for (const route of REAL_ROUTES) {
    const rule = matchRestRoute(route.method, `/api/settings${route.path}`);
    assert.ok(rule !== null, `${route.method} ${route.path} must have an inventory row`);
    assert.notEqual(rule.operation, null, `${route.method} ${route.path} must name an operation`);
    const expected = expectedOperations(route.path);
    assert.ok(
      expected.length > 0,
      `${route.method} ${route.path} has no declared policy family — the walk and the policy drifted`,
    );
    assert.ok(
      expected.some((prefix) => rule.operation?.startsWith(prefix)),
      `${route.method} ${route.path} resolved to ${rule.operation}, outside ${expected.join('/')}`,
    );
  }

  // The generic provider surface is enumerated from the registry, not hard-coded here.
  const surfaceMounts = providerRegistry.listProviderSettingsSurfaces().map((surface) => surface.mountPath);
  assert.ok(surfaceMounts.length > 0, 'at least one provider settings surface is registered');
  for (const mountPath of surfaceMounts) {
    const shapes = REAL_ROUTES.filter((route) => route.path.startsWith(`/${mountPath}/`));
    assert.ok(shapes.length >= 1, `the ${mountPath} surface must appear in the walked router`);
  }
});

test('AC4 negative control: a fixture surface with an unlisted mountPath reds the walk, restoring it greens', () => {
  const fixtureRoutes = collectRoutes(routerStack(
    createSettingsRouter(service, [...providerRegistry.listProviderSettingsSurfaces(), FIXTURE_SURFACE]),
  ));
  const unclassified = unclassifiedRoutes(fixtureRoutes);
  assert.ok(
    unclassified.some((shape) => shape.includes('/fixture-unlisted/models')),
    `the fixture surface must be reported as unclassified, saw ${unclassified.join(', ')}`,
  );
  // Restoring the real surface set greens the same check: the red is the fixture, not a
  // permanently-unclassified real route.
  assert.deepEqual(unclassifiedRoutes(REAL_ROUTES), []);
  // The matcher itself answers null for the fixture shape, proving the red is default-deny.
  assert.equal(matchRestRoute('GET', '/api/settings/fixture-unlisted/models')?.operation ?? null, null);
});
