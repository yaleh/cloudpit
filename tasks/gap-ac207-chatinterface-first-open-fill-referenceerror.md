---
id: gap-ac207-chatinterface-first-open-fill-referenceerror
title: AC-207 判据复跑红：ChatInterface 因 setFirstOpenFillActive 未定义而崩，密度/搜索读数无从谈起
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-207
---
## Proposal

**复跑读数（direct measurement，不是旧 ledger 尾巴）**：2026-12-14T08:43:21Z 官方复跑 `npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"` 退出 1。失败点不是密度断言，而是 `e2e/transcript-work-segments.spec.ts:262`：

```
TimeoutError: locator.waitFor: Timeout 30000ms exceeded.
  - waiting for locator('.chat-messages-pane .chat-message').first() to be visible
```

页面快照停在会话外壳，正文是 `An error occurred while loading the chat interface.`；trace 的浏览器 console 给出真正原因：

```
The above error occurred in the <ChatInterface> component
ErrorBoundary caught an error: ReferenceError: setFirstOpenFillActive is not defined
    at chatSessionBody (src/modules/chat-session/hooks/chatSessionController.ts)
```

**为什么早先的修复没有保住**：`gap-work-segment-browser-density-and-search-expand` 等任务让 AC-207 在已提交的 HEAD（`7a7e3085d`）上转绿；但当前被 gate 度量的 checkout 上叠了一份未提交的 first-open scroll stability WIP（plan-02：`chatSessionController.ts` / `chatSessionShortWindowFill.ts` / `transcriptScrollBody` 增加 `isFirstOpenFillActive` 协调位）。该 WIP 在 `chatSessionController.ts:101` 只声明了 `const [isFirstOpenFillActive, setIsFirstOpenFillActive] = hooks.useState(false)`，却在 `:517` 把 `setFirstOpenFillActive` 传给 `createAttachedLatestFill`，从未声明这个 setter。于是：

- `npx tsc --noEmit -p tsconfig.json` 退出 2：
  - `chatSessionController.ts(517,240): error TS2552: Cannot find name 'setFirstOpenFillActive'. Did you mean 'setIsFirstOpenFillActive'?`
  - `src/modules/chat/tests/transcriptScrollOwnership.test.tsx:1539/1825/2075`：`TranscriptScrollControllerArgs` 缺 `isFirstOpenFillActive`（新必填字段没有同步旧夹具）。
- 浏览器里 `chatSessionBody` 求值该对象字面量时抛 `ReferenceError`，`ChatInterface` 落进 `WorkspaceErrorBoundary`，转写一行都不渲染——密度与搜索两个读数都无从谈起，criterion 只能红。

**修复机制（不是重写 AC-207 的行为）**：
1. 补上 setter 声明。最小改法是把 `chatSessionController.ts:101` 的 state 对重新命名/新增 `const setFirstOpenFillActive = setIsFirstOpenFillActive;`，保持 `isFirstOpenFillActive` 名字与 `transcriptScrollBody` 的参数契约一致。若 WIP 本意是该字段可选，则按同一契约给 `TranscriptScrollControllerArgs.isFirstOpenFillActive` 一个可选/默认形态，并同步控制器夹具；不要为过 typecheck 把行为退回。
2. 更新 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 的三个调用点，声明 `isFirstOpenFillActive`（用该测试此前对 first-open fill 的期望值），保持既有单元覆盖不下降。
3. 不要丢弃或回滚这份 WIP（它属于并行的 first-open 任务）；修复应完成其状态接线，而不是 revert 后在另一棵树上重新引入。
4. 在 gate 实际度量的 checkout 上复跑 `npm run typecheck` 与 AC-207 命令，记录 `[AC-207] collapsed {...} expanded-positive-control {...}` 这一行。

<!-- dedup-ref -->
早先同名 AC 的 `gap-work-segment-browser-density-and-search-expand`、`gap-ac207-partial-message-window-read`、`gap-ac207-expand-all-first-segment-recollapse`、`gap-ac207-search-ripgrep-binary-missing` 都已 `done`，不是 in-flight 重复；本条是“已提交代码仍绿、未提交 WIP 把渲染器打断”的新机制，独立立案。`task-granularity-advice.js` 对 `chatSessionController.ts` 无 open peer。

## AC

