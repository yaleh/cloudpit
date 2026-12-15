/**
 * The provider-owned session-artifact strategy contract.
 *
 * Separated from `types/interfaces.ts` only because that file sits in the
 * architecture ratchet's grandfathered census (its line total may not rise):
 * the contract is re-exported through the same barrel, so every consumer keeps
 * importing it from `@/shared/interfaces.js`.
 */

/**
 * One root a provider writes session artifacts under.
 *
 * `ownerUserId` is present only for an owner-scoped provider (DSH journals are
 * written into per-user trees). Its absence means the scope belongs to the
 * process, not to one application user — the two are never interchangeable,
 * because an owner scope is also an authorization boundary.
 */
export type ProviderSessionArtifactScope = {
  readonly rootPath: string;
  readonly ownerUserId?: number;
};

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
  /** The roots this provider's artifacts are observed (and initially scanned) under. */
  listScopes(): readonly ProviderSessionArtifactScope[];

  /**
   * The scope belonging to one explicitly authorized owner.
   *
   * Present only for owner-scoped providers. Absent means an `ownerUserId` is
   * meaningless to this provider and is ignored by its file sync. `null` is the
   * refusal: the id is not a valid owner, so no scope is revealed.
   */
  resolveOwnerScope?(ownerUserId: number): ProviderSessionArtifactScope | null;

  /** Whether one filesystem path names a session artifact this provider indexes. */
  isArtifactFile(filePath: string): boolean;

  /** Full scan of one scope. */
  synchronizeScope(scope: ProviderSessionArtifactScope, since?: Date): Promise<number>;

  /**
   * Index one artifact file without a full scan.
   *
   * For owner-scoped providers `ownerUserId` is the caller's authorization
   * claim; an absent or foreign owner must answer `null` rather than fall back
   * to the process-global scan.
   */
  synchronizeArtifactFile(ownerUserId: number | undefined, filePath: string): Promise<string | null>;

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
