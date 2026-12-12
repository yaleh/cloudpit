/**
 * The per-session approval digest: a bounded, read-only summary of the
 * approval stream one session produced.
 *
 * WHY IT EXISTS. A resident agent that asks permission tool-by-tool produces a
 * storm of cards (the 2026-12-10 CodeBuddy incident: 23 ASK requests for one
 * turn). The live pending map empties the instant a request settles, so "how
 * many are still pending, and who decided the rest" was only answerable by
 * reading an incident log line by line. This module states that reading once:
 * the pending count, the settled count, and the distribution over the five
 * decision channels the approval bridges actually record.
 *
 * The shape is BOUNDED and says so. A provider keeps a fixed-size window of
 * settled requests (`retainedLimit`); the counts describe that window rather
 * than growing a per-session counter without limit, which is the same policy
 * the shared decision ledger follows (`MAX_REMEMBERED_APPROVALS`). A caller
 * that needs a lifetime total must add a durable counter deliberately; it does
 * not get one by accident here.
 *
 * Consumed by the CodeBuddy ACP permission bridge (the owner of the pending and
 * settled maps), the provider approvals read service, and their tests.
 */

/**
 * The decision channels every approval bridge resolves into. `view_image_policy`
 * is deliberately its own channel: an auto-allowed image read is a product
 * policy decision, not a person answering a card, and folding it into `client`
 * would make the unattended ratio unreadable.
 */
export const APPROVAL_DECISION_CHANNELS = [
  'client',
  'unattended',
  'timeout',
  'cancelled',
  'view_image_policy',
] as const;

/** One way an approval request can be settled. */
export type ApprovalDecisionChannel = (typeof APPROVAL_DECISION_CHANNELS)[number];

/** How many requests each channel settled within the retained window. */
export type ApprovalDecisionCounts = Readonly<Record<ApprovalDecisionChannel, number>>;

/**
 * The digest one session exposes.
 *
 * `pending` is live and exact (the registry holds only unresolved requests);
 * `decided` and `decidedBy` describe the retained settled window. `lastDecidedAt`
 * is the newest settlement in that window, or `null` when nothing has settled.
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

/** The settled record the digest counts; a narrowed view of one provider's ledger row. */
export type CountedApprovalDecision = {
  decidedBy: ApprovalDecisionChannel;
  decidedAt: number;
};

/** A fresh zero count for every channel, so a digest has no missing keys. */
export function emptyApprovalDecisionCounts(): Record<ApprovalDecisionChannel, number> {
  const counts = {} as Record<ApprovalDecisionChannel, number>;
  for (const channel of APPROVAL_DECISION_CHANNELS) {
    counts[channel] = 0;
  }
  return counts;
}

/**
 * Summarizes one session's retained decisions.
 *
 * The function is pure: it reads the records it is handed and returns a fresh
 * object, so the caller's ledger stays private and a digest can never alias it.
 * A channel with no settlement is present with `0` rather than omitted, which
 * is what makes "no reading" distinguishable from "this channel was not
 * counted".
 */
export function summarizeApprovalDecisions(input: {
  sessionId: string;
  provider: string;
  pending: number;
  decisions: readonly CountedApprovalDecision[];
  retainedLimit: number;
}): ApprovalSessionDigest {
  const decidedBy = emptyApprovalDecisionCounts();
  let lastDecidedAt: number | null = null;
  for (const decision of input.decisions) {
    decidedBy[decision.decidedBy] += 1;
    if (lastDecidedAt === null || decision.decidedAt > lastDecidedAt) {
      lastDecidedAt = decision.decidedAt;
    }
  }
  return {
    sessionId: input.sessionId,
    provider: input.provider,
    pending: input.pending,
    decided: input.decisions.length,
    decidedBy,
    lastDecidedAt,
    retainedLimit: input.retainedLimit,
  };
}
