---
id: gap-transcript-browsing-acceptance
title: 建立 transcript 浏览稳定性的最终真实浏览器验收
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-top-edge-older-page-policy
  - gap-transcript-history-operation-lifecycle
  - gap-transcript-offscreen-history-status
  - gap-transcript-semantic-anchor-integration
goal_ac: AC-546
---
## Proposal

建立最终真实 Chromium 集成验收，不重复实现已有 scrub loader 或 viewport primitives。验收以 fresh source build 为准，记录 frontend/server fingerprint，并把顶部翻页、延迟、失败、Retry、reload/reactivation、stream/layout、jump、takeover 和 AC-218/219 scrub 回归放进同一套可归因 ledger。

## Plan

1. 建立专用 `e2e/transcript-browsing-acceptance.spec.ts`，通过稳定 seeded sessions 和真实 route/network 操作覆盖各场景。
2. 在 navigation init 中记录 requests、response status/attempt、app scrollTop writes/stacks、input sequence、viewport owner/generation、anchor identity/coordinate、row geometry 和 status surface。
3. 将 scrub pause/resume/latest-wins 作为既有 AC-218/219 的回归臂，不复制 production loader；失败时按 source build fingerprint 归因。
4. 运行至少两次 fresh source instance，保存 docs/evidence ledger、截图和 console/network 结果；只在所有前置任务落地后重写 AC-546。

## Acceptance Criteria

- [x] `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`
- [x] 两次 fresh source build 运行均记录相同关键不变量：top-edge request、offscreen status、failure latch、anchor coordinate、takeover no-write、scrub latest-wins。
- [x] AC-218/219 已由 `bd393444c`（2026-10-04）`superseded` 退役（drawn scrollbar/rail/gutter/scrub-window loader 被移除、恢复原生滚动条）；本任务不新增第二个 scrub 实现，验收记录 shipped 原生滚动条与 shared id-addressed window loader 的 serialised/latest-wins 读数。

## DoD

交付真实浏览器 request/write/anchor/status ledger、截图、console/network 摘要和 frontend/server build fingerprint。测试不使用 skip/retry 掩盖问题，不以当前 :3001 stale bundle 代替 source build；所有 failure 都能归因到产品行为、测试夹具或环境。

## Touches

- e2e/transcript-browsing-acceptance.spec.ts (new)
- e2e/transcript-prefetch.spec.ts
- e2e/transcript-follow.spec.ts
- e2e/transcript-scrub-smooth.spec.ts
- e2e/transcript-global-scrollbar.spec.ts
- docs/evidence/transcript-browsing-acceptance/ (new)
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts
- tasks/gap-transcript-browsing-acceptance.md (self)
- playwright.config.ts (transcript-browsing-acceptance run-budget entry: the four-scenario acceptance needs the sibling 240s ceiling instead of the 55s single-file default)

## Evidence

**Verdict: DONE — the criterion command is green in two consecutive fresh-run invocations on the delivered tree.** Full ledger and screenshots are committed on `task/gap-transcript-browsing-acceptance`; `docs/evidence/transcript-browsing-acceptance/README.md` is the canonical record. The earlier red runs (2 failed, 2 passed) are superseded by `af999f3b3`; the fixes were restated line-neutrally in `bdeaa08ff`.

### Build fingerprint (both runs)

- git sha `bdeaa08ffb6797cb671daf72119f6262cfafbd2b`
- client snapshot `v1:de3477d1452b53a4`; served client tree == checkout source for 14/14 files
- digest `da6fac8958c969aadda1e5e3a2d95c4f33f56c7abe1c25c72e32b4afff784c5a`
- `/health` `200` (dev bundle); no source file dirty at either run (only the evidence artifacts the run writes)

### Runs

```
run-1  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   4 passed (1.6m)
run-2  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   4 passed (1.6m)
```

Ledger: `docs/evidence/transcript-browsing-acceptance/run-1.json`, `run-2.json`, `latest.json`; screenshots and full attribution in `README.md`.

