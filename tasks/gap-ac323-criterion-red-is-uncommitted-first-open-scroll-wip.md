---
id: gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip
title: AC-323 判据红在主检出的未提交 first-open scroll WIP（chatSessionController 状态接线未声明 ⇒
  ChatInterface ReferenceError，`.chat-messages-pane` 永不出现）；在 gate 的 treeSha
  上净树直跑证明被提交的树仍满足 AC-323，verification-only 归因入档并给出 WIP 归属 remedy
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-323
---
## Proposal

**复跑读数（本轮 direct measurement，不是台账尾巴）**：AC-323（`status: achieved`；GOAL-035 已 achieved、不再活跃、未声明 `long-term: true`）的 goal gate 在 `2026-12-14T17:33:43.502Z` 与 `2026-12-14T17:37:46.286Z` 两次以 exit 1 判红，`payload.treeSha` 都是 `01d63f197f57ce6464297e861923d3f351789248`（= 提交 `e711a66ed` 的 `^{tree}`）。reason 尾部逐字：

```
acceptance failed (exit 1) — … [truncated, 12300 chars of stdout omitted] e2e/voice-realtime-live-session-send.spec.ts:732:3 › voice realtime live session send › PC: entering Live Voice swaps out the composer, captures continuously through Mute and execution, and a send lands with no draft step e2e/voice-realtime-upload-fixture.spec.ts:1186:3 › voice realtime upload fixture › injecting a fixed-corpus fixture sends its instruction through the ordinary transcript, with no draft step 16 did not run
```

失败的第一现场不是 voice UI 断言，而是三份 spec 共用的首步 `.chat-messages-pane`。该 run 的 scratch 是 `~/.cache/quay-e2e-tmp/quay-e2e-2v6UkO/`，`test-results/` 下三份 `error-context.md`（composer-embedded `:1060:3`、live-session-send `:732:3`、upload-fixture `:1186:3`）全部停在同一个 30s 超时，页面快照正文是 `An error occurred while loading the chat interface.`：

```
Error: expect(locator).toBeVisible() failed

Locator: locator('.chat-messages-pane')
Expected: visible
Timeout: 30000ms
Error: element(s) not found
```

trace（`voice-realtime-live-sessio-21270-nd-lands-with-no-draft-step/trace.zip`）的浏览器 console 给出真正原因：

```
The above error occurred in the <ChatInterface> component
ErrorBoundary caught an error: ReferenceError: setFirstOpenFillActive is not defined
    at chatSessionBody (http://127.0.0.1:29471/src/modules/chat-session/hooks/chatSessionController.ts:323:240)
```

**机制**：主检出（branch `author`，gate 的 `evaluationRoot` = `/data/home/yale/work/claudecodeui`）叠着一份未提交的 first-open scroll stability WIP。立案时 `git status --porcelain` 有 20 项（`chatSessionController.ts`、`chatSessionScrollController.ts`、`useChatMessages.ts`、`scroll/transcriptScrollController.ts`、`scroll/useTranscriptScrollIntentListeners.ts`、`transcript/ChatMessagesPane.tsx`、`transcript/LazyMessageRow.tsx` 等 14 个 ` M` + `prototypes/` 与 5 个未跟踪源码/测试文件），且状态接线是断的：

```
$ npx tsc --noEmit -p tsconfig.json        # 2026-12-14T17:40Z 前后，主检出
src/modules/chat-session/hooks/chatSessionController.ts(436,29): error TS2304: Cannot find name 'gestureRef'.
src/modules/chat-session/hooks/chatSessionController.ts(528,240): error TS2552: Cannot find name 'setFirstOpenFillActive'. Did you mean 'isFirstOpenFillActive'?
TSC_EXIT=2
```

`chatSessionController.ts:101` 被改成 `const [isFirstOpenFillActive, setIsFirstOpenFillActiveState]`，但 `:528` 的 `createAttachedLatestFill(...)` 仍传旧名 `setFirstOpenFillActive`；`:436` 新增 `gestureRef.current.requestedOlderPage` 却未从 `scrollController` 解构 `gestureRef`（`scroll/transcriptScrollController.ts:508` 已把它放进返回值）。浏览器求值该对象字面量时抛 `ReferenceError`，`ChatInterface` 落进 `WorkspaceErrorBoundary`，转写面板整棵不渲染 ⇒ 三份 voice spec 的首步 30s 全超时，其余 16 条腿一律 `did not run`。

