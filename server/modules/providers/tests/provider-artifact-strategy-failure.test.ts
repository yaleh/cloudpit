import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { IProvider } from '@/shared/interfaces.js';
import type { ProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type {
  ProviderArtifactRootFailure,
  ProviderArtifactWatchRoot,
} from '@/modules/providers/services/sessions/provider-artifact-strategy.js';

/**
 * A provider artifact strategy that THROWS must not read as a provider that
 * declares no roots.
 *
 * `listProviderArtifactWatchRoots` used to wrap the whole registered-provider
 * loop in one `try/catch` and return whatever roots it had collected: an
 * unreadable owner store produced an empty contribution, so a DSH owner root
 * silently left the watcher with no line written anywhere. This criterion pins
 * the two readings apart — "declares none" (a provider with no strategy, which
 * is not an error) and "failed" (a strategy that threw, which is reported) —
 * and keeps the not-installed registry returning the declared process roots.
 */

// The bare criterion command from the repo root passes no `--tsconfig`, so tsx
// resolves `@/` against the root tsconfig (`@/*` -> `src/*`). Registering the
// server config before any `@/` value import makes this file self-contained
// under both the bare and the suite's `--tsconfig` form; a second registration
// of the same mapping is harmless.
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

const { listProviderArtifactWatchRoots } = await import(
  '@/modules/providers/services/sessions/provider-artifact-strategy.js'
);
const { resolveProviderWatchPaths } = await import(
  '@/modules/providers/services/sessions/sessions-watcher.service.js'
);

/** The roots this watcher declares itself, whatever the registry holds. */
const DECLARED_ROOTS = [
  { provider: 'claude', rootPath: path.join(os.homedir(), '.claude', 'projects') },
  { provider: 'cursor', rootPath: path.join(os.homedir(), '.cursor', 'projects') },
  { provider: 'codex', rootPath: path.join(os.homedir(), '.codex', 'sessions') },
  { provider: 'agy', rootPath: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') },
];

type FakeScope = { rootPath: string; ownerUserId?: number };

/** A provider stub: `scopes` present states a strategy, absent states none. */
function fakeProvider(id: string, scopes?: () => readonly FakeScope[]): IProvider {
  return {
    id,
    sessionSynchronizer: {
      synchronize: async () => 0,
      synchronizeFile: async () => null,
      ...(scopes ? { artifacts: { listScopes: scopes } } : {}),
    },
  } as unknown as IProvider;
}

function fakeRegistry(providers: IProvider[]): ProviderRegistryPort {
  return {
    listProviders: () => providers,
    resolveProvider: (providerId: string) => {
      const found = providers.find((provider) => provider.id === providerId);
      if (!found) {
        throw new Error(`unknown provider "${providerId}"`);
      }
      return found;
    },
  };
}

const HEALTHY_ROOT = '/fixture/healthy/sessions';
const THROWING_PROVIDER_ERROR = 'owner store unreadable';

function mixedRegistry(): ProviderRegistryPort {
  return fakeRegistry([
    // States no strategy: absence of a contribution, never a failure.
    fakeProvider('claude'),
    // The failure arm: its own journals must not vanish as "declares none".
    fakeProvider('dsh', () => {
      throw new Error(THROWING_PROVIDER_ERROR);
    }),
    fakeProvider('opencode', () => [{ rootPath: HEALTHY_ROOT }]),
  ]);
}

test('a not-installed registry is not a strategy failure and keeps the declared process roots', () => {
  const reading = listProviderArtifactWatchRoots(null);
  assert.deepEqual(reading, { roots: [], failures: [] }, 'an unassembled registry contributes nothing and reports nothing');

  const roots = resolveProviderWatchPaths(null);
  for (const declared of DECLARED_ROOTS) {
    assert.ok(
      roots.some((root) => root.provider === declared.provider && root.rootPath === declared.rootPath),
      `the declared ${declared.provider} root must survive an uninstalled registry: ${JSON.stringify(roots)}`,
    );
  }
});

test('a throwing strategy is reported as a failure while the other providers roots still come through', () => {
  const registry = mixedRegistry();
  const reading = listProviderArtifactWatchRoots(registry);

  assert.deepEqual(
    reading.roots,
    [{ provider: 'opencode', rootPath: HEALTHY_ROOT }],
    'the provider that answered still contributes its root',
  );
  assert.deepEqual(reading.failures.map((failure) => failure.provider), ['dsh'], 'only the throwing provider is a failure');
  assert.match(reading.failures[0].error, new RegExp(THROWING_PROVIDER_ERROR));
  assert.notDeepEqual(
    reading,
    { roots: [], failures: [] },
    'a throwing strategy must be distinguishable from "every provider declares none"',
  );
});

test('the watcher reports the failing strategy and still observes the surviving roots', () => {
  const reported: ProviderArtifactRootFailure[] = [];
  const roots = resolveProviderWatchPaths(mixedRegistry(), (failure) => reported.push(failure));

  assert.deepEqual(reported.map((failure) => failure.provider), ['dsh'], 'the missing owner roots are reported, not silent');
  assert.ok(
    roots.some((root) => root.provider === 'opencode' && root.rootPath === HEALTHY_ROOT),
    `the surviving strategy root must still be watched: ${JSON.stringify(roots)}`,
  );
  assert.ok(
    roots.some((root) => root.provider === 'claude' && root.rootPath === DECLARED_ROOTS[0].rootPath),
    'the declared transcript roots must still be watched',
  );
});

test('a non-Error throw is still reported with a readable reason', () => {
  const registry = fakeRegistry([
    fakeProvider('dsh', () => {
      throw THROWING_PROVIDER_ERROR;
    }),
  ]);

  const reading: { failures: ProviderArtifactRootFailure[]; roots: ProviderArtifactWatchRoot[] } =
    listProviderArtifactWatchRoots(registry);
  assert.deepEqual(reading.failures, [{ provider: 'dsh', error: THROWING_PROVIDER_ERROR }]);
});
