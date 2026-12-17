import type { ProviderOwnerScope } from './provider-owner-scope.js';

/**
 * The provider-owned session-artifact strategy contract.
 *
 * Separated from `types/interfaces.ts` only because that file sits in the
 * architecture ratchet's grandfathered census (its line total may not rise):
 * the contract is re-exported through the same barrel, so every consumer keeps
 * importing it from `@/shared/interfaces.js`.
 */

/**
 * One root a provider writes session artifacts under, in the scope that owns it.
 *
 * The two arms are the whole point: an owner scope is also an authorization
 * boundary, so it is not "a process scope with an owner id attached". A
 * process scope has no `ownerUserId` field at all, and an owner scope's field
 * is a required number — there is no third spelling where an absent id means
 * "process" and a refused id also means "process".
 */
export type ProviderOwnerArtifactScope = {
  readonly kind: 'owner';
  readonly rootPath: string;
  /** The application user the artifacts belong to; a required authorization claim. */
  readonly ownerUserId: number;
};

/** A root whose artifacts belong to the process, not to one application user. */
export type ProviderProcessArtifactScope = {
  readonly kind: 'process';
  readonly rootPath: string;
};

/** One root a provider writes session artifacts under. */
export type ProviderSessionArtifactScope =
  | ProviderOwnerArtifactScope
  | ProviderProcessArtifactScope;

/**
 * Session-artifact strategy for one provider.
 *
 * Pure data/behavior about artifacts; it never schedules, persists, prunes or
 * broadcasts. The shared synchronizer and watcher call these verbs and keep the
 * common scan, upsert, coalescing and metrics behaviour in one place. A provider
 * whose artifacts are one process-global transcript root states no strategy and
 * keeps the shared default (a declared root and `*.jsonl` matching).
 */
export interface IProviderSessionArtifactStrategy {
  /**
   * How this provider scopes its artifacts.
   *
   * Read by the shared services instead of a provider-name branch. It must
   * agree with the process-wide declaration
   * (`readProviderOwnerScope(provider.id)`); the contract criterion pins the
   * two readings together so a strategy cannot quietly claim the other scope.
   */
  readonly ownerScope: ProviderOwnerScope;

  /** The roots this provider's artifacts are observed (and initially scanned) under. */
  listScopes(): readonly ProviderSessionArtifactScope[];

  /**
   * The scope belonging to one explicitly authorized owner.
   *
   * Present only for owner-scoped providers. Absent means an `ownerUserId` is
   * meaningless to this provider and is ignored by its file sync. `null` is the
   * refusal: the id is not a valid owner, so no scope is revealed.
   */
  resolveOwnerScope?(ownerUserId: number): ProviderOwnerArtifactScope | null;

  /** Whether one filesystem path names a session artifact this provider indexes. */
  isArtifactFile(filePath: string): boolean;

  /** Full scan of one scope. */
  synchronizeScope(scope: ProviderSessionArtifactScope, since?: Date): Promise<number>;

  /**
   * Index one artifact file without a full scan.
   *
   * The scope is the caller's authorization claim. An owner-scoped provider
   * must refuse a process scope (and any owner it cannot authorize) rather than
   * fall back to the process-global scan; only a scope it resolved itself is
   * an authorization, so the two arms are never interchangeable.
   */
  synchronizeArtifactFile(scope: ProviderSessionArtifactScope, filePath: string): Promise<string | null>;

  /**
   * Whether attaching a newly discovered scope should index it before watching.
   *
   * DSH roots are created by another flow (a user saving a profile), so the
   * first observation of a root must also be its first index. Providers whose
   * roots predate the watcher's initial full scan leave this unset.
   */
  readonly synchronizeOnAttach?: boolean;

  /**
   * Whether rows this provider indexed by transcript path may be pruned when
   * that path disappears.
   *
   * `false` for providers whose rows describe an artifact the shared prune
   * cannot judge from one file path (an owner-scoped journal, a shared SQLite
   * database).
   */
  readonly prunesTranscriptPaths?: boolean;
}