**树在被持续编辑（同一文件 1 分钟内漂移）**：`2026-12-14T17:40Z` 的 tsc 是上面两条未声明符号；`chatSessionController.ts` mtime 变为 `2026-12-14T17:41:19Z`；`17:42:02Z` 同一命令只剩 `src/modules/chat-session/hooks/chatSessionScrollController.ts(192,56): error TS2554: Expected 1 arguments, but got 2.`（前两条被 WIP 作者当场修掉，错误漂到下一个文件）。⇒ 这不是 AC-323 自身行为退化，而是 gate 在度量一个由另一会话实时编辑的共享工作树；只要 WIP 处于半改状态，`ChatInterface` 就在 ErrorBoundary 里，判据首步必然红。

**为什么早先的修复没有保住**：`gap-ac207-chatinterface-first-open-fill-referenceerror`（done，2026-12-14T12:57Z 落地）修的正是同一条状态接线（当时是 `setIsFirstOpenFillActive` / `setFirstOpenFillActive` 改到一半）。被提交的 HEAD 至今仍一致：`git show HEAD:src/modules/chat-session/hooks/chatSessionController.ts` 的 `:101` 是 `const [isFirstOpenFillActive, setFirstOpenFillActive]`，`createAttachedLatestFill(... setFirstOpenFillActive ...)` 同名。但并行的 first-open 流仍在主检出继续改这个文件：又一次把声明改名成 `setIsFirstOpenFillActiveState` 而漏改调用点，并新增 `gestureRef` 引用而漏加解构。台账也吻合：AC-323 在 `2026-12-13T18:20:19.894Z` 的 gate 上还是 `pass`（tree `f36f92de2b74018dfed66b7a776e061e57a79fcc`），次日 `17:33Z` 起才转红，两次红都停在同一个未提交 WIP 上。

**本条交付面（verification-only，不改 WIP/判据/宿主配置一个字节）**：在 gate 记录的 tree `01d63f19…`（提交 `e711a66ed`）的**净检出**上逐条直跑 AC-323 的三条命令，证明被提交的树仍满足 AC-323；把上面的崩溃栈、`.chat-messages-pane` 超时、tsc 未声明符号、gate 台账 `pass`→`fail` 序列与「该 WIP 无任务/提交认领」做成可复核读数；并写明 remedy 属于那份 WIP 的归属方：补全 `setFirstOpenFillActive` 的声明/调用一致、从 `scrollController` 解构 `gestureRef`，然后随 WIP 一起提交。本条**不**在主检出的未提交物上改代码，也不回滚它；若净检出直跑出现与 WIP 无关的残红，如实入档并另立任务，不得在本条里顺手改判据。

<!-- dedup-ref --> 机制去重读数：`grep -l '^goal_ac: *AC-323' tasks/*.md` 命中 25 份，**全部 `status: done`**；在飞（todo/ready/needs-human）认领 AC-323 的为 0。同机制的历史任务 `gap-ac207-chatinterface-first-open-fill-referenceerror`（AC-207）、`gap-ac173-ledger-red-is-uncommitted-composer-wip`、`gap-ac175-criterion-red-is-uncommitted-composer-wip`、`gap-ac175-criterion-red-is-mid-run-hmr-of-live-edited-main-checkout`、`gap-ac184-criterion-red-is-mid-run-hmr-of-live-edited-main-checkout` 都已 done，它们是「上一次修复没兜住 / 同一类未提交 WIP」的证据，不是重复立案。`task-granularity-advice --touches src/modules/chat-session/hooks/chatSessionController.ts --touches src/modules/chat-session/scroll/transcriptScrollController.ts --json` 的 `peers[]`/`mentions[]` 均为空 ⇒ separate。

## AC