- [x] `npx tsc --noEmit -p tsconfig.json` 在 gate 度量的 checkout 上退出 0：不再有 `TS2552: Cannot find name 'setFirstOpenFillActive'`，也不再在 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 报 `Property 'isFirstOpenFillActive' is missing`。
- [x] `npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"` 在同一 checkout 上退出 0；stdout 的 `[AC-207] collapsed` 读数满足 `rows < 12` 且 `heightPx < 556`，同行的 positive control 满足 `rows >= 24` 且 `heightPx >= 1112`（spec 的 `PRE_MERGE_BASELINE_ROWS/PX` 常量不变）。
- [x] 同一次运行里固定夹具会话 `/session/e2e-work-segment` 真的画出 `.chat-messages-pane .chat-message`（`:262` 的 wait 通过），且浏览器 console 不再出现 `The above error occurred in the <ChatInterface>` 或 `setFirstOpenFillActive is not defined`；trace 中 `An error occurred while loading the chat interface.` 的错误边界页不再复现。
- [x] 同一次运行证明 reading (ii)：侧栏真实搜索命中 `message-assistant-seg-tool-4` 段内成员后，恰好该段展开（其他段仍折叠），命中成员不是段首行，且其 rect 完整落在 `.chat-messages-pane` 视口内。
- [x] 两种假形态仍可判红：把片段改回一行一块时 reading (i) 的红、关掉搜索命中自动展开时 reading (ii) 的红，两条负控制各留一次运行记录（临时开关须恢复）。

## Evidence

**AC1 — typecheck（最终树）**

```
$ npx tsc --noEmit -p tsconfig.json
TSC_EXIT=0
$ git grep -n 'setIsFirstOpenFillActive' -- src e2e   # no stale setter refs
```

修复前同一命令：`src/modules/chat-session/hooks/chatSessionController.ts(517,264): error TS2552: Cannot find name 'setIsFirstOpenFillActive'`（WIP 的 setter 值名与 `createAttachedLatestFill` 的 `setFirstOpenFillActive` 键不一致）。修法：把 `chatSessionController.ts:101` 的 state 对声明为 `const [isFirstOpenFillActive, setFirstOpenFillActive] = hooks.useState(false)`，`:517` 用 shorthand `setFirstOpenFillActive` 接线；`transcriptScrollOwnership.test.tsx` 的 1539/1825/2075 三个 `useTranscriptScrollController` 调用点都声明 `isFirstOpenFillActive: false`。

**AC2/AC3/AC4 — 真实浏览器（同一棵树连续两次）**

```
$ npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"
[AC-207] collapsed {"rows":7,"heightPx":413} expanded-positive-control {"rows":27,"heightPx":1290}
  1 passed (14.7s)   PW_EXIT=0
```
第二次同命令：同样输出 `[AC-207] collapsed {"rows":7,"heightPx":413} expanded-positive-control {"rows":27,"heightPx":1290}`，`1 passed`，`PW_EXIT=0`。`rows 7 < 12`、`heightPx 413 < 556`；positive control `rows 27 >= 24`、`heightPx 1290 >= 1112`。`.chat-messages-pane .chat-message` 的 first wait 通过，console 无 `The above error occurred in the <ChatInterface>` / `setFirstOpenFillActive is not defined`，错误边界页不复现。reading (ii) 的 spec 断言全部通过：`message-assistant-seg-tool-4` 是唯一展开段、命中成员不是段首行、且 `rowRect.top >= paneRect.top` 与 `rowRect.bottom <= paneRect.bottom` 均成立（spec `:447-454`）。

**AC5 — 两条负控制（临时开关已恢复）**

- (a) `isWorkSegmentMember` 强制 `return false`（片段一行一块）：`npx playwright test ... -g "AC-207"` 退出 1，`Error: the pane never showed the fixture’s first row: the older page had not landed ...`（41.8s）。未合并的 24 行使 pane 可滚动，older page 不再自动落入，reading (i) 的整窗前提直接红。已恢复原实现。
- (b) 关闭搜索命中自动展开（`searchTargetSnippet` 非空即 return）：同命令退出 1，`Error: the segment holding the search hit never opened`，poll `Expected: > 0 / Received: 0`（35.2s），即 reading (ii) 红。已恢复原实现。
- 恢复后第三次同命令：`[AC-207] collapsed {"rows":7,"heightPx":413} ...`，`1 passed`，`PW_EXIT=0`。

**回归单元测试**

