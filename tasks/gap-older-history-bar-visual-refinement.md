---
id: gap-older-history-bar-visual-refinement
title: OlderHistoryBar 视觉重构为 History capsule（方案 A：计数 chip + 进度轨 + 描边主操作）
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> Related completed work for traceability: `gap-older-history-bar-unification` (done, 2026-12-12, commit `de59d24b2`) unified the three older-history surfaces into one `OlderHistoryBar` and one selector; this task is a visual-only refinement of that component, not a re-unification. No open task declares `OlderHistoryBar.tsx` in Touches (`task-granularity-advice`: peers=[], mentions=[]), so it is filed separately: the acceptance here is visual/browser evidence and the prior task is already done.

The shipped bar is functionally correct but visually out of place: a centered line of gray text (`text-gray-500`) with two blue underlined links and a literal dot separator. It has no icon, no hover surface, no real button affordance, and `loading` replaces the whole sentence with a different one. The approved design (Option A, confirmed 2026-12-13) is a quiet **History capsule** at the top of the transcript.

Keep every behavioural contract of the current component: one `[data-older-history]` root carrying `data-older-history-shown` / `data-older-history-total`; the four-state selector (`loading | page | local | exhausted`); exactly two `<button>` elements with the existing accessible names (`Load earlier messages`, `Load all messages (N)`, `Show earlier messages`, `Show all messages`); no button in `loading` or `exhausted`; `exhausted` is a zero-height marker; the bar stays inline (not sticky), first child of the transcript scroll content, so scroll anchoring, prefetch geometry and the existing e2e height readings are untouched.

Visual spec (Tailwind, token-only — no `text-gray-*`, `border-gray-*`, `bg-gray-*` or hard-coded hex):

- Root: `flex justify-center px-4 py-2.5`, no `border-b`; the old centered sentence and the underlined-link class are gone.
- Capsule: `inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border border-border/60 bg-card/80 p-1 shadow-sm`.
- Count chip (rendered in `page` and `local`): `inline-flex h-7 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs text-muted-foreground`. Contents: a lucide `History` icon at 14px; an `sr-only` `t('session.messages.showingOf', { shown, total })`; a visible `tabular-nums` reading `{shown} / {total}` with the numerator in `font-semibold text-foreground`; and a 34px × 3px progress track (`rounded-full bg-border/70`, inner `rounded-full bg-primary/85` at `shown / total`). The track carries `role=\"progressbar\"`, `aria-valuemin={0}`, `aria-valuemax={total}`, `aria-valuenow={shown}` and an `aria-label` from the same `showingOf` string.
- Divider: `h-4 w-px bg-border`.
- Primary button (`page`: `Load earlier messages`; `local`: `Show earlier messages`): `inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-xs font-semibold text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring` plus a lucide `ArrowUp` at 14px. The arrow is decorative (`aria-hidden`), so the button's accessible name is unchanged.
- Secondary button (`page`: `Load all messages ({total})`; `local`: `Show all messages`): `inline-flex h-7 items-center rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`.
- `loading`: keep the count chip from the last reading, the divider, then a 13px spinner + `t('session.loading.olderMessages')`; render no buttons. The capsule keeps roughly the page-state width instead of collapsing.
- `loadAllJustFinished`: prepend a small green chip (`Check` icon + `t('session.messages.allLoaded')`) inside the capsule, then the count chip and the `local` controls; do not drop the count (the sr-only phrase and the visible reading stay).
- Mobile (< 480px): the capsule becomes a two-row rounded-2xl card — count/check row full width centred, primary and secondary on the next row — without truncating either label. Use a responsive variant such as `max-[480px]:w-full max-[480px]:flex-col max-[480px]:items-stretch max-[480px]:rounded-2xl` plus `max-[480px]:w-full` on the count chip.
- Dark mode: token-only classes; the capsule uses `card`/`muted`/`border`/`accent` and inherits the dark tokens.

The approved prototype (design reference for the human, not a file the worker needs to read): `prototypes/older-history-bar.html` (Option A) and `prototypes/older-history-bar-preview.png`.

## Plan

1. Update `src/modules/chat/tests/olderHistoryBar.test.tsx` first and watch it red against the current component: add assertions for `[data-older-history-count]`, `[data-older-history-progress]`, the visible `{shown} / {total}` reading, the progressbar's `aria-valuenow` / `aria-valuemax`, the two-button names, the `loading` count-chip-with-no-buttons shape, and the `exhausted` marker-without-chip shape. Keep the existing state-table and `shown <= total` assertions.
2. Rewrite only the visual layer of `src/modules/chat/transcript/OlderHistoryBar.tsx` to the capsule spec. Do not change props, the selector, `selectOlderHistory`, `useChatSessionState`, the scroll controller, or any i18n key; reuse `showingOf`, `loadEarlier`, `loadAll`, `showEarlier`, `showAll`, `allLoaded`, `loading.olderMessages`.
3. Run the unit file, `npm run typecheck`, `npm run lint`, and the architecture ratchet. `OlderHistoryBar.tsx` stays below 800 lines and the ratchet baseline is not edited.
4. Extend `e2e/transcript-prefetch.spec.ts` with a `capsule dark and mobile` case on the same seeded long session: assert exactly one marker, navigate in dark colour scheme, capture `docs/evidence/older-history-bar/capsule-page-dark.png`, resize to 390×844, assert both button names are visible, capture `docs/evidence/older-history-bar/capsule-mobile.png`. The existing `one older history control` case keeps regenerating `page.png` / `local.png`.
5. Run `npx playwright test e2e/transcript-prefetch.spec.ts -g "one older history control"` and `-g "capsule dark and mobile"` against the isolated instance / worktree dev server.
6. Update `docs/evidence/older-history-bar/readings.md` with the new visible readings (page, local, dark, mobile) and the command list; confirm the four screenshots are non-empty.
7. Before exiting, merge `develop`, run the same anti-drift Touches check the driver runs, and commit on the task branch. Do not hand-edit the task checkboxes; record AC via the ABI.

