---
id: gap-transcript-history-operation-lifecycle
title: 旧页读取建立可锁存的 operation 生命周期
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-top-edge-older-page-policy
goal_ac: AC-543
---
## Proposal

把 older-page read 的 accepted、loading、retrying、success、failed、aborted/stale、zero-progress 统一成可识别的 operation 生命周期。复用 `sessionHistoryPage` 的错误分类和单次 bounded retry，不在 dispatcher、controller、UI 再加第二套 retry。最终失败按 session、strategy、cursor/window revision 锁存；被动 scroll/proximity 不能重复开启同一失败 cursor，只有显式 Retry 创建新 request id 和 retry budget。

数据提交授权和 viewport correction 授权保持分离：同 session 的有效页可以按 store policy 合并，但用户 takeover 或 generation 变化后不得恢复旧 anchor。abort/session switch 不得呈现为失败。

## Plan

1. 建立 operation lifecycle 的纯状态测试，覆盖 transient fail-once、persistent 5xx、4xx/timeout、zero-progress、abort 和 session switch。
2. 在既有 history reader/store failure face 上增加 cursor/revision latch 与 request identity，移除任何会在 passive scroll 后重新触发失败读的路径。
3. 保留显式 control 的单槽 queue；Retry 清除旧 latch、创建新 request id，并让 UI/viewport 收到一致的 lifecycle snapshot。
4. 更新 older-page retry/loading e2e 和之前的 failure evidence，确认失败后无重复请求。

## AC

- [x] `npx vitest run src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts`
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older-page retry|loading manual intent"`
- [x] 同一失败 cursor 在 bounded retry exhausted 后被 passive scroll 锁住；显式 Retry 只开启一个新 request chain；abort 不变成 error。

## DoD

request ledger、attempt、cursor revision 和状态转移可复核；持续失败不会在页面顶部反复请求；显式 Retry 成功后 latch 清除；同 session 数据提交与 viewport restore 的授权分别可测试。

## Evidence

- AC1 `npx vitest run src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts` → `19 passed (19)`。纯 ledger 覆盖 accepted/loading/retrying/success、persistent 5xx latch、4xx/timeout 单次、zero-progress、abort、session switch、late-settle no-op；真实 store 覆盖 latch 后 automatic 读 0 次 transport、explicit Retry 恰 1 条新 chain（成功 attempt=1，再失败 attempt=2）、abort 不锁存。
- AC2 `npx playwright test e2e/transcript-prefetch.spec.ts -g "older-page retry|loading manual intent"` → `2 passed`。`older-page retry` 读数：`{"shownBefore":20,"totalBefore":4800,"rowsBefore":15,"automaticAttempts":2,"latchedAttempts":2,"retryAttempts":1,"rowsAfter":52}` —— 失败后 4 次顶部 wheel-up 未新增请求（automatic 2 → latched 2），显式 Retry 只发 1 个新 chain 并真实 prepend。`loading manual intent` 仍为 2 请求、推进两页。
- AC3 证据由上述两层共同给出：passive 锁存 = e2e `latchedAttempts` 不增 + store `automatic read at the latched cursor issues no transport request`；单新 chain = `retryAttempts:1` 与 requestId 1→2；abort 不变成 error = store 断言 `getOlderPageFailure === null`、`isOlderPageCursorLatched === false`、phase `aborted`。
- Typecheck: `tsc -p tsconfig.json --noEmit` 与 `tsc -p server/tsconfig.json --noEmit` 均通过；`architecture-ratchet` 9/9 与 `architecture-ratchet-pin-freshness` 4/4 通过（lineBudget total 312747→312746，只降不升；grandfathered `chatSessionController.ts` 725→724，因本任务把该文件一个跨行 if 收成一行）。pin 下调写进 `architecture-ratchet.baseline.json`，未走 `ARCHITECTURE_RATCHET_WRITE_BASELINE` 全量重录（该 seam 要求本轮 burn-down ≥1000 行，会拒绝 1 行的下调）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet-pin-freshness.test.ts` → `4 pass / 0 fail`；(freshness) lineBudget `<total>` pin=312746 measured=312746，violations=0。
- registry-bare-filename-scan 在本仓 not-applicable：RED 的唯一原因是 quay 插件 carrier `plugin/scripts/quay-deliver.ts` 不在 claudecodeui checkout（canary sample `supervisor-bus-identity.sh` 无处可载），非本任务改动所致；不造 carrier。
- 该轴仍暗,理由:本任务只改前端历史读取的 operation 状态机与 cursor 锁存，不新增领域数据或生成质量读数；架构层由 architecture-ratchet 全绿与 store 的无环 leaf import 承担。

## Touches

- server/modules/providers/list/claude/sessions/history.ts
- src/modules/chat-session/store/sessionHistoryPage.ts
- src/modules/chat-session/store/sessionHistoryOperation.ts (new)
- src/modules/chat-session/store/sessionOlderPageRead.ts
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/store/sessionStoreWindowCommands.ts
- src/modules/chat-session/store/sessionStoreHistoryCommands.ts
- src/modules/chat-session/scroll/olderPageDispatcher.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/index.ts
- src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts (new)
- src/modules/chat/tests/olderPageRetry.test.tsx
- e2e/transcript-prefetch.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-transcript-history-operation-lifecycle.md (self)

## Blocker

**2026-12-18T16:47:05.197Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312747 measured=312746 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts changed=-]
- 处理：本任务缩短了 grandfathered `chatSessionController.ts` 1 行（725→724），lineBudget total 相应 312747→312746；已在 `architecture-ratchet.baseline.json` 下调两个 pin 并通过 pin-freshness 4/4。
- run_id：wk-prod-anchor
- session_id：e00cc3ff-11ed-480a-a482-56c9904258cf