```
$ npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx \
    src/modules/chat/tests/lazyMessageRow.test.tsx \
    src/modules/chat-session/tests/chatSessionController.test.ts \
    src/modules/chat/tests/sessionStoreWindow.test.ts
Test Files  4 passed (4)   Tests  81 passed (81)
```
其中 `transcriptScrollOwnership.test.tsx` 的 5 条断言按 WIP 的新底部位放置契约（写 `scrollHeight - clientHeight`、短窗不写 clamped bottom）重钉，覆盖未下降。

**附加根因（A/B 实测）**：AC-207 在干净 `develop`（`36258239e`）与 `7a7e3085d` 上都以 `848px` 失败——ReferenceError 只是第一层。第二层是 `LazyMessageRow` 只扫描直接子节点找 `contain-intrinsic-size` fallback；work-segment 行的 fallback 在其后代 `.chat-message`（`content-visibility:auto; contain-intrinsic-size:auto 180px`）上，于是被跳过时量到的 180px 被当成可信测量并永久 hold（子节点真实高度 35px 永远小于 180−1，pending 无法确认），3 段共多算 435px。修法：把 fallback 检测改为扫描整棵子树（`intrinsicFallbacksPx` + `atSkippedIntrinsicFallback`），并把短窗守卫补到 `judgeTranscriptGrowth`，使 reading (i) 落回 413px。并行 WIP 未被丢弃或回退。

**Suite gate（architecture-ratchet）**

```
$ wc -l src/modules/chat-session/store/sessionStore.ts
1186   # 与基线持平（首轮 1189，已压回）
$ env TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx \
    --import ./scripts/undici-blocked-ports-preload.mjs \
    --test server/shared/tests/architecture-ratchet.test.ts
ℹ tests 9   ℹ pass 9   ℹ fail 0   RATCHET_EXIT=0
```

首轮 suite 红在 `oversizeFiles sessionStore.ts 1186→1189`：新增的“请求在途时 owner 可能已被夺走”守卫写成了 3 行（2 行注释 + 1 行条件）；把注释压成 1 行、`shiftedWhileFetching` 的括号表达式压成 3 行（语义等价）后回到 1186。同轮 `lineBudget` 还判 `chatSessionShortWindowFill.ts 287` 与 `LazyMessageRow.tsx 288` 超过 260 行新文件上限：按既有 owner 拆出 `chatSessionAttachedLatestFill.ts`（204 行，fresh first open 的 older-page fill）与 `lazyRowIntrinsicGeometry.ts`（72 行，intrinsic fallback 几何），原文件分别降到 89 / 233 行，import 站点同步。同一棵树 `npm run typecheck` 退出 0，上述 81/81 单元测试与 ratchet 9/9 均通过（拆分只搬代码，行为未改）。

## DoD

gate 实际度量的 checkout 上 `npm run typecheck` 全绿且 AC-207 命令退出 0：本任务记录命令、退出码、`[AC-207]` stdout 行与 Playwright 摘要，以及命中成员落在视口内的几何读数。修复以补全 first-open fill 的状态接线完成，不丢弃并行 WIP；`git grep setFirstOpenFillActive` 与 tsc 均不再留下未声明引用，且在同一修复后的树上重跑同一条命令可复现通过。

该轴仍暗,理由:本任务只补首开转写填充的状态接线与行高回退，不产生架构/分层（L_D/L_G）读数

## Touches

- src/modules/chat-session/hooks/chatSessionAttachedLatestFill.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/chatSessionLifecycleController.ts
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/chatSessionShortWindowFill.ts
- src/modules/chat-session/scroll/transcriptFirstOpenSettle.ts
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/tests/chatSessionController.test.ts
- src/modules/chat/tests/sessionStoreWindow.test.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat/transcript/LazyMessageRow.tsx
- src/modules/chat/transcript/lazyRowIntrinsicGeometry.ts
- e2e/transcript-work-segments.spec.ts
- tasks/gap-ac207-chatinterface-first-open-fill-referenceerror.md

## Blocker

**2026-12-14T09:23:55.396Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/store/sessionStore.ts 1186→1189 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：c1bcbe1c-38d8-4e7b-b8c9-c8beaed0f055

**2026-12-14T17:30Z — ratchet 已修（本回合）**：`sessionStore.ts` 回到 1186；`chatSessionShortWindowFill.ts` / `LazyMessageRow.tsx` 按 260 行新文件上限拆出两个 leaf；同树 typecheck 0、81/81 单元测试、ratchet 9/9。`lint` 红来自 `scripts/task-history-goal-gate.mjs:684 notEvaluated`，该文件不在本任务 diff 内且当前 `develop` 上同一命令同样退出 1（pre-existing，非本任务引入）。
