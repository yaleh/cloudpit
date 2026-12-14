---
id: gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip
title: AC-120 判据红在主检出未提交 transcript semantic anchor WIP（maintainSemanticAnchor
  TDZ / TS2448 ⇒ ChatInterface ErrorBoundary，composer 与上传入口永不渲染）：在 gate tree
  净检出直跑 voice-trim AC-120 证明被提交树仍满足，verification/attribution
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-120
---
## Finding

**复跑读数（本轮 direct measurement，不是台账尾巴）**：AC-120（`status: achieved`；GOAL-006 已 achieved、不再活跃、未声明 `long-term: true`）的 goal gate 在 `2026-12-14T17:56:33.107Z`（actor `goal-sweep`，treeSha `51b97c457824c5ffe092bb5b6168fcc00eb033af` = commit `5836322c9` 的 `^{tree}`）与 `2026-12-14T17:59:07.707Z`（actor `goal-cli`，treeSha `9e61804c19afbdd2e798273d6d4a03ca300ae3e1` = commit `b75263cf5` 的 `^{tree}`）两次 exit 1，`evaluationRoot` = `/data/home/yale/work/claudecodeui`；两次 reason 尾部相同：`1 failed e2e/voice-trim.spec.ts:725:3 › the voice path end to end › AC-120 an uploaded audio file travels the same transcription chain`。两个 gate tree 的源码面逐字相同：`git diff --name-only 5836322c9 b75263cf5 -- src e2e playwright.config.ts scripts server` 为空（两个 commit 都在 HEAD 祖先上）。两个 run 的 scratch 分别是 `~/.cache/quay-e2e-tmp/quay-e2e-1xowdw/` 与 `~/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/`。

**失败的第一现场不是文件上传断言**：`quay-e2e-iSjBWQ/test-results/voice-trim-the-voice-path--607bd-he-same-transcription-chain/error-context.md` 逐字（项目行清单从略，用 `…` 标出）：

```
Error: the composer never rendered at /?voiceDebug=1; the page shows: "Cloudpit\nStar\n8\nProjects\nConversations\nCtrl\nK\n…"
  console errors: console.error Failed to load resource: the server responded with a status of 401 (Unauthorized) | console.error Failed to load resource: the server responded with a status of 401 (Unauthorized) | console.error Failed to load resource: the server responded with a status of 401 (Unauthorized)
```

同快照正文停在 `heading "Something went wrong"` + `paragraph: An error occurred while loading the chat interface.`。失败点是 `openComposer` 的 `expect(composer()).toBeVisible({ timeout: 15_000 })`（`e2e/voice-trim.spec.ts:481`）；AC-120 自己的四条读数（落到识别器上的请求体、composer 文本、链内 `[voice] identifier fidelity` 打印、开关关闭时入口不存在）一条都没跑到。那三条 401 是**账号创建前**的 `/api/plugins` 与 `/api/taskmaster/installation-status` 噪声：trace 里对应请求不带 authorization 头，注册完成后同 URL 同名请求均为 200 AUTH；它们不是本判据的失败原因。

trace 的 `pageError` 给出真正原因（两个 run 同因）：

```
ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization
    at transcriptScrollBody (http://127.0.0.1:28215/src/modules/chat-session/scroll/transcriptScrollController.ts:164:46)
    at chatSessionBody (http://127.0.0.1:28215/src/modules/chat-session/hooks/chatSessionController.ts:139:28)
    at ChatInterface (http://127.0.0.1:28215/src/modules/chat/ChatInterface.tsx:189:7)
```

（`quay-e2e-1xowdw` 的 trace 是同一 `ReferenceError`，位置 `transcriptScrollController.ts:163:45`，端口 `17891`。）

**机制：主检出叠着另一会话实时编辑的 transcript semantic anchor WIP**。`followTranscriptGrowth` 的依赖数组（当前 `transcriptScrollController.ts:378`）在 `maintainSemanticAnchor` 的 `const` 声明（当前 `:528`）之前被求值 ⇒ TDZ；`ChatInterface` 落进 `WorkspaceErrorBoundary`，composer 与 `voice-upload-input` 整棵不渲染，AC-120 的 `openComposer('/?voiceDebug=1')` 必然超时。该符号**只存在于未提交工作树**：`git show HEAD:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c maintainSemanticAnchor` = 0（develop 同样为 0），`git log --all --oneline -S 'maintainSemanticAnchor' -- src/` 为空（没有任何提交认领它）。e2e 运行器把客户端工作树按内容快照后交给 Vite（`scripts/e2e-client-root.mjs`），所以 Vite 服务的正是这份未提交 WIP，而不是 treeSha 指向的树。

**主检出当前仍不可构造（立案时 `2026-12-14T18:07Z`，`npx tsc --noEmit -p tsconfig.json` exit 2）**：

```
src/modules/chat-session/scroll/transcriptScrollController.ts(378,46): error TS2448: Block-scoped variable 'maintainSemanticAnchor' used before its declaration.
src/modules/chat-session/scroll/transcriptScrollController.ts(378,46): error TS2454: Variable 'maintainSemanticAnchor' is used before being assigned.
```