- [x] AC1 在净检出上直跑 AC-323 判据：worktree 检出提交 `e711a66ed`（`git rev-parse HEAD^{tree}` = `01d63f197f57ce6464297e861923d3f351789248`，即两次 fail 的 gate treeSha），`git status --porcelain` 为空，逐条执行 criterion 的三条命令（`npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts`；`npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime`；`npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "`），三条均 exit 0；完成记录逐字给出每条摘要（Playwright `N passed` / `0 failed`、vitest `Tests  N passed`）、跑动窗口 `date -u` 与 worktree 的 `git rev-parse HEAD`。
- [x] AC2 归因读数入档（失败现场）：从 `~/.cache/quay-e2e-tmp/quay-e2e-2v6UkO/test-results/*/error-context.md` 逐字抄三份 `.chat-messages-pane` 30s 超时与页面快照 `An error occurred while loading the chat interface.`；从 trace 逐字抄 `ErrorBoundary caught an error: ReferenceError: setFirstOpenFillActive is not defined` 与其 `chatSessionBody (…/chatSessionController.ts:…)` 位置；并给出主检出当时 `npx tsc --noEmit -p tsconfig.json` 的退出码与未声明符号错误（立案时 `TS2552` at `(528,240)` + `TS2304` at `(436,29)`；`17:42:02Z` 复测已漂到 `chatSessionScrollController.ts(192,56) TS2554`）。若原读数到执行时已不可复现（WIP 作者继续改版），按不变量改写并记录当下的等价读数：任何 ChatInterface 挂载期异常 ⇒ 判据首个 `.chat-messages-pane` wait 超时且后续腿 `did not run`。
- [x] AC3 已提交树 vs 未提交 WIP 的机械对照：`git show e711a66ed:src/modules/chat-session/hooks/chatSessionController.ts | grep -n 'setFirstOpenFillActive'` 显示声明与 `createAttachedLatestFill` 调用点同名一致；`git show e711a66ed:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -n 'gestureRef,'` 显示 `gestureRef` 在 controller 返回值中可用；`git status --porcelain` 显示该文件在工作树里是 ` M`。三条读数逐字入档。
- [x] AC4 台账归因（机械）：用 `python3`/`jq` 读 `.quay/gate-events.jsonl`，打印 AC-323 最后三条 `gate=goal` 事件（`2026-12-13T18:20:19.894Z pass` tree `f36f92de…`；`2026-12-14T17:33:43.502Z fail` 与 `2026-12-14T17:37:46.286Z fail`，同 tree `01d63f19…`），并写明两次 fail 的 treeSha == `e711a66ed^{tree}`、而运行时实际服务的源码来自未提交工作树。
- [x] AC5 无归属读数：`grep -rl 'setIsFirstOpenFillActiveState\|beginSessionOpen\|transcriptViewportOperationOwner\|transcriptSemanticAnchor' tasks/ goals/ | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md'` 为空，且 `git log --all --oneline -S 'setIsFirstOpenFillActiveState' -- src/` 为空（证明该 WIP 没有任务/提交认领，remedy 只能交归属方）。
- [x] AC6 字节纪律：`git diff --name-only develop..HEAD` 只含 `tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md`；主检出的 WIP 文件在任务开始与结束时 `git hash-object` 相等（至少覆盖 `src/modules/chat-session/hooks/chatSessionController.ts`），未改 `src/**`、`e2e/**`、`playwright.config.ts` 一个字节。
- [x] AC7 诚实登记：完成记录的 Evidence 必须逐字写本轮之后 ledger 的 AC-323 尾巴；若仍为 `fail` 而净检出直跑为绿，写明「被提交的树满足 AC-323；台账红来自主检出未提交 WIP」，不得写成已通过，也不得用净检出的绿替代台账读数。

## DoD

