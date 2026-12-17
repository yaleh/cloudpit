import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getConnection } from '@/modules/database/index.js';
import { DshTranscriptSessionSynchronizer } from
  '@/modules/providers/list/dsh/sessions/session-synchronizer.js';
import type { DshTranscriptRootOptions } from
  '@/modules/providers/list/dsh/sessions/session-synchronizer.js';
import type {
  IProviderSessionArtifactStrategy,
  ProviderOwnerArtifactScope,
  ProviderSessionArtifactScope,
} from '@/shared/interfaces.js';

/**
 * The artifact strategy for DSH's owner-scoped journals.
 *
 * DSH is the provider whose artifact DECISION differs most from the shared
 * default: there is no single process root, the root set is discovered from the
 * users table plus each user's profile marker, and an owner id is an
 * authorization boundary rather than a filter. Stating that here keeps the
 * shared synchronizer and watcher free of `provider === 'dsh'` branches while
 * leaving scheduling, persistence and pruning where they were.
 *
 * Reading a root never implies permission to read another owner's root: a
 * foreign path is refused by the synchronizer's own root containment check, and
 * `synchronizeArtifactFile` refuses an absent owner outright — a process scope
 * is not an authorization this strategy accepts, so it is refused rather than
 * coerced into one.
 *
 * The account-home layout: journals live under
 * `.local/share/cloudpit/dsh/users/<id>/sessions` and the marker that a user
 * finished onboarding is `.config/cloudpit/dsh/users/<id>/profile.json`. Only
 * an owner with the marker is a scan target — the marker is what makes a
 * directory an initialized owner's store rather than an arbitrary numeric one.
 */
const DSH_SESSIONS_DIRECTORY = 'sessions';
const DSH_OWNER_SESSIONS_HOME = path.join('.local', 'share', 'cloudpit', 'dsh', 'users');
const DSH_OWNER_PROFILE_HOME = path.join('.config', 'cloudpit', 'dsh', 'users');
const DSH_OWNER_PROFILE_FILE = 'profile.json';

export function createDshSessionArtifactStrategy(
  options: DshTranscriptRootOptions = {},
): IProviderSessionArtifactStrategy {
  const accountHome = (): string => options.homeDir?.() ?? process.env.HOME ?? os.homedir();
  const isValidOwner = (ownerUserId: number | undefined): ownerUserId is number =>
    typeof ownerUserId === 'number' && Number.isSafeInteger(ownerUserId) && ownerUserId > 0;
  const scopeFor = (ownerUserId: number): ProviderOwnerArtifactScope => ({
    kind: 'owner',
    rootPath: path.join(accountHome(), DSH_OWNER_SESSIONS_HOME, String(ownerUserId), DSH_SESSIONS_DIRECTORY),
    ownerUserId,
  });
  // The synchronizer is built from the owner arm only: a process scope has no
  // owner id to build one with, so the type system makes "scan the process
  // globally for an owner-scoped provider" unwritable here.
  const synchronizerFor = (scope: ProviderOwnerArtifactScope): DshTranscriptSessionSynchronizer =>
    new DshTranscriptSessionSynchronizer({ ownerUserId: scope.ownerUserId, sessionsRoot: scope.rootPath });
  const ownerScopeOf = (scope: ProviderSessionArtifactScope): ProviderOwnerArtifactScope | null =>
    scope.kind === 'owner' && isValidOwner(scope.ownerUserId) ? scope : null;
  const initializedOwnerIds = (): number[] => {
    let rows: Array<{ id: number }>;
    try {
      rows = getConnection().prepare('SELECT id FROM users ORDER BY id').all() as Array<{ id: number }>;
    } catch {
      // Database initialization may not have completed before a read-only
      // caller asks for roots; no owner is readable in that window.
      return [];
    }
    return rows
      .map(({ id }) => id)
      .filter((id) => isValidOwner(id) && existsSync(path.join(
        accountHome(),
        DSH_OWNER_PROFILE_HOME,
        String(id),
        DSH_OWNER_PROFILE_FILE,
      )));
  };

  return {
    // DSH artifacts are per-owner journals; every read is an authorization.
    ownerScope: 'required',
    // DSH rows point at a journal inside an owner tree; the shared prune cannot
    // decide from one path whether the owner's whole root is still mounted.
    prunesTranscriptPaths: false,
    // A root created by a profile save is attached after the initial full scan.
    synchronizeOnAttach: true,
    listScopes: () => initializedOwnerIds().map(scopeFor),
    resolveOwnerScope: (ownerUserId) => (isValidOwner(ownerUserId) ? scopeFor(ownerUserId) : null),
    isArtifactFile: (filePath) => filePath.endsWith('.jsonl'),
    synchronizeScope: async (scope, since) => {
      const ownerScope = ownerScopeOf(scope);
      return ownerScope ? synchronizerFor(ownerScope).synchronize(since) : 0;
    },
    synchronizeArtifactFile: async (scope, filePath) => {
      const ownerScope = ownerScopeOf(scope);
      return ownerScope ? synchronizerFor(ownerScope).synchronizeFile(filePath) : null;
    },
  };
}