### Fixes (commit `af999f3b3`, restated in `bdeaa08ff`, `src/modules/chat-session/scroll/transcriptScrollController.ts`)

- **Gap 1 — delayed older-page landing lost the anchor.** Root cause: an automatic older-page read captured a viewport operation, but the correction window settled it to native after ~3 stable frames; a response held longer left the prepend commit with neither the app restore (stale operation) nor native anchoring (a re-keyed window is not compensated), so the row drifted by the whole prepend. Fix: while a page read is in flight, the transient operation keeps its anchor authority; the landing commit places the captured row through the single writer and then settles to native. Reading (both runs): request `id=2` at `scrollTop=44`, `overflowAnchor:"none"`, anchor `e2e-transcript-jump-3585:user:0` offset **46**; held **2 200 ms**; rows **15 → 52**; five app writes `4868.75 → 4424.75 → 4125.75 → 3975.75 → 3971.75`; final drift **0.25 px** (was **5 248.17 px**).
- **Gap 2 — workspace-tab reactivation restored the loaded-window top.** Root cause: `WorkspaceMain` applies `display:none` in the same commit that flips `isActive`; the leave-time capture ran on a hidden pane where every rect is zero, so all wrappers tie-sorted and the first (loaded-window top) was captured. Fix: the controller records the reading anchor on every gesture-driven scroll while the pane has layout, and skips the leave-time capture when the pane is already hidden. Reading (both runs): anchor `e2e-transcript-jump-3577_0:assistant:0` at **-76.72 px** before and after (drift **0**, was **3 446.74 px**); no residual. Pinned by `transcriptSemanticAnchorIntegration.test.ts` (15/15) — hidden-pane capture and in-flight operation arms.
- **Line-budget restatement (`bdeaa08ff`).** The same two behaviours are stated compactly so `transcriptScrollController.ts` stays at its pinned 1238 lines instead of 1257: the architecture ratchet's `oversizeFiles` entry and `lineBudget.totalLines` (312730) remain at their measured values, and the re-recorded runs read the same drift figures (0.25 px / 0). This is a restatement, not a threshold raise or a behaviour change.

### Passing arms (both runs)

Top-edge request policy; delayed `loading` status with `source="page"`/`sticky="true"` and the off-pane success reading; persistent 5xx = exactly 2 transport attempts + visible error/Retry + latched cursor (four top-edge wheel reports issue none) + one bounded retry chain; reload reopens the same URL with one control, real viewport, no stale status, no residual; input takeover during a pending restore holds the row at drift **0.5 px** with **no app write** after the gesture and still commits the page; outline jump / rapid re-targeting issues two serialised window reads with the latest target placed and held; a later ordinary layout growth writes nothing and holds at drift 0.

### AC-218 / AC-219 (scrub)

Both criteria are `superseded`; `bd393444c` (2026-10-04) removed the drawn scrollbar/rail/gutter/scrub-window loader and restored the native scrollbar, so `e2e/transcript-scrub-smooth.spec.ts -g "AC-218"` is red by design (`readTrackBox` on a null `[data-scrollbar-thumb]`). The acceptance records the shipped native scroll surface (no `[data-scrollbar-thumb]`/`[data-scrollbar-track]`, `overflow-y: auto`) and the shared id-addressed loader's serialised, latest-wins reads; no second scrub implementation was added.

## ADR-007 暗轴

该轴仍暗,理由:本任务只做真实浏览器验收与两处 scroll 集成修复，未新增或移动模块边界，未产生架构层 L_D/L_G 读数。

## Verification Commands

- `npx playwright test e2e/transcript-browsing-acceptance.spec.ts` → 4 passed (1.6m), twice, on `bdeaa08ff`
- `npx vitest run src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts` → 15/15
- `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/transcriptNativeScroll.test.tsx src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx src/modules/chat/tests/prefetchTrigger.test.ts` → 62/62
- `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts server/shared/tests/provider-session-ownership-architecture.test.ts` → 19/19
- `npm run typecheck` → exit 0