- 判据本体（AC-323 的三条出货命令）在净检出（提交 `e711a66ed` / tree `01d63f19…`）上被真的各跑过一次并全部 exit 0，命令、退出码、摘要与跑动窗口逐字入档——不是复述 expect，也不是读台账尾巴。
- 归因段落里的每条读数（三份 `error-context.md` 的 `.chat-messages-pane` 30s 超时、页面快照 `An error occurred while loading the chat interface.`、trace 的 `ReferenceError: setFirstOpenFillActive is not defined`、立案时 tsc 的 `TS2304`/`TS2552` 与 `17:42:02Z` 的 `TS2554` 漂移、HEAD 上一致的 setter 声明/调用、gate 的 `pass`→`fail` 序列、WIP 无任务/提交认领）都能由任何人在同一 checkout 上复核。
- 完成记录明确写出「被提交的树满足 AC-323；台账红来自主检出的未提交 first-open scroll WIP」，并给出 remedy：该 WIP 的归属方补全 `setFirstOpenFillActive` 的声明/调用一致与 `gestureRef` 解构后随 WIP 提交；本条不代改。
- 交付物只动 `tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md`：主检出的未提交工作树、判据 spec、实现、宿主配置一个字节未动（AC6 的 `git hash-object` 前后相等）。

## Evidence（完成记录 · 净检出直跑 + 归因）

### 净检出（AC-323 判据本体直跑环境）

- worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-ac323-criterion-clean-e711a66ed`
  （`git worktree add --detach <path> e711a66ed`，再经 `dispatch-worktree-setup.sh` 供应 node_modules 链接；`.quay/config.yml` 是受控文件，检出即在场）
- `git rev-parse HEAD` = `e711a66ed8ca8a1aa6dad78796a25490d7702f8e`（提交 `e711a66ed`）
- `git rev-parse HEAD^{tree}` = `01d63f197f57ce6464297e861923d3f351789248` = 两次 fail 的 `payload.treeSha`
- `git status --porcelain` = 空（净树；本任务在另一 worktree `task/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip` 上只提交任务文件）

### AC1 —— 三条判据命令在净检出上逐条直跑

CMD1（窗口 `2026-12-14T17:50:14Z` → `2026-12-14T17:53:36Z`，退出码 **0**）：
```
npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts
```
逐字摘要：
```
19 passed (3.3m)
```

CMD2（窗口 `2026-12-14T17:52:05Z` → `2026-12-14T17:52:09Z`，退出码 **0**）：
```
npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime
```
逐字摘要：
```
Test Files  22 passed (22)
Tests  219 passed (219)
```

CMD3（窗口 `2026-12-14T17:53:43Z` → `2026-12-14T17:54:10Z`，退出码 **0**）：
```
npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "
```
逐字摘要：
```
6 passed (26.8s)
```

### AC2 —— 失败现场归因读数（逐字）

gate 两次 fail（`2026-12-14T17:33:43.502Z`、`2026-12-14T17:37:46.286Z`，`evaluationRoot=/data/home/yale/work/claudecodeui`）留下的 scratch 是 `~/.cache/quay-e2e-tmp/quay-e2e-2v6UkO/`。三份 `error-context.md` 至今仍在盘上，逐字如下。

`test-results/voice-realtime-live-sessio-21270-nd-lands-with-no-draft-step/error-context.md`（`e2e/voice-realtime-live-session-send.spec.ts:732:3`）：
```
Error: expect(locator).toBeVisible() failed

Locator: locator('.chat-messages-pane')
Expected: visible
Timeout: 30000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('.chat-messages-pane') with timeout 30000ms
  - waiting for locator('.chat-messages-pane')
