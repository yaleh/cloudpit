/**
 * The shared-instance route registry (GOAL-067 / MU-12).
 *
 * A route registry turns a real `method + path` into the `RouteDefinition` that
 * names the operation the gate may authorize, or `null` when nothing is declared.
 * It is built over `MIGRATED_ROUTE_DEFINITIONS` — the same table `rest-inventory`
 * compiles — so the declaration a coverage test walks and the row the runtime
 * matcher uses cannot diverge.
 *
 * The registry is a pure data view: no I/O, no Express import. The coverage
 * criterion is what compares it to the real `router.stack`; production reads it
 * only through the inventory the composition compiles.
 */

import { MIGRATED_ROUTE_DEFINITIONS } from './route-definition.js';
import type { RouteDefinition } from './route-definition.js';

/** A resolver over one declared route table. */
export type RouteRegistry = {
  resolve(method: string, fullPath: string): RouteDefinition | null;
};

/** `:param` is one segment, `*` is every path, everything else is a literal. */
function toMatcher(pattern: string): RegExp {
  if (pattern === '*' || pattern === '/**') return /^\/.*$/;
  const body = pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body === '' ? '/' : body}/?$`);
}

type CompiledDefinition = {
  readonly definition: RouteDefinition;
  readonly matcher: RegExp;
};

/**
 * Builds a registry over `definitions`. The longest mount is tried first, and
 * within one mount the declared order is kept, so a literal sibling
 * (`/sessions/recent`) can precede the parameterized route it would otherwise
 * match (`/sessions/:sessionId`).
 */
export function createRouteRegistry(
  definitions: readonly RouteDefinition[],
): RouteRegistry {
  const compiled: readonly CompiledDefinition[] = definitions
    .map((definition) => ({ definition, matcher: toMatcher(definition.path) }))
    .sort((left, right) => right.definition.mount.length - left.definition.mount.length);

  return {
    resolve(method: string, fullPath: string): RouteDefinition | null {
      const upperMethod = method.toUpperCase();
      for (const { definition, matcher } of compiled) {
        if (definition.method !== '*' && definition.method !== upperMethod) continue;
        if (fullPath !== definition.mount && !fullPath.startsWith(`${definition.mount}/`)) continue;
        const relative = fullPath === definition.mount ? '/' : fullPath.slice(definition.mount.length);
        if (matcher.test(relative)) return definition;
      }
      return null;
    },
  };
}

/** The registry over every migrated mount. */
export const SHARED_INSTANCE_ROUTE_REGISTRY: RouteRegistry = createRouteRegistry(MIGRATED_ROUTE_DEFINITIONS);