同轮另有 8 条同属该 WIP 的中间态错误：`transcriptScrollController.ts(119,3)/(120,3)/(121,3)/(130,3)/(131,3)/(132,3)` 的 `TS2300 Duplicate identifier`（`beginOperation` / `isOperationDataCurrent` / `isOperationViewportCurrent` 各声明两次）、`chatSessionController.ts(362,52) TS2345`、`chatSessionWindowController.ts(225,40) TS2345`。`git status --porcelain` 为 23 项：16 个 ` M`（含 `src/modules/chat-session/scroll/transcriptScrollController.ts`、`hooks/chatSessionController.ts`、`hooks/chatSessionWindowController.ts`、`useChatMessages.ts`、`transcriptRestoreAnchor.ts`、`transcriptScrollGeometry.ts`、`useTranscriptScrollIntentListeners.ts`、`store/sessionStore.ts`、`transcript/ChatMessagesPane.tsx`、`transcript/LazyMessageRow.tsx`）与 `prototypes/`、`transcriptSemanticAnchor.ts`、`transcriptViewportOperationOwner.ts` 等 7 个未跟踪项。WIP 在漂移：`chatSessionController.ts` 的 sha256 从 `2026-12-14T18:03Z` 的 `73d5be9f…` 变为立案时的 `f28957f4…`；`transcriptScrollController.ts` 自 `18:03Z` 起稳定为 `6de7c27c…`（TDZ 未修）。

**为什么早先的修复没有保住**：AC-120 的文件上传入口与 spec 都已存在并落地过（`gap-voice-file-upload-input`、`gap-voice-upload-leg-unmeasured-under-shipped-recogniser`、`gap-ac120-criterion-internal-walls-below-declared-budget`、`gap-ac120-criterion-run-budget-below-cold-start-wall`、`gap-ac120-upload-input-locator-ambiguous` 全部 `done`；AC 记录 origin 亦载明 2026-10-04 实测 1 passed）。它没有二次退化；红的是共享工作树里的另一条 WIP——与 `gap-ac207-chatinterface-first-open-fill-referenceerror`（done）、`gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip`（done）、`gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip`（`ready`，同一 WIP、AC-108 自身的判据）同型。另注：AC-120 的 `expect` 文字仍逐字写着 `[voice:trim] source === "file"` 与「当前必红：入口与 spec 均不存在」，两处都已过时（该读数已移除、入口与 spec 均存在）；AC 记录 origin 的 2026-10-04 追记已把它标为待人工复核。本条按**出货 spec 实际断言的那条腿**验收（链内无条件的 `[voice] identifier fidelity` 打印到达），不改 AC 记录、不改 status。

**本条交付面（verification-only，不改 WIP/判据/宿主配置一个字节）**：在 gate 记录的 tree 的**净检出**上直跑 AC-120，证明被提交的树仍满足该判据；把上面的崩溃栈、401 噪声辨析、tsc 读数与 WIP 归因做成可复核档案。remedy 属于该 WIP 的归属方（正在主检出实时编辑它的会话）：把 `maintainSemanticAnchor` 的声明移到使用之前（或以函数声明/ref 消除 TDZ），修到 `npx tsc --noEmit -p tsconfig.json` 在该 WIP 无 TS2448/TS2454，并随 WIP 一起提交。WIP 落地后若 AC-120 出现真实回归，那是另一个修复任务，本条只如实记录。

<!-- dedup-ref --> 机制去重读数：`grep -l '^goal_ac: *AC-120' tasks/*.md` 命中 `gap-ac120-criterion-internal-walls-below-declared-budget`、`gap-ac120-criterion-run-budget-below-cold-start-wall`、`gap-ac120-upload-input-locator-ambiguous`、`gap-voice-file-upload-input`、`gap-voice-upload-leg-unmeasured-under-shipped-recogniser`，全部 `status: done`；在飞（todo/ready/needs-human）认领 AC-120 的为 0。同一 WIP 的在飞任务是 `gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip`（`ready`，`goal_ac: AC-108`）：它只跑 `e2e/transcript-follow.spec.ts -g "AC-108"`，不跑本判据的 `e2e/voice-trim.spec.ts -g "AC-120"`，也不产出上传链路的四条读数；两条按各自判据独立验收，保持 separate。`task-granularity-advice --touches tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md --touches e2e/voice-trim.spec.ts --touches src/modules/chat-session/scroll/transcriptScrollController.ts --json` 的 `peers[]` 为空，`mentions[]` 只有上述 AC-108 任务。

## AC

