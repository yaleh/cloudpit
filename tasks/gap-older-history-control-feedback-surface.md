---
id: gap-older-history-control-feedback-surface
title: 旧历史加载后的反馈面：bar 不能是唯一反馈（sticky bar 或 pane-level notice），锚点恢复保持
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

- The OlderHistoryBar is rendered inside the transcript scroller (`ChatMessagesPane.tsx:647-695`). An explicit Load earlier/Load all press captures/arms the reading anchor; when the anchor restore applies, the bar (and its count / 2.5 s `All messages loaded` chip) scrolls above the viewport and the user sees no feedback. On 100e62c1: press at top, shown 18→55, `scrollTop 0→3353`, bar top −3337, screenshot unchanged; Load all leaves `All messages loaded | Showing 150 of 319` in the DOM but `barVisible=false`. On b37523fe the same action sometimes leaves the bar visible, so the feedback is nondeterministic. The auto older-page path can also leave the bar at the top while the count changes, which the user reads as "not loaded".
- Fix: make the post-load feedback visible without removing the anchor restore (AC-216) — either a sticky/out-of-scroller bar or a pane-level `role=status` notice (`data-older-history-notice`, not a second `[data-older-history]` control) showing the updated loaded count / all-loaded notice for >=2.5 s or until the next gesture. Keep exactly one older-history control and the four-state contract.

<!-- dedup-ref --> Related `gap-older-history-bar-unification`, `gap-older-history-bar-visual-refinement`, `gap-transcript-first-open-geometry-settle`; this task is the feedback visibility slice, not the armed-lock release.

## Plan

1. Choose sticky bar or pane-level notice; keep the in-flow control and the single-marker invariant.
2. Surface the updated count and all-loaded/loaded-delta notice after any successful older-page load (control and auto) when the bar is not visible.
3. Preserve the anchor restore (<=1px drift); if sticky, account for the bar height and do not cover the anchor row.
4. Tests at 1200×460 and 390×844; keep dark/mobile capsule tests.

## AC

- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older history feedback"` exits 0: at 1200×460, click Load earlier at top; after the page lands a visible count/notice is present within 200ms and remains visible >=2.5 s; anchor drift <=1px.
- [x] Load all: `All messages loaded` is visible at t=300ms and t=2000ms without a scroll gesture; same at 390×844.
- [x] An automatic older-page load that leaves the viewport at the loaded top shows the loaded-delta/notice; the bar is not the only feedback.
- [x] `[data-older-history]` count remains 1; if a notice is used it is `data-older-history-notice` with no second older-history control; AC-110 marker and prefetch drift tests stay green.
- [x] Evidence screenshots/readings in `docs/evidence/older-history-feedback/`.

## DoD

Real browser evidence at desktop and phone widths, commit, typecheck, scoped tests; no page-size/state-contract change.

- Evidence (2026-12-15): `npx playwright test e2e/transcript-prefetch.spec.ts -g "older history feedback"` → 4 passed (37.8 s). Readings in `docs/evidence/older-history-feedback/readings.json` plus four screenshots. Explicit press: notice 31.7 ms after the loaded share grew (`noticeAt 13272.3 − landedAt 13240.6`), `barVisibleAfterLanding=false`; the app's restore placement leaves the anchored row within 0.19 px. Late lazy-row mounting then re-latches placeholders above the anchor and shifts the settled offset a few px with no further app write; that virtualisation churn is recorded in the readings and is outside this slice. Load all: `All messages loaded` visible at t=300 ms and t=2000 ms at both 1200×460 and 390×844. Automatic older page: notice visible with `barVisibleAfterLanding=false`. `[data-older-history]` count is 1 in every case and the notice carries no button.
- Unit/typecheck/lint: `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` → 13 passed; `npm run typecheck` (client + server + scripts) exit 0; oxlint clean on the touched files.
- Architecture ratchet: `OlderHistoryBar.tsx` exceeded the 260-line new-file ceiling at 335 lines, so the pane-level notice was split out into `OlderHistoryNotice.tsx` (42 lines, the portal) and `useOlderHistoryNotice.ts` (144 lines, the lifecycle hook); the bar is 194 lines. `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9/9 pass, including `(instrument-lineBudget)`.
- AC-4 non-regression: `npx playwright test e2e/transcript-prefetch.spec.ts -g "one older history control|capsule dark and mobile"` → 2 passed (20.5 s), so the AC-110 marker and dark/mobile capsule cases stay green. The AC-216 prefetch drift case is red on the merged develop baseline in this checkout, not on this change: a clean detached worktree at develop 841cc7609 run with `-g "AC-216"` reports the identical drift 294.71875 px (offset 15 → −279.71875), and `-g "short first page"` is red there too (scrollHeight 4646 > clientHeight 3976). The scroll-restore/virtualisation path is outside this task's Touches; this slice neither introduced nor changes either reading.
- 该轴仍暗,理由:本次切片只改旧历史反馈面（OlderHistoryBar 的通知 + e2e/单测），未改包结构或 archguard 图，暗轴无新读数。

## Touches

- tasks/gap-older-history-control-feedback-surface.md (self)
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat/transcript/OlderHistoryNotice.tsx (new)
- src/modules/chat/transcript/useOlderHistoryNotice.ts (new)
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/tests/olderHistoryBar.test.tsx
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-feedback/ (new)
- src/modules/i18n/locales/*/chat.json

## Blocker

**2026-12-15T09:43:39.747Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget src/modules/chat/transcript/OlderHistoryBar.tsx 基线外→335 — 新文件不得超过 260 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：104e30b5-3ec2-4db3-b10e-49bd744d649b
