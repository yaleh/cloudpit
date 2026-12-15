import path from 'node:path';

import { tryReadProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { ProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type {
  IProviderSessionArtifactStrategy,
  ProviderSessionArtifactScope,
} from '@/shared/interfaces.js';
import type { LLMProvider } from '@/shared/types.js';

/**
 * The shared layer's only door to provider-owned session-artifact decisions.
 *
 * The synchronizer and watcher own scheduling, persistence, coalescing and
 * metrics; they read "which roots", "which owner", and "which files" through
 * here, from the strategy each provider mounts beside its indexer. Keeping the
 * lookup in one module is what lets the two shared services ask the question
 * without either of them holding a provider-id branch, and it keeps the
 * watcher's line count (a ratchet-pinned file) flat as the contract grew.
 */

/** A root the watcher observes, in the shape the watcher already uses. */
export type ProviderArtifactWatchRoot = {
  provider: LLMProvider;
  rootPath: string;
  ownerUserId?: number;
};

/**
 * The artifact strategy of one provider, or null when it states none.
 *
 * Only the NOT-INSTALLED registry is tolerated, and it is discriminated rather
 * than caught: a read-only caller without a registry keeps the declared process
 * roots (the shared JSONL default, which is the behaviour every pre-strategy
 * provider had). Any other read — an unknown id, a strategy whose getter throws
 * — propagates, because reporting it as "this provider states no strategy" is
 * exactly the silent-degrade this module removes.
 */
export function readProviderArtifactStrategy(providerId: string): IProviderSessionArtifactStrategy | null {
  const registry = tryReadProviderRegistryPort();
  if (registry === null) {
    return null;
  }
  return registry.resolveProvider(providerId).sessionSynchronizer.artifacts ?? null;
}

/** One provider whose strategy threw while its observation roots were read. */
export type ProviderArtifactRootFailure = {
  provider: string;
  error: string;
};

/**
 * The roots one pass could read, plus the providers it could not.
 *
 * A provider that declares NO strategy is absent from `roots` and absent from
 * `failures`: that absence is the shared default, not an error. A provider whose
 * strategy THREW is in `failures`, so "declares none" and "failed" can no longer
 * read as the same empty contribution.
 */
export type ProviderArtifactWatchRootsReading = {
  roots: ProviderArtifactWatchRoot[];
  failures: ProviderArtifactRootFailure[];
};

function describeStrategyFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Every registered provider's declared scope, flattened for the watcher.
 *
 * OpenCode contributes the directory holding its shared database and DSH
 * contributes one scope per initialized owner; both used to be decided inside
 * the watcher by provider-id branches.
 *
 * `null` is the not-installed registry: the watcher's declared process roots are
 * still answerable, so this returns no strategy roots and, importantly, no
 * failure. `registry` is injectable so a criterion can drive both readings
 * without depending on what the process installed at import time.
 */
export function listProviderArtifactWatchRoots(
  registry: ProviderRegistryPort | null = tryReadProviderRegistryPort(),
): ProviderArtifactWatchRootsReading {
  const roots: ProviderArtifactWatchRoot[] = [];
  const failures: ProviderArtifactRootFailure[] = [];
  if (registry === null) {
    return { roots, failures };
  }

  for (const provider of registry.listProviders()) {
    try {
      const artifacts = provider.sessionSynchronizer.artifacts;
      if (!artifacts) continue;
      for (const scope of artifacts.listScopes()) {
        roots.push({
          provider: provider.id as LLMProvider,
          rootPath: scope.rootPath,
          // The watcher's own root record is flattened on purpose: an owner
          // scope always has an owner id, a process scope never does, and the
          // union's `kind` is what keeps the two apart here rather than an
          // "optional means process" convention.
          ...(scope.kind === 'owner' ? { ownerUserId: scope.ownerUserId } : {}),
        });
      }
    } catch (error) {
      // A throwing strategy used to abort this whole loop and return whatever
      // had been collected — so one unreadable owner store looked like "this
      // provider declares no roots" and its journals stopped being watched with
      // no line anywhere. Record it per provider and keep the others' roots.
      failures.push({ provider: provider.id, error: describeStrategyFailure(error) });
    }
  }

  return { roots, failures };
}

/**
 * Filter one watcher event through the provider's own artifact matcher.
 *
 * A provider without a strategy indexes JSONL transcripts, the shared default.
 */
export function isProviderArtifactFile(provider: LLMProvider, filePath: string): boolean {
  const artifacts = readProviderArtifactStrategy(provider);
  return artifacts ? artifacts.isArtifactFile(filePath) : filePath.endsWith('.jsonl');
}

/**
 * The scope an explicitly authorized owner's artifact root belongs to.
 *
 * `null` means the provider is not owner-scoped or the id is not a valid owner.
 */
export function resolveProviderOwnerScope(
  provider: LLMProvider,
  ownerUserId: number,
): ProviderSessionArtifactScope | null {
  return readProviderArtifactStrategy(provider)?.resolveOwnerScope?.(ownerUserId) ?? null;
}

/**
 * Turn one watcher event into the scope its strategy may index.
 *
 * An owner-scoped provider resolves the caller's claim through
 * `resolveOwnerScope`: an absent claim, or one the strategy will not authorize,
 * is a refusal (`null`) — never a process-global fallback. A process-scoped
 * provider's artifact belongs to the process, and the file's own directory is
 * that process root.
 */
function resolveArtifactFileScope(
  artifacts: IProviderSessionArtifactStrategy,
  ownerUserId: number | undefined,
  filePath: string,
): ProviderSessionArtifactScope | null {
  if (artifacts.ownerScope === 'required') {
    return typeof ownerUserId === 'number'
      ? artifacts.resolveOwnerScope?.(ownerUserId) ?? null
      : null;
  }
  return { kind: 'process', rootPath: path.dirname(filePath) };
}

/**
 * Index one artifact file through its provider's strategy, refusing rather than
 * widening when an owner-scoped provider is given no authorized owner.
 */
export async function synchronizeProviderArtifactFile(
  artifacts: IProviderSessionArtifactStrategy,
  ownerUserId: number | undefined,
  filePath: string,
): Promise<string | null> {
  const scope = resolveArtifactFileScope(artifacts, ownerUserId, filePath);
  if (scope === null) return null;
  return artifacts.synchronizeArtifactFile(scope, filePath);
}

/**
 * Index a newly attached scope when its provider says the root was created
 * after the initial full scan (a DSH owner root saved from settings).
 */
export async function synchronizeProviderScopeOnAttach(root: ProviderArtifactWatchRoot): Promise<void> {
  const artifacts = readProviderArtifactStrategy(root.provider);
  if (!artifacts?.synchronizeOnAttach) return;
  const scope: ProviderSessionArtifactScope = root.ownerUserId === undefined
    ? { kind: 'process', rootPath: root.rootPath }
    : { kind: 'owner', rootPath: root.rootPath, ownerUserId: root.ownerUserId };
  await artifacts.synchronizeScope(scope);
}