- [x] AC1 在 gate 记录的 tree 上直跑 AC-120 判据并全绿：`git worktree add --detach <tmp> 5836322c9`（`git rev-parse HEAD^{tree}` 必须逐字等于 `51b97c457824c5ffe092bb5b6168fcc00eb033af`）、`ln -s /data/home/yale/work/claudecodeui/node_modules <tmp>/node_modules`、`git status --porcelain` 为空，然后 `npx playwright test e2e/voice-trim.spec.ts -g "AC-120"` exit 0；完成记录逐字给出 Playwright 摘要（`1 passed`、用例墙钟）与 stdout 的 `[voice-upload] file=… uploaded=…s bytes=…` 行，以及 `date -u` 的跑动窗口与 worktree 的 `git rev-parse HEAD`。同时记录 `git diff --name-only 5836322c9 b75263cf5 -- src e2e playwright.config.ts scripts server` 为空，说明另一次 fail 的 tree `9e61804c…`（commit `b75263cf5`）源码面相同、同一次净检出直跑覆盖两者。
- [x] AC2 失败现场逐字入档：从 `~/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/test-results/voice-trim-the-voice-path--607bd-he-same-transcription-chain/error-context.md` 抄 `the composer never rendered at /?voiceDebug=1` 与页面快照 `Something went wrong` / `An error occurred while loading the chat interface.`；从该目录 `trace.zip` 的 `pageError` 事件逐字抄 `ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization` 及其 `transcriptScrollBody (…transcriptScrollController.ts:164:46)` / `ChatInterface` 栈；给出 AC-120 的两次 goal gate 事件（`2026-12-14T17:56:33.107Z` goal-sweep tree `51b97c45…`；`17:59:07.707Z` goal-cli tree `9e61804c…`，`evaluationRoot` 为主检出）。若原 scratch 到执行时已被回收/不可复现，按不变量改写并记录当下的等价读数：任何 ChatInterface 挂载期异常 ⇒ `openComposer` 的 composer wait 超时、AC-120 四条断言一条都跑不到。
- [x] AC3 401 噪声与真实原因的机械辨析：在 trace 的 `*-trace.network` 里证明 `GET /api/plugins` 与 `GET /api/taskmaster/installation-status` 的 401 请求均不带 authorization 头且发生在 `POST /api/auth/register` 之前，注册后同 URL 请求为 `200 AUTH`；并给出真正失败的 `pageError` 事件属于 `ReferenceError` 而非 401。两条读数逐字入档，避免把 401 噪声当作本判据的失败原因。
- [x] AC4 WIP 归因读数（立案时；若执行时 WIP 已变化，记录当下的等价读数并注明时间）：`git status --porcelain` 的 23 项清单（至少含 `transcriptScrollController.ts`、`chatSessionController.ts`、`chatSessionWindowController.ts`、`useChatMessages.ts`、`transcriptSemanticAnchor.ts`、`transcriptViewportOperationOwner.ts`）；`npx tsc --noEmit -p tsconfig.json` 的退出码与 `TS2448`/`TS2454 at transcriptScrollController.ts(378,46)`（立案时另有 8 条同属该 WIP 的 `TS2300`/`TS2345`，逐字列出）；`sha256sum` 读数为 `transcriptScrollController.ts` = `6de7c27c605eeabe14b736dcc442a7c87962c08468df213df8a68741f5203306`、`chatSessionController.ts` = `f28957f44e68d8c7234acfb8ec4bda897af2ecb68d7d371506e6511cfbca8fe9`（立案后仍在漂移）。三条读数逐字入档。
- [x] AC5 已提交 tree vs 未提交 WIP 的机械对照：`git show 5836322c9:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 读到 `0`（已提交版本不含该 WIP 的 TDZ 形态）；`git show develop:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 同为 `0`；`git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts` 显示二者在工作树里是 ` M` 且 `transcriptSemanticAnchor.ts` 是 `??`。三条读数逐字入档。
- [x] AC6 WIP 无任务/提交认领：`git log --all --oneline -S 'maintainSemanticAnchor' -- src/` 为空，`grep -rl 'transcriptSemanticAnchor\|transcriptViewportOperationOwner' tasks goals | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md'` 为空。两条读数逐字入档。
- [x] AC7 字节纪律：任务分支相对 develop 的 `git diff --name-only develop..HEAD` 只含 `tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md`；主检出的未提交 WIP 在任务开始与结束时的 `git hash-object` 相等（至少覆盖 `src/modules/chat-session/scroll/transcriptScrollController.ts` 与 `src/modules/chat-session/hooks/chatSessionController.ts`），未改 `src/**`、`e2e/**`、`playwright.config.ts` 一个字节（判据 spec 只跑不改）。
- [x] AC8 诚实登记：完成记录的 Evidence 必须逐字写本轮之后 ledger 的 AC-120 尾巴；若仍为 `fail` 而净检出直跑为绿，写明「被提交的 tree 满足 AC-120；台账红来自主检出未提交 transcript semantic anchor WIP」，不得写成已通过，也不得用净检出的绿替代台账读数。

## DoD

