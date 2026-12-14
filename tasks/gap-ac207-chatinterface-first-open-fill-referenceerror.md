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

- [ ] `npx tsc --noEmit -p tsconfig.json` 在 gate 度量的 checkout 上退出 0：不再有 `TS2552: Cannot find name 'setFirstOpenFillActive'`，也不再在 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 报 `Property 'isFirstOpenFillActive' is missing`。
- [ ] `npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"` 在同一 checkout 上退出 0；stdout 的 `[AC-207] collapsed` 读数满足 `rows < 12` 且 `heightPx < 556`，同行的 positive control 满足 `rows >= 24` 且 `heightPx >= 1112`（spec 的 `PRE_MERGE_BASELINE_ROWS/PX` 常量不变）。
- [ ] 同一次运行里固定夹具会话 `/session/e2e-work-segment` 真的画出 `.chat-messages-pane .chat-message`（`:262` 的 wait 通过），且浏览器 console 不再出现 `The above error occurred in the <ChatInterface>` 或 `setFirstOpenFillActive is not defined`；trace 中 `An error occurred while loading the chat interface.` 的错误边界页不再复现。
- [ ] 同一次运行证明 reading (ii)：侧栏真实搜索命中 `message-assistant-seg-tool-4` 段内成员后，恰好该段展开（其他段仍折叠），命中成员不是段首行，且其 rect 完整落在 `.chat-messages-pane` 视口内。
- [ ] 两种假形态仍可判红：把片段改回一行一块时 reading (i) 的红、关掉搜索命中自动展开时 reading (ii) 的红，两条负控制各留一次运行记录（临时开关须恢复）。

## DoD

gate 实际度量的 checkout 上 `npm run typecheck` 全绿且 AC-207 命令退出 0：本任务记录命令、退出码、`[AC-207]` stdout 行与 Playwright 摘要，以及命中成员落在视口内的几何读数。修复以补全 first-open fill 的状态接线完成，不丢弃并行 WIP；`git grep setFirstOpenFillActive` 与 tsc 均不再留下未声明引用，且在同一修复后的树上重跑同一条命令可复现通过。

## Touches

- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat-session/tests/chatSessionController.test.ts
- e2e/transcript-work-segments.spec.ts
- tasks/gap-ac207-chatinterface-first-open-fill-referenceerror.md
