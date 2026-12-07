/**
 * agy — the default lifecycle mode of a new session.
 *
 * The resident ACP path was measured by M2 (two turns on one pid/session, a
 * cancel that keeps the process, a close that leaves no group); M5 mounted the
 * per-run headless fallback. What this file pins is only the DEFAULT a creation
 * path resolves when the caller states no mode:
 *
 *   1. agy now starts `resident`, and the capability row still lists both
 *      `per-run` and `resident`, so an explicit per-run fallback stays usable;
 *   2. the default agreed by the union matrix and by
 *      `resolveDefaultLifecycleMode` is the same answer both creation paths read;
 *   3. every other provider's default is unchanged — resident for Claude and
 *      Codex, per-run for Cursor and OpenCode — and an unknown provider still
 *      falls back to per-run.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-resident-default-lifecycle.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

const OTHER_PROVIDER_DEFAULTS = [
  ['claude', 'resident'],
  ['codex', 'resident'],
  ['cursor', 'per-run'],
  ['opencode', 'per-run'],
] as const;

test('agy defaults a new session to resident, with per-run still selectable', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.equal(row.defaultLifecycleMode, 'resident', 'the capability row declares resident as the default');
  assert.deepEqual(
    [...row.lifecycleModes].sort(),
    ['per-run', 'resident'],
    'resident is the default, not the only mode: the per-run fallback stays declared',
  );
  assert.equal(
    providerCapabilitiesService.resolveDefaultLifecycleMode('agy'),
    'resident',
    'the creation paths resolve the same default the row declares',
  );
  assert.deepEqual(
    providerCapabilitiesService.resolveLifecycleModes('agy'),
    ['per-run', 'resident'],
    'creation validation accepts both modes for agy',
  );
});

test('every other provider keeps the default it declared', () => {
  for (const [provider, expected] of OTHER_PROVIDER_DEFAULTS) {
    assert.equal(
      providerCapabilitiesService.getProviderCapabilities(provider).defaultLifecycleMode,
      expected,
      `${provider} must keep its declared default`,
    );
    assert.equal(
      providerCapabilitiesService.resolveDefaultLifecycleMode(provider),
      expected,
      `${provider} must resolve the same default it declares`,
    );
  }

  assert.equal(
    providerCapabilitiesService.resolveDefaultLifecycleMode('a-provider-nobody-declared'),
    'per-run',
    'an unknown provider still falls back to the historical per-run default',
  );
});