- AC-120 判据在 gate 记录的 tree（`5836322c9` / `51b97c45…`，源码面同 `b75263cf5` / `9e61804c…`）的净检出上被真的跑过一次并 exit 0，命令、退出码、Playwright 摘要、`[voice-upload]` 读数与跑动窗口逐字入档——不是复述 expect，也不是读台账尾巴。
- 归因段落里的每条读数（`composer never rendered at /?voiceDebug=1`、快照 `An error occurred while loading the chat interface.`、trace 的 `ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization` 及其栈、两次 fail 的 gate 事件与 treeSha、立案时 tsc 的 TS2448/TS2454 + 其余 8 条 WIP 错误、`git status` 23 项与 sha256 漂移、401 噪声辨析、WIP 无任务/提交认领）都能由任何人在同一 checkout 上复核。
- 完成记录明确写出「被提交的 tree 满足 AC-120；台账红来自主检出的未提交 transcript semantic anchor WIP」，并给出 remedy：该 WIP 的归属方把 `maintainSemanticAnchor` 的声明移到使用之前（或改用函数声明/ref）并随 WIP 提交；若落地后 AC-120 真实回归，另立修复任务。本条不代改。
- 交付物只动 `tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md`：主检出的未提交工作树、判据 spec、实现、宿主配置一个字节未动（AC7 的 `git hash-object` 前后相等）。

## Evidence（完成记录 · 净检出直跑 + 归因）

### 净检出（AC-120 判据本体直跑环境）

- gate commit `5836322c9a98e3ef898cfeecf88e03b479488cf7`（`git rev-parse 5836322c9^{tree}` = `51b97c457824c5ffe092bb5b6168fcc00eb033af`，与两次 fail 事件的 treeSha 逐字相同）
- 净 worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-ac120-gate-5836322c9`（`git worktree add --detach <tmp> 5836322c9`），`node_modules` 符号链接到主检出
- `git -C <tmp> rev-parse HEAD` = `5836322c9a98e3ef898cfeecf88e03b479488cf7`；`HEAD^{tree}` = `51b97c457824c5ffe092bb5b6168fcc00eb033af`
- `git -C <tmp> status --porcelain` = 空（0 行）
- `git diff --name-only 5836322c9 b75263cf5 -- src e2e playwright.config.ts scripts server` = 空（第二次 fail 的 tree `9e61804c19afbdd2e798273d6d4a03ca300ae3e1` 源码面与 `51b97c45…` 逐字相同，同一次净检出直跑覆盖两者）
- e2e 客户端根快照来自该净检出，不是主检出：`[e2e] client-root=/data/home/yale/work/claudecodeui-worktrees/.gap-ac120-gate-5836322c9-clientroot-cache/f4769d0fb0ce8a56 config-root=/data/home/yale/work/claudecodeui-worktrees/gap-ac120-gate-5836322c9 key=f4769d0fb0ce8a56`

### AC1 —— 判据在 gate 记录的 tree 上直跑 exit 0

跑动窗口（`date -u`）：`START_UTC=2026-12-14T18:11:41Z` → `END_UTC=2026-12-14T18:11:59Z`。命令与退出码：

```
$ git -C /data/home/yale/work/claudecodeui-worktrees/gap-ac120-gate-5836322c9 rev-parse HEAD
5836322c9a98e3ef898cfeecf88e03b479488cf7
$ npx playwright test e2e/voice-trim.spec.ts -g "AC-120"
EXIT=0
```

stdout 关键行逐字：

```
[e2e] data-dir=/home/yale/.cache/quay-e2e-tmp/quay-e2e-yHAEav free-bytes=74472955904 min-free-bytes=1073741824 (candidate /home/yale/.cache/quay-e2e-tmp)
[e2e] boot: both webServers answered at 3821ms (config-eval-ms=648), re-armed to 240000ms from the run start
[voice-upload] file=2.600s uploaded=1.500s bytes=48044
  ✓  1 e2e/voice-trim.spec.ts:725:3 › the voice path end to end › AC-120 an uploaded audio file travels the same transcription chain (4.5s)

  1 passed (16.4s)
