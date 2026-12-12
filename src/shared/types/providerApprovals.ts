/**
 * The per-session approval digest the provider approvals readout returns.
 *
 * The server owns the live pending map and the settled ledger
 * (`server/modules/providers/shared/base/approval-digest.ts`); this is the
 * browser's copy of the wire shape. Both ends are pinned by
 * `src/shared/tests/wireContractTypeSync.test.ts`, which reads the declarations
 * from each side — a `Mirrors …` comment alone would not red a field rename.
 */

/**
 * The decision channels an approval digest counts. `view_image_policy` is its
 * own channel: an auto-allowed image read is a product policy decision, not a
 * person answering a card, and folding it into `client` would make the
 * unattended ratio unreadable.
 */
export type ApprovalDecisionChannel =
  | 'client'
  | 'unattended'
  | 'timeout'
  | 'cancelled'
  | 'view_image_policy';

/** How many requests each channel settled within the retained window. */
export type ApprovalDecisionCounts = Readonly<Record<ApprovalDecisionChannel, number>>;

/**
 * One session's approval reading.
 *
 * `pending` is live and exact; `decided` and `decidedBy` describe the retained
 * settled window (`retainedLimit` records its fixed capacity). A channel with no
 * settlement is present with `0` rather than omitted, so "no reading" and "this
 * channel was not counted" stay distinguishable.
 */
export type ApprovalSessionDigest = {
  sessionId: string;
  /** The provider id whose bridge produced this digest (`codebuddy` today). */
  provider: string;
  pending: number;
  decided: number;
  decidedBy: ApprovalDecisionCounts;
  lastDecidedAt: number | null;
  /** The fixed capacity of the settled window the counts describe. */
  retainedLimit: number;
};

/** The answer the provider approvals route returns: one digest per session. */
export type ProviderApprovalsReadout = {
  sessions: ApprovalSessionDigest[];
};
