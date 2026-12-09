/**
 * agy — the default lifecycle mode of a new session.
 *
 * The resident ACP path was measured by M2 (two turns on one pid/session, a
 * cancel that keeps the process, a close that leaves no group). The A decision
 * (2026-12-08) made agy resident-only and removed the per-run headless fallback,
 * so what this file pins is:
 *
 *   1. agy starts `resident`, and the capability row lists `resident` ONLY — an
 *      explicit per-run is refused, not silently corrected;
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

test('agy defaults a new session to resident and implements no other mode', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');

  assert.equal(row.defaultLifecycleMode, 'resident', 'the capability row declares resident as the default');
  assert.deepEqual(
    [...row.lifecycleModes],
    ['resident'],
    'resident is the ONLY mode: the per-run headless fallback was removed by the A decision',
  );
  assert.equal(
    providerCapabilitiesService.resolveDefaultLifecycleMode('agy'),
    'resident',
    'the creation paths resolve the same default the row declares',
  );
  assert.deepEqual(
    providerCapabilitiesService.resolveLifecycleModes('agy'),
    ['resident'],
    'creation validation accepts resident and refuses per-run for agy',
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
