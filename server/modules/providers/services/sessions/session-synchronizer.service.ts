import path from 'node:path';

import { scanStateDb, sessionsDb } from '@/modules/database/index.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { IProvider, IProviderSessionArtifactStrategy } from '@/shared/interfaces.js';
import type { LLMProvider } from '@/shared/types.js';
import { pathExists } from '@/shared/utils.js';

import { synchronizeProviderArtifactFile } from './provider-artifact-strategy.js';

type SessionSynchronizeResult = {
  processedByProvider: Record<LLMProvider, number>;
  /** Indexed sessions dropped because their transcript file no longer exists. */
  prunedOrphans: number;
  failures: string[];
};

/**
 * Removes indexed sessions whose transcript file has disappeared from disk.
 *
 * Nothing else deletes these rows: the synchronizers only ever upsert, and the
 * watcher reacts to `add`/`change` but not `unlink`. A transcript removed by
 * hand — or written by a test run that pointed at the real `~/.claude` — left a
 * permanent sidebar entry that opened an empty "Untitled" session.
 *
 * A row is only dropped when its *containing directory* still exists. That
 * keeps an unmounted or not-yet-created home from being read as "every
 * transcript was deleted" and wiping the whole index.
 */
/**
 * The artifact strategies of the installed providers, keyed by provider id.
 *
 * A provider that states no strategy indexes one process-global transcript
 * root, and the shared default applies to it. The map is built per pass rather
 * than cached so a criterion that installs a fixture registry (or a provider
 * that registers after the first scan) is read as it is now.
 */
function readArtifactStrategies(providers: IProvider[]): Map<string, IProviderSessionArtifactStrategy> {
  const strategies = new Map<string, IProviderSessionArtifactStrategy>();
  for (const provider of providers) {
    if (provider.sessionSynchronizer.artifacts) {
      strategies.set(provider.id, provider.sessionSynchronizer.artifacts);
    }
  }
  return strategies;
}

const pruneOrphanedSessions = async (): Promise<number> => {
  const knownDirectoryExists = new Map<string, boolean>();
  const artifactStrategies = readArtifactStrategies(readProviderRegistryPort().listProviders());
  let pruned = 0;

  for (const { session_id: sessionId, jsonl_path: jsonlPath, provider } of sessionsDb.getSessionsWithTranscriptPath()) {
    // The provider's own strategy decides whether a transcript path is enough to
    // judge a row: an owner-scoped journal or a shared database is not.
    if (artifactStrategies.get(provider)?.prunesTranscriptPaths === false) continue;
    if (await pathExists(jsonlPath)) {
      continue;
    }

    const directory = path.dirname(jsonlPath);
    let directoryExists = knownDirectoryExists.get(directory);
    if (directoryExists === undefined) {
      directoryExists = await pathExists(directory);
      knownDirectoryExists.set(directory, directoryExists);
    }

    if (!directoryExists) {
      continue;
    }

    if (sessionsDb.deleteSessionById(sessionId)) {
      pruned += 1;
    }
  }

  return pruned;
};

/**
 * The scan that every `synchronizeSessions()` caller shares while it runs.
 *
 * Opening the UI fires `/api/projects` and `/api/projects/archived` at once,
 * and each used to start its own full provider scan from the same
 * `last_scanned_at` cursor: identical work over identical transcripts,
 * contending for the same synchronous SQLite writes and doubling how long the
 * sidebar sits on its loading screen. Callers that arrive while a scan is
 * already running now await that scan instead of starting another.
 */
let inFlightSynchronization: Promise<SessionSynchronizeResult> | null = null;

/**
 * Runs all provider synchronizers and updates scan_state.last_scanned_at.
 */