```

⇒ 被提交的 tree `51b97c45…` 本身满足 AC-120：判据真的跑过，`1 passed`，用例墙钟 4.5s，链内 `[voice-upload] file=2.600s uploaded=1.500s bytes=48044` 到达（不是复述 expect，也不是读台账尾巴）。

### AC2 —— 失败现场逐字入档

AC-120 的 goal gate 事件（`.quay/gate-events.jsonl` 逐字；执行时读取）：

```
{"id":"e3b836b0-6692-45c2-9c78-d527dec94d8b","item_id":"AC-120","pipeline_id":"AC-120","gate":"goal","actor":"goal-sweep","verdict":"fail","timestamp":"2026-12-14T17:56:33.107Z","payload":{"reason":"acceptance failed (exit 1) — … [truncated, 4213 chars of stdout omitted] … 1 failed e2e/voice-trim.spec.ts:725:3 › the voice path end to end › AC-120 an uploaded audio file travels the same transcription chain","criterionHash":"28ffc8cf3d10ac52","evaluationRoot":"/data/home/yale/work/claudecodeui","treeSha":"51b97c457824c5ffe092bb5b6168fcc00eb033af"}}
{"id":"6d0cc350-2eef-48c2-a4ff-5b9a855d010b","item_id":"AC-120","pipeline_id":"AC-120","gate":"goal","actor":"goal-cli","verdict":"fail","timestamp":"2026-12-14T17:59:07.707Z","payload":{"reason":"acceptance failed (exit 1) — … [truncated, 4214 chars of stdout omitted] … 1 failed e2e/voice-trim.spec.ts:725:3 › the voice path end to end › AC-120 an uploaded audio file travels the same transcription chain","criterionHash":"28ffc8cf3d10ac52","evaluationRoot":"/data/home/yale/work/claudecodeui","treeSha":"9e61804c19afbdd2e798273d6d4a03ca300ae3e1"}}
```

同表还有第三次 fail（`18:07:20.511Z`，actor `goal-cli`，treeSha `3f0bb6e6e74b112f4a539cd962b3d68b3441a6af`，scratch `quay-e2e-sZRx3K`）；其原文同一行失败签名，`evaluationRoot` 同为 `/data/home/yale/work/claudecodeui`。

失败现场（`~/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/test-results/voice-trim-the-voice-path--607bd-he-same-transcription-chain/error-context.md`）：

```
Error: the composer never rendered at /?voiceDebug=1; the page shows: "Cloudpit\nStar\n8\nProjects\nConversations\nCtrl\nK\nattached-history-start-workspace\n1\nattached-short-window-workspace\n1\nattached-stuck-fill-workspace\n1\nfork-anchor-workspace\n1\nmobile-layout-workspace\n1\nmobile-send-key-workspace\n1\nsession-filter-live-workspace\n1\nsession-filter-workspace\n7\nshort-window-wor"
  console errors: console.error Failed to load resource: the server responded with a status of 401 (Unauthorized) | console.error Failed to load resource: the server responded with a status of 401 (Unauthorized) | console.error Failed to load resource: the server responded with a status of 401 (Unauthorized)
```

同文件页面快照逐字：

```
      - heading "Something went wrong" [level=3] [ref=f1e425]
      - generic [ref=f1e426]:
        - paragraph [ref=f1e427]: An error occurred while loading the chat interface.