## AC

- [x] Unit structure and states: `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` exits 0. In `page` and `local` the test asserts exactly one `[data-older-history]`, exactly one `[data-older-history-count]`, exactly one `[data-older-history-progress]`, exactly two `button`s with the existing names, a visible reading matching `{shown} / {total}`, and the sr-only `Showing {shown} of {total} messages` phrase. In `loading` it asserts the count chip remains, `[data-older-history-progress]` is absent or carries the frozen count, and zero buttons. In `exhausted` it asserts the marker, zero buttons and no `[data-older-history-count]`. The red baseline is recorded before the component rewrite (the new markers/assertions fail on the current bar).
- [x] Progress clamp: the same unit file keeps the 355-held / 314-persisted fixture and asserts `[data-older-history-progress]` has `aria-valuenow=\"314\"` and `aria-valuemax=\"314\"`, that the root's `textContent` never contains `355 of 314`, and that `data-older-history-shown` is `314`.
- [x] Visual contract greps: `grep -n \"underline\" src/modules/chat/transcript/OlderHistoryBar.tsx` returns 0; `grep -nE \"text-gray-|border-gray-|bg-gray-\" src/modules/chat/transcript/OlderHistoryBar.tsx` returns 0; `grep -n \"data-older-history-count\\|data-older-history-progress\\|tabular-nums\\|History\\|ArrowUp\" src/modules/chat/transcript/OlderHistoryBar.tsx` shows the capsule structure and lucide icons.
- [x] Contract preservation: `grep -rn \"data-older-history\" src/modules/chat src/modules/chat-session` shows the production render point only in `OlderHistoryBar.tsx`; `grep -rn \"data-has-older-page\" src e2e` returns 0; `grep -rn \"visibleMessageCount\\|INITIAL_VISIBLE_MESSAGES\\|loadEarlierMessages\" src` returns 0; `grep -rn \"showingLast\" src/modules/chat src/modules/i18n/locales` returns 0.
- [x] E2E page/local: `npx playwright test e2e/transcript-prefetch.spec.ts -g \"one older history control\"` exits 0 against the real app/server fixture; it still asserts one marker in `page`, the `Load all` transition to `local`, zero history requests on `Show earlier`, and captures `docs/evidence/older-history-bar/page.png` and `local.png` with the capsule.
- [x] E2E dark/mobile: `npx playwright test e2e/transcript-prefetch.spec.ts -g \"capsule dark and mobile\"` exits 0; it asserts one marker and both button names visible, captures `docs/evidence/older-history-bar/capsule-page-dark.png` (dark colour scheme) and `capsule-mobile.png` (390×844 viewport), and the mobile capture shows the two-row card without truncated labels.
- [x] Gates: `npm run typecheck` exits 0; `npm run lint` exits 0; `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` exits 0; `OlderHistoryBar.tsx` stays below 800 lines and `server/shared/tests/architecture-ratchet.baseline.json` is unchanged.
- [x] Evidence files: `test -s docs/evidence/older-history-bar/page.png && test -s docs/evidence/older-history-bar/local.png && test -s docs/evidence/older-history-bar/capsule-page-dark.png && test -s docs/evidence/older-history-bar/capsule-mobile.png` exits 0; `docs/evidence/older-history-bar/readings.md` records the page/local/dark/mobile visible readings and the commands that produced them.

## DoD

A real long-session page in the isolated instance (or the worktree dev server) shows the History capsule at the top of the transcript: a count chip with a `History` icon, a tabular `{shown} / {total}` reading and a 3px progress track; a primary outlined pill with an up-arrow reading `Load earlier messages` (or `Show earlier messages` in `local`); and a ghost `Load all messages (N)` (or `Show all messages`). The old centered gray sentence, the blue underlined links and the literal dot separator are gone. There is still exactly one `[data-older-history]`, the bar is still inline and non-sticky, `loading` keeps the count and shows a spinner with no pressable button, and `exhausted` is invisible. The dark-mode and 390px-wide captures render correctly, with the two-row card and no truncated labels. The page/local/dark/mobile screenshots and the readings are in `docs/evidence/older-history-bar/` (repo-relative) and match the approved Option A prototype; unit-test green alone is not completion.

## ADR-007

该轴仍暗,理由:本任务只重写 OlderHistoryBar 的视觉层并补测试/截图，不新增模块目录、不新增跨包导入边，目录级 SCC 读数不变。

## Touches

- tasks/gap-older-history-bar-visual-refinement.md (self)
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat/tests/olderHistoryBar.test.tsx
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-bar/page.png
- docs/evidence/older-history-bar/local.png
- docs/evidence/older-history-bar/capsule-page-dark.png (new)
- docs/evidence/older-history-bar/capsule-mobile.png (new)
- docs/evidence/older-history-bar/readings.md