async function runSessionSynchronization(): Promise<SessionSynchronizeResult> {
  const lastScanAt = scanStateDb.getLastScannedAt();
  const scanBoundary = new Date();
  const processedByProvider: Record<LLMProvider, number> = {
    claude: 0,
    codex: 0,
    cursor: 0,
    opencode: 0,
    codebuddy: 0,
    dsh: 0,
    agy: 0,
  };
  const failures: string[] = [];

  const registeredProviders = readProviderRegistryPort().listProviders();
  const results = await Promise.allSettled(
    registeredProviders.map(async (provider) => {
      const artifacts = provider.sessionSynchronizer.artifacts;
      if (!artifacts) {
        return {
          provider: provider.id,
          processed: await provider.sessionSynchronizer.synchronize(lastScanAt ?? undefined),
        };
      }

      // A provider whose artifacts are scoped (one root per owner, or one shared
      // database) states that scope list itself. The owner id is folded into the
      // failure line so a broken owner is nameable without this layer knowing
      // which providers scope owners at all — and a failing scope does not stop
      // the remaining owners, matching the per-owner behaviour this replaced.
      let processed = 0;
      for (const scope of artifacts.listScopes()) {
        try {
          processed += await artifacts.synchronizeScope(scope, lastScanAt ?? undefined);
        } catch (failure) {
          const reason = failure instanceof Error ? failure.message : String(failure);
          failures.push(
            scope.kind === 'owner'
              ? `${provider.id} owner ${scope.ownerUserId}: ${reason}`
              : `${provider.id}: ${reason}`,
          );
        }
      }
      return { provider: provider.id, processed };
    })
  );

  for (const result of results) {
    if (result.status === 'fulfilled') {
      // Counted only when the id is already a key of this tally. This literal is
      // the shape the projects routes return, and `listProviders()` is no longer
      // the product's four: with the debug agent's gate open it also holds a
      // provider whose id is deliberately not in `LLMProvider`, and assigning
      // before checking would grow the response into an id the product has never
      // heard of. The scan itself still ran — the rows it indexed are real rows —
      // it simply has no column here.
      if (Object.hasOwn(processedByProvider, result.value.provider)) {
        processedByProvider[result.value.provider] = result.value.processed;
      }
      continue;
    }

    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
    failures.push(reason);
  }

  // Pruning is skipped after a partial sync: a provider that just failed may
  // not have re-indexed transcripts it would otherwise have re-created.
  const prunedOrphans = failures.length === 0 ? await pruneOrphanedSessions() : 0;

  if (failures.length === 0) {
    scanStateDb.updateLastScannedAt(scanBoundary);
  } else {
    console.warn(
      `[Sessions] Skipping scan_state cursor advance because ${failures.length} provider sync(s) failed.`,
    );
  }

  return {
    processedByProvider,
    prunedOrphans,
    failures,
  };
}

/**
 * Orchestrates provider-specific session indexers and indexed-session lifecycle operations.
 */
export const sessionSynchronizerService = {
  /**
   * Scans every provider for new or changed sessions, coalescing concurrent
   * callers onto a single scan.
   */
  async synchronizeSessions(): Promise<SessionSynchronizeResult> {
    if (inFlightSynchronization) {
      return inFlightSynchronization;
    }

    inFlightSynchronization = sessionsDb.runSessionIndexExclusion(runSessionSynchronization).finally(() => {
      inFlightSynchronization = null;
    });

    return inFlightSynchronization;
  },

  /**
   * Indexes one provider artifact file without running a full provider rescan.
   *
   * The provider's registered artifact strategy decides what the path means and
   * whether this caller may read it. `ownerUserId` is an authorization claim for
   * owner-scoped providers; a strategy refuses a missing or foreign owner rather
   * than falling back to a process-global scan.
   */
  async synchronizeProviderFile(
    provider: LLMProvider,
    filePath: string,
    ownerUserId?: number,
  ): Promise<{ provider: LLMProvider; indexed: boolean; sessionId: string | null }> {
    const resolvedProvider = readProviderRegistryPort().resolveProvider(provider);
    const artifacts = resolvedProvider.sessionSynchronizer.artifacts;
    const sessionId = await sessionsDb.runSessionIndexExclusion(() =>
      artifacts
        ? synchronizeProviderArtifactFile(artifacts, ownerUserId, filePath)
        : resolvedProvider.sessionSynchronizer.synchronizeFile(filePath),
    );
    return {
      provider,
      indexed: Boolean(sessionId),
      sessionId,
    };
  },
};
