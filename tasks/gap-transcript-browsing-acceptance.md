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

## AC

- [ ] `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`
- [ ] 两次 fresh source build 运行均记录相同关键不变量：top-edge request、offscreen status、failure latch、anchor coordinate、takeover no-write、scrub latest-wins。
- [ ] AC-218/219 既有 scrub 规范仍通过；本任务不新增第二个 scrub 实现。

## DoD

交付真实浏览器 request/write/anchor/status ledger、截图、console/network 摘要和 frontend/server build fingerprint。测试不使用 skip/retry 掩盖问题，不以当前 :3001 stale bundle 代替 source build；所有 failure 都能归因到产品行为、测试夹具或环境。

## Touches

- e2e/transcript-browsing-acceptance.spec.ts (new)
- e2e/transcript-prefetch.spec.ts
- e2e/transcript-follow.spec.ts
- e2e/transcript-scrub-smooth.spec.ts
- e2e/transcript-global-scrollbar.spec.ts
- docs/evidence/transcript-browsing-acceptance/ (new)
- tasks/gap-transcript-browsing-acceptance.md (self)
- playwright.config.ts (transcript-browsing-acceptance run-budget entry: the four-scenario acceptance needs the sibling 240s ceiling instead of the 55s single-file default)

## Evidence

**Verdict: NOT DONE — the acceptance is red on two real product gaps, in both fresh runs.** The spec, the two-run ledger and the screenshots are committed on `task/gap-transcript-browsing-acceptance`; all three AC boxes are deliberately left unchecked because the criterion command exits non-zero.

### Build fingerprint (both runs)

- git sha `1d6f96a3b6db5ddd59d730526136c4acec9c16de`
- client snapshot `v1:56dcce6a53d0783b`; served client tree == checkout source for 14/14 files
- digest `4461f81acb52ab6967721fe52f913a2dd9721f6b3313c192c5259a49ed55071a`
- `/health` `status: ok` (dev bundle)

### Runs

```
run-1  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   2 failed, 2 passed (57.2s)
run-2  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   2 failed, 2 passed (53.4s)
```

Ledger: `docs/evidence/transcript-browsing-acceptance/run-1.json`, `run-2.json`, `latest.json`; screenshots and full attribution in `docs/evidence/transcript-browsing-acceptance/README.md`.

### Gap 1 — a delayed older-page landing loses the reading anchor (AC-546 "delay")

- Request `id=2` issued at `scrollTop=44`, `overflowAnchor="none"`, anchor `e2e-transcript-jump-3585:user:0` at offset 46px; response held 2.2s; drawn rows 15→52, `scrollHeight` 1560→6892, `scrollTop` stayed 44, **no app pane write** after the request; the anchored row ended at 5377.53px (drift 5331.53px run-1 / 5248.17px run-2).
- Control: the same walk with a 1.5s hold passes (drift 0.25px, five restore writes from `transcriptScrollController.place`). The boundary is the finite app-owned authorization window: after it settles to native, the commit gets neither the app restore nor native anchoring.
- Attribution: product — `transcriptRestoreAnchor.placeRestoreAndHold` / `transcriptScrollController`'s `isOperationCurrent` gate vs the app-owned `overflow-anchor` window. Not the fixture (request, commit and row growth are real and recorded).

### Gap 2 — workspace-tab reactivation restores the loaded-window top (AC-546 "reactivation")

- App writes `scrollTop = 90` from `transcriptRestoreAnchor.restoreReadingAnchorBounded`; captured row `e2e-transcript-jump-3577_0:assistant:0` moves from -76.8px to +3369.94px (drift 3446.74px in both runs); pane is at the loaded-window top, no residual.
- Attribution: product — `WorkspaceMain` applies `display:none` to the Chat view in the same commit that flips `isActive` false, so `captureTranscriptSemanticAnchor` runs on a hidden pane (all rects zero; tie-sort selects the first wrapper = loaded-window top). `transcriptSemanticAnchorIntegration` flips `isActive` without the `display:none` coupling, so the real path was never exercised.

### Passing arms (both runs)

Top-edge request policy; delayed `loading` status with `source="page"`/`sticky="true"` and the off-pane success reading; persistent 5xx = exactly 2 transport attempts + visible error/Retry + latched cursor (four top-edge wheel reports issue none) + one bounded retry chain; reload reopens the same URL with one control, real viewport, no stale status, no residual; outline jump / rapid re-targeting issues two serialised window reads with the latest target placed and held.

### AC-218 / AC-219 (scrub)

Both criteria are `superseded`; `bd393444c` (2026-10-04) removed the drawn scrollbar/rail/gutter/scrub-window loader and restored the native scrollbar, so `e2e/transcript-scrub-smooth.spec.ts -g "AC-218"` is red by design (`readTrackBox` on a null `[data-scrollbar-thumb]`). The acceptance records the shipped native scroll surface (no `[data-scrollbar-thumb]`/`[data-scrollbar-track]`, `overflow-y: auto`) and the shared id-addressed loader's serialised, latest-wins reads; no second scrub implementation was added. The literal AC-218/219 clause cannot pass without re-introducing the retired mechanism.

### Next actions (blocking)

1. Gap task for Gap 1 (slow older-page commit must restore the anchor / keep native anchoring armed through the commit).
2. Gap task for Gap 2 (capture the reading anchor before the Chat view is hidden; extend the integration test with the `display:none` coupling).
3. Re-run this acceptance; tick the ACs only when the command is green twice.
