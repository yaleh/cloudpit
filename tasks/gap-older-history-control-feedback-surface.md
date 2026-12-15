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

- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older history feedback"` exits 0: at 1200×460, click Load earlier at top; after the page lands a visible count/notice is present within 200ms and remains visible >=2.5 s; anchor drift <=1px.
- [ ] Load all: `All messages loaded` is visible at t=300ms and t=2000ms without a scroll gesture; same at 390×844.
- [ ] An automatic older-page load that leaves the viewport at the loaded top shows the loaded-delta/notice; the bar is not the only feedback.
- [ ] `[data-older-history]` count remains 1; if a notice is used it is `data-older-history-notice` with no second older-history control; AC-110 marker and prefetch drift tests stay green.
- [ ] Evidence screenshots/readings in `docs/evidence/older-history-feedback/`.

## DoD

Real browser evidence at desktop and phone widths, commit, typecheck, scoped tests; no page-size/state-contract change.

## Touches

- tasks/gap-older-history-control-feedback-surface.md (self)
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/tests/olderHistoryBar.test.tsx
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-feedback/ (new)
- src/modules/i18n/locales/*/chat.json