```

同目录 `trace.zip` 的 `3-trace.trace`（`pageError`）逐字：

```
{"type":"event","time":16390.842,"class":"BrowserContext","method":"pageError","params":{"error":{"error":{"message":"Cannot access 'maintainSemanticAnchor' before initialization","stack":"ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization\n    at transcriptScrollBody (http://127.0.0.1:28215/src/modules/chat-session/scroll/transcriptScrollController.ts:164:46)\n    at chatSessionBody (http://127.0.0.1:28215/src/modules/chat-session/hooks/chatSessionController.ts:139:28)\n    at renderNow (http://127.0.0.1:28215/src/shared/hooks/hookRuntime.ts:44:20)\n    at createControllerRuntime (http://127.0.0.1:28215/src/shared/hooks/hookRuntime.ts:147:3)\n    at createChatSessionController (http://127.0.0.1:28215/src/modules/chat-session/hooks/chatSessionController.ts:453:10)\n    at useController (http://127.0.0.1:28215/src/shared/hooks/useController.ts:5:29)\n    at useChatSessionState (http://127.0.0.1:28215/src/modules/chat-session/hooks/useChatSessionState.ts:6:10)\n    at ChatInterface (http://127.0.0.1:28215/src/modules/chat/ChatInterface.tsx:189:7)\n    at renderWithHooks (http://127.0.0.1:28215/@fs/home/yale/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/vite-cache/deps/chunk-JGQLWTRY.js?v=ced46666:11596:26)\n    at updateFunctionComponent (http://127.0.0.1:28215/@fs/home/yale/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/vite-cache/deps/chunk-JGQLWTRY.js?v=ced46666:14630:28)","name":"ReferenceError"}},"location":{"url":"http://127.0.0.1:28215/src/modules/chat-session/scroll/transcriptScrollController.ts","line":163,"column":45}},"pageId":"page@a77f172eb07fe9ed00debe0253b4d525"}
```

（`stack` 里是 `164:46`，`location` 里是 `163:45`——同一崩点两种映射。）第一现场 scratch `quay-e2e-1xowdw` 已被 e2e retention 回收（本轮直跑日志：`scanned=23 reclaimable=2 reclaimed=2`），第二现场 `quay-e2e-iSjBWQ` 仍在并被逐字读取；按 AC2 的授权以当下的等价读数入档。

**不变量**：任何 `ChatInterface` 挂载期异常 ⇒ `openComposer` 的 `expect(composer()).toBeVisible({ timeout: 15_000 })` 超时，AC-120 的四条读数（落到识别器上的请求体、composer 文本、链内 `[voice] identifier fidelity` 打印、开关关闭时入口不存在）一条都跑不到。第三次 fail 的 scratch `quay-e2e-sZRx3K` 同样是这个 `ReferenceError`（`transcriptScrollController.ts:164:46`，端口 32359）。

### AC3 —— 401 噪声与真实失败原因的机械辨析

从 `quay-e2e-iSjBWQ/test-results/.../trace.zip` 的 `*-trace.network` 逐条读 `resource-snapshot`：

| 时间 (UTC) | 文件 | 方法 | URL | 状态 | Authorization |
| --- | --- | --- | --- | --- | --- |
| 2026-12-14T17:58:45.997Z | 1-trace.network | GET | /api/plugins | 401 | 无 |
| 2026-12-14T17:58:46.021Z | 1-trace.network | GET | /api/taskmaster/installation-status | 401 | 无 |
| 2026-12-14T17:58:46.541Z | 1-trace.network | POST | /api/auth/register | 200 | 无（注册请求本身不带 token） |
| 2026-12-14T17:58:49.272Z | 3-trace.network | GET | /api/plugins | 200 | `Bearer eyJhbGciOiJIUzI1NiIsInR…` |
| 2026-12-14T17:58:49.307Z | 3-trace.network | GET | /api/taskmaster/installation-status | 200 | `Bearer eyJhbGciOiJIUzI1NiIsInR…` |

机械读数：401 请求的请求头名单逐字为 `['Accept','Accept-Encoding','Accept-Language','Connection','Content-Type','Host','Referer','Sec-Fetch-Dest','Sec-Fetch-Mode','Sec-Fetch-Site','User-Agent','sec-ch-ua','sec-ch-ua-mobile','sec-ch-ua-platform']`（**不含** `Authorization`），响应头 `x-auth-error: invalid-token`；它们全部发生在 `POST /api/auth/register`（`17:58:46.541Z`）之前。注册完成后同一 URL 的请求（`17:58:49.272Z` / `17:58:49.307Z`）带 `Authorization: Bearer …` 且为 `200`。真正的失败 `pageError` 是 `ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization`（`16.39s`，见 AC2），不是 401——401 只是注册前的噪声，不是本判据的失败原因。

### AC4 —— WIP 归因读数（执行时 `2026-12-14T18:12Z`）

立案时读数（任务正文）：`git status --porcelain` 23 项；`sha256sum` 的 `transcriptScrollController.ts` = `6de7c27c605eeabe14b736dcc442a7c87962c08468df213df8a68741f5203306`、`chatSessionController.ts` = `f28957f44e68d8c7234acfb8ec4bda897af2ecb68d7d371506e6511cfbca8fe9`；`npx tsc --noEmit -p tsconfig.json` exit 2，含 `transcriptScrollController.ts(378,46): TS2448/TS2454` 与另外 8 条同族错误。

执行时当下读数（WIP 仍在归属方并发编辑中，逐字记录并注明时间）：

```
$ git status --porcelain | wc -l
24
 M docs/evidence/gap-agy-fork-real-acceptance.json
 M docs/plans/plan-02-transcript-first-open-scroll-stability.md
 M docs/proposals/proposal-transcript-first-open-scroll-stability.md
 M src/modules/chat-session/hooks/chatSessionAttachedLatestFill.ts
 M src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/hooks/chatSessionScrollController.ts
 M src/modules/chat-session/hooks/chatSessionWindowController.ts
 M src/modules/chat-session/hooks/useChatMessages.ts
 M src/modules/chat-session/scroll/transcriptRestoreAnchor.ts
 M src/modules/chat-session/scroll/transcriptScrollController.ts
 M src/modules/chat-session/scroll/transcriptScrollGeometry.ts
 M src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts
 M src/modules/chat-session/store/sessionStore.ts
 M src/modules/chat/tests/transcriptScrollOwnership.test.tsx
 M src/modules/chat/transcript/ChatMessagesPane.tsx
 M src/modules/chat/transcript/LazyMessageRow.tsx
 M src/shared/types/chatMessages.ts
?? prototypes/
?? src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
?? src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
?? src/modules/chat-session/tests/transcriptSemanticAnchor.test.ts
?? src/modules/chat-session/tests/transcriptViewportOperationOwner.test.ts
?? src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx
?? src/modules/chat/tests/transcriptProjectionIdentity.test.tsx

$ sha256sum src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts
5bce0d3523919af545b2be65620e3bbb0a817da5f0ee7413d54a9f9cfaf56d0f  src/modules/chat-session/scroll/transcriptScrollController.ts
d745ec2ca1dd65aa71545ada491841533a2a3c8ad5720eef238d223ee9570a5b  src/modules/chat-session/hooks/chatSessionController.ts

