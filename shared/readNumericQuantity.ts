/**
 * The one "read a reported quantity, keep unknown distinct from zero" rule.
 *
 * A provider reports token and cost quantities as untyped wire values: a number,
 * a numeric string, an explicit `0`, or nothing at all. "Nothing at all" must
 * stay distinguishable from an explicit zero — a missing cache-write quantity is
 * not a claimed "0 written" — so every reader that normalizes one of these values
 * has to apply the same three-step rule: reject nullish, coerce with `Number`,
 * then reject the non-finite result.
 *
 * That rule was written twice, once in the server cost view (`readQuantity` in
 * `server/modules/providers/services/sessions/cost-view.ts`) and once in the
 * frontend cost surface (`readTokenQuantity` in
 * `src/modules/chat-support/modals/CostContent.tsx`). Two copies of the
 * "unknown is not zero" statement can drift, and a drift there silently changes
 * what `/cost` reports.
 *
 * It lives in the repository-root `shared/` tree because BOTH compiler
 * configurations compile that tree (ADR-004 decision 2): the backend reaches it
 * as `@shared/readNumericQuantity.js` (NodeNext keeps the `.js` extension) and
 * the frontend as `@shared/readNumericQuantity`.
 *
 * Consumers: `server/modules/providers/services/sessions/cost-view.ts`,
 * `src/modules/chat-support/modals/CostContent.tsx`, and
 * `server/modules/providers/list/codex/sessions/codex-token-usage-normalization.ts`.
 *
 * @returns the finite number the value denotes, or `undefined` when the value is
 *   absent or cannot be read as a finite number. An explicit `0` is returned as
 *   `0`, never folded into `undefined`.
 */
export function readNumericQuantity(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
