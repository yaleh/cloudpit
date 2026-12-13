import path from 'node:path';
import os from 'node:os';
import { existsSync } from 'node:fs';

import { getConnection, scanStateDb, sessionsDb } from '@/modules/database/index.js';
import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { LLMProvider } from '@/shared/types.js';
import { pathExists } from '@/shared/utils.js';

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
const pruneOrphanedSessions = async (): Promise<number> => {
  const knownDirectoryExists = new Map<string, boolean>();
  let pruned = 0;

  for (const { session_id: sessionId, jsonl_path: jsonlPath, provider } of sessionsDb.getSessionsWithTranscriptPath()) {
    if (provider === 'dsh') continue;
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
    registeredProviders
      .filter((provider) => provider.id !== 'dsh')
      .map(async (provider) => ({
        provider: provider.id,
        processed: await provider.sessionSynchronizer.synchronize(lastScanAt ?? undefined),
      }))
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

  // DSH has owner-scoped roots and must not use the process-global DSH_HOME scan.
  const home = process.env.HOME ?? os.homedir();
  const initializedDshOwners = (getConnection()
    .prepare('SELECT id FROM users ORDER BY id')
    .all() as Array<{ id: number }>).filter(({ id }) => existsSync(
      path.join(home, '.config', 'cloudpit', 'dsh', 'users', String(id), 'profile.json'),
    ));
  for (const { id: ownerUserId } of initializedDshOwners) {
    try {
      processedByProvider.dsh += await synchronizeDshOwnerSessions(ownerUserId);
    } catch (failure) {
      failures.push(`dsh owner ${ownerUserId}: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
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

/** Full DSH scan for one owner. Each indexer stages the scan before its transactional upsert. */
export async function synchronizeDshOwnerSessions(ownerUserId: number): Promise<number> {
  if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) return 0;
  const { DshTranscriptSessionSynchronizer } = await import(
    '@/modules/providers/list/dsh/sessions/session-synchronizer.js'
  );
  const home = process.env.HOME ?? os.homedir();
  const synchronizer = new DshTranscriptSessionSynchronizer({
    ownerUserId,
    sessionsRoot: path.join(
      home,
      '.local',
      'share',
      'cloudpit',
      'dsh',
      'users',
      String(ownerUserId),
      'sessions',
    ),
  });
  return synchronizer.synchronize();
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
   */
  async synchronizeProviderFile(
    provider: LLMProvider,
    filePath: string,
    ownerUserId?: number,
  ): Promise<{ provider: LLMProvider; indexed: boolean; sessionId: string | null }> {
    let sessionId: string | null;
    if (provider === 'dsh') {
      if (ownerUserId === undefined || !Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) {
        return { provider, indexed: false, sessionId: null };
      }
      const { DshTranscriptSessionSynchronizer } = await import(
        '@/modules/providers/list/dsh/sessions/session-synchronizer.js'
      );
      const home = process.env.HOME ?? os.homedir();
      const synchronizer = new DshTranscriptSessionSynchronizer({
        ownerUserId,
        sessionsRoot: path.join(
          home,
          '.local',
          'share',
          'cloudpit',
          'dsh',
          'users',
          String(ownerUserId),
          'sessions',
        ),
      });
      sessionId = await sessionsDb.runSessionIndexExclusion(() => synchronizer.synchronizeFile(filePath));
    } else {
      const resolvedProvider = readProviderRegistryPort().resolveProvider(provider);
      sessionId = await sessionsDb.runSessionIndexExclusion(
        () => resolvedProvider.sessionSynchronizer.synchronizeFile(filePath),
      );
    }
    return {
      provider,
      indexed: Boolean(sessionId),
      sessionId,
    };
  },
};