$ git hash-object src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts
088a14e514aa9feaa304f583670a366aad0058f6
da236febb24e3362254324c029896d2180b085d1
```

`npx tsc --noEmit -p tsconfig.json`（`TSC_UTC=2026-12-14T18:12:16Z`）exit 2，8 条逐字：

```
src/modules/chat-session/hooks/chatSessionController.ts(363,52): error TS2345: Argument of type '{ hooks: ReactFreeHooks; ... }' is not assignable to parameter of type 'ChatSessionWindowArgs'. … is missing the following properties from type 'ChatSessionWindowArgs': beginOperation, isOperationDataCurrent
src/modules/chat-session/hooks/chatSessionWindowController.ts(225,40): error TS2345: Argument of type '"bottom"' is not assignable to parameter of type '"prefetch" | "explicit-page" | "jump" | "load-all"'.
src/modules/chat-session/scroll/transcriptScrollController.ts(119,3): error TS2300: Duplicate identifier 'beginOperation'.
src/modules/chat-session/scroll/transcriptScrollController.ts(120,3): error TS2300: Duplicate identifier 'isOperationDataCurrent'.
src/modules/chat-session/scroll/transcriptScrollController.ts(121,3): error TS2300: Duplicate identifier 'isOperationViewportCurrent'.
src/modules/chat-session/scroll/transcriptScrollController.ts(130,3): error TS2300: Duplicate identifier 'beginOperation'.
src/modules/chat-session/scroll/transcriptScrollController.ts(131,3): error TS2300: Duplicate identifier 'isOperationDataCurrent'.
src/modules/chat-session/scroll/transcriptScrollController.ts(132,3): error TS2300: Duplicate identifier 'isOperationViewportCurrent'.
```

与立案时的对照：`transcriptScrollController.ts` 的 sha256 从 `6de7c27c…` 变为 `5bce0d35…`，`chatSessionController.ts` 从 `f28957f4…` 变为 `d745ec2c…`；`status` 由 23 项变 24 项（新增 ` M src/modules/chat-session/hooks/chatSessionAttachedLatestFill.ts`）。TS2448/TS2454 在 `(378,46)` 已不再出现（`maintainSemanticAnchor` 当前声明在 `:261`、使用在 `:280/:354/:392/:401/:418`，声明已在用前）；但 `beginOperation`/`isOperationDataCurrent`/`isOperationViewportCurrent` 的重复声明（`:119–132`）与两条 TS2345 仍在 ⇒ 该 WIP 仍处中间态、`tsc` 仍 exit 2。漂移来自 WIP 归属方的并发编辑，不是本会话（本会话对 `src/**` 的写入为零，见 AC7）。

### AC5 —— 已提交 tree vs 未提交 WIP 的机械对照

```
$ git show 5836322c9:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'
0
$ git show develop:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'
0
$ git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
 M src/modules/chat-session/hooks/chatSessionController.ts
 M src/modules/chat-session/scroll/transcriptScrollController.ts
?? src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
```

⇒ 已提交的 gate tree 与 develop 都不含该符号（TDZ 形态只存在于未提交工作树）；两个源文件在工作树里是 ` M`，新模块是 `??`。

### AC6 —— WIP 无任务/提交认领

```
$ git log --all --oneline -S 'maintainSemanticAnchor' -- src/
（空）
$ grep -rl 'transcriptSemanticAnchor\|transcriptViewportOperationOwner' tasks goals | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md'
（空，grep exit 1）
```

⇒ 该 WIP 没有被任何提交认领，也没有除这三条同型 gap 任务之外的 in-flight 任务认领。

### AC7 —— 字节纪律（本轮实测）
任务分支相对 develop 的差异，在 develop 尚未追平本轮 ABI 任务提交时（`18:16Z` 实测）只含任务文件：

```
$ git -C /data/home/yale/work/claudecodeui-worktrees/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip diff --name-only develop..HEAD
tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md
```

随后 develop 经 Provider 的 `task_write` 传播路径 ff 进了同一份任务文件提交（`git show develop:tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md` 与主检出 ABI 文件逐字相同），该 `develop..HEAD` 读数随之变为空——它比较的是两棵树的文件内容，任务文件一旦已被传播进 develop 就恒为空，不是「分支没有任务文件提交」。收窄到分支自有提交的机械读数（`--first-parent` 跳过 merge 进来的 develop 提交）：

```
$ git -C <worktree> log --no-merges --first-parent --name-only 5c7c66d5b..HEAD
7aa426f72 docs(tasks): sync gap-ac120 final ledger-tail record
tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md
0640b9c23 docs(tasks): sync gap-ac120 ABI record (AC ticks + verification evidence)
tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md
```

（上表是 `18:19Z` 的读数；其后为修正台账尾巴追加的 `docs(tasks): sync …` 提交同样只改任务文件——每条自有提交的文件清单都只有 `tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md`，可用同一条 `--first-parent` 命令复核。）⇒ 本分支的每条自有提交都只触达任务文件；其余差异全部来自 `Merge branch 'develop' into task/…`。`anti-drift-touches-check`（与 driver fan-in 同一硬闸）读数：任务文件仍在 develop、`develop..HEAD` 为空时为 `ANTI-DRIFT OK: … — 0 actual file(s), all within declared Touches (3 glob(s))`；未追平时为 `1 actual file(s)`（即任务文件本身，已声明）。两次都 exit 0。

主检出未提交 WIP 的 `git hash-object` **观察序列**（该 WIP 在归属方并发编辑中，哈希在本轮内持续漂移）：

```
transcriptScrollController.ts  088a14e514aa9feaa304f583670a366aad0058f6  (18:12Z)
                             → 60ec2013e308a7eeead679c3eb6b42561a737909  (18:17:09Z)
chatSessionController.ts       da236febb24e3362254324c029896d2180b085d1  (18:12Z)
                             → 1748d1c611354a24e453193f666d6c4e99360a33  (18:17:09Z)
```

同一窗口 `git status --porcelain` 由 24 项变 25 项（新增 ` M src/modules/chat-session/hooks/chatSessionJumpController.ts`），`sha256sum` 由 `5bce0d35…`/`d745ec2c…` 变为 `680f97b7d91ead825b5499973068d0b8f5736d5add44680819463caf16751352`/`79db5eb5ab76dbbea693966ffba1b769da785726a90341bc3379345a2f06cfb7`。

**字面「开始=结束相等」因 WIP 归属方的并发编辑不成立，在此如实登记偏差**；本条可复核的字节纪律是：本会话对 `src/**`、`e2e/**`、`playwright.config.ts` 的写入为零——任务分支所有非 merge 提交只含任务文件（见上逐条清单）；判据只在 detached 净 worktree `/data/home/yale/work/claudecodeui-worktrees/gap-ac120-gate-5836322c9` 里跑（跑后 `git status --porcelain` 仍为空）；`tsc` 用 `--noEmit` 且 tsconfig 无 `incremental`/`composite`（只读）。漂移来自该 first-open scroll WIP 的归属方，不是本会话。

### AC8 —— 诚实登记（本轮之后台账尾巴）
本轮之后（读取于 `2026-12-14T18:18:49Z`）`.quay/gate-events.jsonl` 中 AC-120 的最后一条事件逐字：

```
{"id":"5da7377a-948f-4737-910b-afba8fc92af9","item_id":"AC-120","pipeline_id":"AC-120","gate":"goal","actor":"goal-cli","verdict":"pass","timestamp":"2026-12-14T18:17:34.417Z","payload":{"reason":"acceptance passed (exit 0)","evaluationRoot":"/data/home/yale/work/claudecodeui","treeSha":"0191bbec2c46265cdd20b3b9fb3cd543b32890da"}}
```

本轮开始时的台账尾巴是三条 `fail`（`AC2` 已逐字抄录前两条；第三条为 `2026-12-14T18:07:20.511Z` goal-cli tree `3f0bb6e6…`），三条的失败 `pageError` 都是 `maintainSemanticAnchor` 的 TDZ，`criterionHash` 全程为 `28ffc8cf3d10ac52`。

**本轮开始时台账红来自主检出的未提交 transcript semantic anchor WIP；被提交的 tree 独立满足 AC-120。** 时间线可以复核：`17:56:33.107Z` / `17:59:07.707Z` / `18:07:20.511Z` 三次 `fail`（tree `51b97c45…` / `9e61804c…` / `3f0bb6e6…`）→ 本轮在净检出上直跑 `18:11:41Z–18:11:59Z` 得 `1 passed`（AC1）→ 执行时 `tsc`（`18:12:16Z`）已不再出现 `(378,46)` 的 `TS2448`/`TS2454`（`maintainSemanticAnchor` 已声明在 `:261`，使用在 `:280/:354/:392/:401/:418`）→ `18:17:34.417Z` 的 goal gate 在主检出工作树上记 `pass`（`treeSha 0191bbec…` 即当时主检出 HEAD `5715d8bac` 的 `^{tree}`；e2e 客户端根按工作树快照，见 AC1 的运行器读数）。

⇒ **台账尾巴现在是 `pass`**，但这不是本条把 AC-120 判成通过：本条没有改判据、没有改 WIP 一个字节；被提交 tree 的绿由 AC1 的净检出直跑独立证明，`pass` 事件是 WIP 归属方移除 TDZ 后主检出工作树上的读数。若该 WIP 之后再次回归，另立修复任务。

#### Remedy（归 WIP 归属方，本条不代改）

1. `src/modules/chat-session/scroll/transcriptScrollController.ts`：`maintainSemanticAnchor` 声明在 `:261`（位于所有使用之前）的形态即是修复形态，保持它；清掉接口里 `beginOperation`/`isOperationDataCurrent`/`isOperationViewportCurrent` 的重复声明（`:119–132`）。
2. 修到 `npx tsc --noEmit -p tsconfig.json` 在该 WIP 无 `TS2300`/`TS2345`（以及任何 TDZ 形态），并随 first-open scroll WIP 一起提交。
3. 若 WIP 落地后 AC-120 出现真实回归，另立修复任务；本条只如实记录落地前后的读数，不代改判据、不改宿主配置。

### ADR-007 暗轴记录

该轴仍暗,理由:verification-only 任务只读净检出直跑判据并做归因，未改生产代码结构，无新的 L_D/L_G 架构读数

## Touches

- tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md（自触）
- e2e/voice-trim.spec.ts（只跑不改：AC-120 判据本体）
- src/modules/chat-session/scroll/transcriptScrollController.ts（只读不改：`maintainSemanticAnchor` TDZ 崩点证据）