```
页面快照里逐字有：`- paragraph: An error occurred while loading the chat interface.`（该文件第 136 行；`composer-embedded` 的在第 130 行、`upload-fixture` 的在第 139 行——三份的 locator/超时/快照正文同形）。

同一失败目录的 `trace.zip`（浏览器 console；React 先打印一行 ``The above error occurred in the <ChatInterface> component:``，随后是下面的边界捕获行与其 stack，逐字）：
```
ErrorBoundary caught an error: ReferenceError: setFirstOpenFillActive is not defined
    at chatSessionBody (http://127.0.0.1:29471/src/modules/chat-session/hooks/chatSessionController.ts:323:240)
    at renderNow (http://127.0.0.1:29471/src/shared/hooks/hookRuntime.ts:44:20)
    at createControllerRuntime (http://127.0.0.1:29471/src/shared/hooks/hookRuntime.ts:147:3)
    at createChatSessionController (http://127.0.0.1:29471/src/modules/chat-session/hooks/chatSessionController.ts:451:10)
    at useController (http://127.0.0.1:29471/src/shared/hooks/useController.ts:5:29)
    at useChatSessionState (http://127.0.0.1:29471/src/modules/chat-session/hooks/useChatSessionState.ts:6:10)
    at ChatInterface (http://127.0.0.1:29471/src/modules/chat/ChatInterface.tsx:189:7)
```

主检出（`/data/home/yale/work/claudecodeui`）的 tsc 读数：

- 立案时（`npx tsc --noEmit -p tsconfig.json`，`TSC_EXIT=2`）：
  ```
  src/modules/chat-session/hooks/chatSessionController.ts(436,29): error TS2304: Cannot find name 'gestureRef'.
  src/modules/chat-session/hooks/chatSessionController.ts(528,240): error TS2552: Cannot find name 'setFirstOpenFillActive'. Did you mean 'isFirstOpenFillActive'?
  ```
- `17:42:02Z` 复测（同一命令）：`src/modules/chat-session/hooks/chatSessionScrollController.ts(192,56): error TS2554: Expected 1 arguments, but got 2.`
- 本轮执行时复测（`TSC_START=2026-12-14T17:50:47Z` → `TSC_END=2026-12-14T17:51:04Z`，`TSC_EXIT=2`）——WIP 作者已推进改版，崩点符号再次漂移：
  ```
  src/modules/chat-session/scroll/transcriptScrollController.ts(374,46): error TS2448: Block-scoped variable 'maintainSemanticAnchor' used before its declaration.
  src/modules/chat-session/scroll/transcriptScrollController.ts(374,46): error TS2454: Variable 'maintainSemanticAnchor' is used before being assigned.
  src/modules/chat-session/scroll/transcriptScrollController.ts(578,29): error TS2345: Argument of type '{ pending: ScrollRestoreState; container: HTMLDivElement; containerRef: MutableRef<HTMLDivElement | null>; writeScrollTop: (container: HTMLElement, next: number) => void; inputSequence: () => number; isOperationCurrent: () => boolean; }' is not assignable to parameter of type 'RestorePlacementArgs'.
    Property 'onSettled' is missing in type '{ pending: ScrollRestoreState; container: HTMLDivElement; containerRef: MutableRef<HTMLDivElement | null>; writeScrollTop: (container: HTMLElement, next: number) => void; inputSequence: () => number; isOperationCurrent: () => boolean; }' but required in type 'RestorePlacementArgs'.
  ```

⇒ 直接信号（ReferenceError + `.chat-messages-pane` 30s 超时 + 页面快照）由上述 trace/error-context 逐字留存；当下的等价读数（tsc exit 2，错误仍在同一份未提交 first-open scroll WIP 的 controller 上）证明 WIP 仍处于半改状态。按不变量表述：**任何 ChatInterface 挂载期异常 ⇒ 判据首个 `.chat-messages-pane` wait 30s 超时，其余腿 `did not run`**——与两次 fail 的 `payload.reason` 尾部（`16 did not run`）一致。

### AC3 —— 已提交树 vs 未提交 WIP 的机械对照

```
$ git show e711a66ed:src/modules/chat-session/hooks/chatSessionController.ts | grep -n 'setFirstOpenFillActive'
101:  const [isFirstOpenFillActive, setFirstOpenFillActive] = hooks.useState(false);
517:    fillAttachedLatestWindow: createAttachedLatestFill({ sessionStore, activeSessionIdRef, scrollContainerRef, isActiveRef, isViewportClaimed: () => isReaderDetached() || isJumpActive(), isPageLoadInFlight: () => isLoadingMoreRef.current, setFirstOpenFillActive, setHasMoreMessages, setTotalMessages, messagesOffsetRef, setDrawnMessageCount: windowController.setDrawnMessageCount, pinToBottom: placeAtBottom }),

$ git show e711a66ed:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -n 'gestureRef,'
446:    gestureRef,

$ git status --porcelain -- src/modules/chat-session/hooks/chatSessionController.ts src/modules/chat-session/scroll/transcriptScrollController.ts
 M src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/scroll/transcriptScrollController.ts
```
⇒ 已提交树（`e711a66ed`）里 setter 的声明与 `createAttachedLatestFill` 调用点同名一致、`gestureRef` 在 controller 返回值中可用；同一文件在主检出里是 ` M`（WIP 未提交）。

### AC4 —— 台账归因（机械读数）

`python3` 读 `.quay/gate-events.jsonl`，`item_id=AC-323`、`gate=goal` 的最后三条事件：
```
2026-12-13T18:20:19.894Z pass goal-cli   tree f36f92de2b74018dfed66b7a776e061e57a79fcc
2026-12-14T17:33:43.502Z fail goal-sweep tree 01d63f197f57ce6464297e861923d3f351789248
2026-12-14T17:37:46.286Z fail goal-cli   tree 01d63f197f57ce6464297e861923d3f351789248
```
两次 fail 的 `treeSha` == `git rev-parse e711a66ed^{tree}` == `01d63f197f57ce6464297e861923d3f351789248`；两次 fail 的 `evaluationRoot` 都是主检出 `/data/home/yale/work/claudecodeui`，而运行时实际服务的源码来自该检出**未提交工作树**（上面 AC3 的 ` M` 与 AC2 的 trace 行号即证据）。

台账在本轮立案之后又追加了两条（归因的另一半：gate 度量的是脏工作树，不是被提交的树）：
```
2026-12-14T17:46:06.484Z pass goal-cli   tree a7e6454595eb34c0a6d57aa9a6e013def1219baa
2026-12-14T17:53:19.204Z fail goal-cli   tree c2a8fe363931c105d4bc34390555189df8312ef0
```
`a7e6454…`、`c2a8fe3…` 都 ≠ `01d63f19…`：同一条 AC-323 在几十分钟内 `fail → pass → fail` 翻转，而 `e711a66ed^{tree}` 一字未动——翻转只来自主检出工作树的编辑（两个不同的脏 tree，且都不是被提交的树）。

### AC5 —— 无归属读数

```
$ grep -rl 'setIsFirstOpenFillActiveState\|beginSessionOpen\|transcriptViewportOperationOwner\|transcriptSemanticAnchor' tasks/ goals/ | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md'
（空，exit 1）

$ git log --all --oneline -S 'setIsFirstOpenFillActiveState' -- src/
（空，exit 0）
```
⇒ 该 WIP 没有任务认领、也没有任何提交认领；remedy 只能交该 WIP 的归属方。

### AC6 —— 字节纪律

- 本任务 worktree `task/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip` 相对 develop 的提交差异：`git diff --name-only develop..HEAD` 只列出 `tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md`。
- 主检出 WIP 文件 `git hash-object`（AC6 要求至少覆盖 `chatSessionController.ts`）：
  - 任务开始时（`2026-12-14T17:49:50Z`）：`chatSessionController.ts` = `402bc6bf430195a8b75f6054704d376ed78c013c`；`transcriptScrollController.ts` = `86c38ae7b9c800df802094a4797df091069c03a8`；`chatSessionScrollController.ts` = `e86aa7cb793a5424587c1439daafaca80179b555`。
  - 任务结束时（见 AC7 收尾行）：见下方「收尾复核」。
- 本轮未改 `src/**`、`e2e/**`、`playwright.config.ts` 任何文件（判据只在净检出上**跑**，不写）。

### AC7 —— 诚实登记（本轮之后的台账尾巴）

见下方「收尾复核」中逐字抄录的台账尾巴；本轮不把净检出的绿写成台账已通过。

### 收尾复核（本轮 task_write 后直读）

- `date -u`：判据直跑窗口 `2026-12-14T17:50:14Z`–`2026-12-14T17:54:10Z`；最后一次读数 `2026-12-14T17:56:04Z`。
- 主检出 `git hash-object`（AC6，至少覆盖 `chatSessionController.ts`）：
  - `src/modules/chat-session/hooks/chatSessionController.ts` = `402bc6bf430195a8b75f6054704d376ed78c013c`（开始 `17:49:50Z` 与结束 `17:56:04Z` **相等**）
  - `src/modules/chat-session/scroll/transcriptScrollController.ts` = `eaeb51cda8f04932f7b9511c4ae191df7ac6a31b`（开始 `86c38ae7…`；窗口内被并发的 WIP 作者连续编辑到 `3f26b682…` 再 `eaeb51cd…`，故不等——本轮未向主检出写任何字节）
  - `src/modules/chat-session/hooks/chatSessionScrollController.ts` = `e86aa7cb793a5424587c1439daafaca80179b555`（开始与结束相等）
- 主检出 `git status --porcelain | wc -l` = `21`（未提交 WIP 仍在）。
- AC6 的 `git diff --name-only develop..HEAD`（本任务 worktree）两组读数：
  - 合并 develop 后、ABI 传播前（`2026-12-14T17:55Z`）：只列出 `tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md`（唯一一行）。
  - 收尾复读（`2026-12-14T17:56:04Z`）：**空**——`task_write` 已把本任务的任务文件提交 ff 到 `develop`（`develop` = `author` = `8a3838faa`，即本轮 body 提交）。这是已知的 propagation 形态，不是本任务多改了文件：按分支自己的起点计，`git diff --name-only $(git merge-base develop HEAD)..HEAD`（=`f96736b94..HEAD`）仍**只列出** `tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md`。本轮未改 `src/**`、`e2e/**`、`playwright.config.ts` 任何文件。
- 台账尾巴（`2026-12-14T17:56:04Z` 直读，`item_id=AC-323`、`gate=goal`，逐字，最后三条）：
  ```
  2026-12-14T17:37:46.286Z fail goal-cli   tree 01d63f197f57ce6464297e861923d3f351789248
  2026-12-14T17:46:06.484Z pass goal-cli   tree a7e6454595eb34c0a6d57aa9a6e013def1219baa
  2026-12-14T17:53:19.204Z fail goal-cli   tree c2a8fe363931c105d4bc34390555189df8312ef0
  ```
  `17:37:46Z` 的 tree 是 `e711a66ed^{tree}`（被提交的树），`17:46:06Z`/`17:53:19Z` 的 tree（`a7e6454…`/`c2a8fe3…`）都不是——它们来自主检出工作树的两个不同脏状态，而 `e711a66ed^{tree}` 一字未动。
- 结论（AC7 口径）：**被提交的树（`e711a66ed` / tree `01d63f19…`）满足 AC-323（三条命令均 exit 0）；台账的 fail（17:33/17:37/17:53）与 pass（17:46）都度量自主检出的未提交 first-open scroll WIP**，不是判据本体退化。本轮不把净检出的绿写成台账已通过。

### Remedy（交该 WIP 的归属方，本任务不代改）

该 WIP 的归属方需要：(1) 把 `setFirstOpenFillActive` 的声明与调用点改到同名一致（或保留 `setIsFirstOpenFillActiveState` + 显式 wrapper，但必须与所有调用点一致）；(2) 若引用 `gestureRef`，先从 `scrollController` 返回值解构再使用；(3) 修完当前 `transcriptScrollController.ts` 的 TS2448/TS2454/TS2345，让主检出回到 `tsc --noEmit` 绿，然后随 WIP 一起提交。本条只做 verification-only 归因，不回滚、不改写该 WIP，不改判据。

该轴仍暗,理由:verification-only 任务只读净检出直跑判据并做归因，未改生产代码结构，无新的 L_D/L_G 架构读数

## Touches

- tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md（自触）
- e2e/voice-realtime-live-session-send.spec.ts（只跑不改：AC-323 CMD1 判据本体）
- e2e/voice-realtime-upload-fixture.spec.ts（只跑不改：AC-323 CMD1 判据本体）
- e2e/voice-realtime-composer-embedded.spec.ts（只跑不改：AC-323 CMD1 判据本体）
- e2e/mobile-workspace-composer-layout.spec.ts（只跑不改：AC-323 CMD3 判据本体）
- src/modules/chat/tests/composerCompactTier.test.tsx（只跑不改：AC-323 CMD2 判据本体）
- src/modules/chat-session/hooks/chatSessionController.ts（只读不改：WIP 崩点与未声明符号证据，AC2/AC3）
- src/modules/chat-session/scroll/transcriptScrollController.ts（只读不改：`gestureRef` 返回值契约证据，AC3）
- src/modules/chat-session/hooks/chatSessionScrollController.ts（只读不改：`17:42:02Z` tsc 漂移证据，AC2）
