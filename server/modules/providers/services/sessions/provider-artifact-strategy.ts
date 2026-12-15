import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { IProviderSessionArtifactStrategy, ProviderSessionArtifactScope } from '@/shared/interfaces.js';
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
 * Best-effort on purpose: `resolveProviderWatchPaths` is also read by criteria
 * that never assembled the provider registry, and a read-only caller without
 * one still gets the declared process roots. Absence is not an error there — a
 * provider with no strategy keeps the shared default root/matcher, which is the
 * behaviour every pre-strategy provider had.
 */
export function readProviderArtifactStrategy(providerId: string): IProviderSessionArtifactStrategy | null {
  try {
    return readProviderRegistryPort().resolveProvider(providerId).sessionSynchronizer.artifacts ?? null;
  } catch {
    return null;
  }
}

/**
 * Every registered provider's declared scope, flattened for the watcher.
 *
 * OpenCode contributes the directory holding its shared database and DSH
 * contributes one scope per initialized owner; both used to be decided inside
 * the watcher by provider-id branches.
 */
export function listProviderArtifactWatchRoots(): ProviderArtifactWatchRoot[] {
  const roots: ProviderArtifactWatchRoot[] = [];
  try {
    for (const provider of readProviderRegistryPort().listProviders()) {
      const artifacts = provider.sessionSynchronizer.artifacts;
      if (!artifacts) continue;
      for (const scope of artifacts.listScopes()) {
        roots.push({
          provider: provider.id as LLMProvider,
          rootPath: scope.rootPath,
          ...(scope.ownerUserId === undefined ? {} : { ownerUserId: scope.ownerUserId }),
        });
      }
    }
  } catch {
    // The registry, or a strategy's owner store, may not be assembled yet for a
    // read-only caller. The watcher's declared process roots are still answerable.
  }
  return roots;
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
 * Index a newly attached scope when its provider says the root was created
 * after the initial full scan (a DSH owner root saved from settings).
 */
export async function synchronizeProviderScopeOnAttach(root: ProviderArtifactWatchRoot): Promise<void> {
  const artifacts = readProviderArtifactStrategy(root.provider);
  if (!artifacts?.synchronizeOnAttach) return;
  await artifacts.synchronizeScope({
    rootPath: root.rootPath,
    ...(root.ownerUserId === undefined ? {} : { ownerUserId: root.ownerUserId }),
  });
}
