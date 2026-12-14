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

- [ ] AC1 在 gate 记录的 tree 上直跑 AC-120 判据并全绿：`git worktree add --detach <tmp> 5836322c9`（`git rev-parse HEAD^{tree}` 必须逐字等于 `51b97c457824c5ffe092bb5b6168fcc00eb033af`）、`ln -s /data/home/yale/work/claudecodeui/node_modules <tmp>/node_modules`、`git status --porcelain` 为空，然后 `npx playwright test e2e/voice-trim.spec.ts -g "AC-120"` exit 0；完成记录逐字给出 Playwright 摘要（`1 passed`、用例墙钟）与 stdout 的 `[voice-upload] file=… uploaded=…s bytes=…` 行，以及 `date -u` 的跑动窗口与 worktree 的 `git rev-parse HEAD`。同时记录 `git diff --name-only 5836322c9 b75263cf5 -- src e2e playwright.config.ts scripts server` 为空，说明另一次 fail 的 tree `9e61804c…`（commit `b75263cf5`）源码面相同、同一次净检出直跑覆盖两者。
- [ ] AC2 失败现场逐字入档：从 `~/.cache/quay-e2e-tmp/quay-e2e-iSjBWQ/test-results/voice-trim-the-voice-path--607bd-he-same-transcription-chain/error-context.md` 抄 `the composer never rendered at /?voiceDebug=1` 与页面快照 `Something went wrong` / `An error occurred while loading the chat interface.`；从该目录 `trace.zip` 的 `pageError` 事件逐字抄 `ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization` 及其 `transcriptScrollBody (…transcriptScrollController.ts:164:46)` / `ChatInterface` 栈；给出 AC-120 的两次 goal gate 事件（`2026-12-14T17:56:33.107Z` goal-sweep tree `51b97c45…`；`17:59:07.707Z` goal-cli tree `9e61804c…`，`evaluationRoot` 为主检出）。若原 scratch 到执行时已被回收/不可复现，按不变量改写并记录当下的等价读数：任何 ChatInterface 挂载期异常 ⇒ `openComposer` 的 composer wait 超时、AC-120 四条断言一条都跑不到。
- [ ] AC3 401 噪声与真实原因的机械辨析：在 trace 的 `*-trace.network` 里证明 `GET /api/plugins` 与 `GET /api/taskmaster/installation-status` 的 401 请求均不带 authorization 头且发生在 `POST /api/auth/register` 之前，注册后同 URL 请求为 `200 AUTH`；并给出真正失败的 `pageError` 事件属于 `ReferenceError` 而非 401。两条读数逐字入档，避免把 401 噪声当作本判据的失败原因。
- [ ] AC4 WIP 归因读数（立案时；若执行时 WIP 已变化，记录当下的等价读数并注明时间）：`git status --porcelain` 的 23 项清单（至少含 `transcriptScrollController.ts`、`chatSessionController.ts`、`chatSessionWindowController.ts`、`useChatMessages.ts`、`transcriptSemanticAnchor.ts`、`transcriptViewportOperationOwner.ts`）；`npx tsc --noEmit -p tsconfig.json` 的退出码与 `TS2448`/`TS2454 at transcriptScrollController.ts(378,46)`（立案时另有 8 条同属该 WIP 的 `TS2300`/`TS2345`，逐字列出）；`sha256sum` 读数为 `transcriptScrollController.ts` = `6de7c27c605eeabe14b736dcc442a7c87962c08468df213df8a68741f5203306`、`chatSessionController.ts` = `f28957f44e68d8c7234acfb8ec4bda897af2ecb68d7d371506e6511cfbca8fe9`（立案后仍在漂移）。三条读数逐字入档。
- [ ] AC5 已提交 tree vs 未提交 WIP 的机械对照：`git show 5836322c9:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 读到 `0`（已提交版本不含该 WIP 的 TDZ 形态）；`git show develop:src/modules/chat-session/scroll/transcriptScrollController.ts | grep -c 'maintainSemanticAnchor'` 同为 `0`；`git status --porcelain -- src/modules/chat-session/scroll/transcriptScrollController.ts src/modules/chat-session/hooks/chatSessionController.ts` 显示二者在工作树里是 ` M` 且 `transcriptSemanticAnchor.ts` 是 `??`。三条读数逐字入档。
- [ ] AC6 WIP 无任务/提交认领：`git log --all --oneline -S 'maintainSemanticAnchor' -- src/` 为空，`grep -rl 'transcriptSemanticAnchor\|transcriptViewportOperationOwner' tasks goals | grep -v 'tasks/gap-ac323-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac108-criterion-red-is-uncommitted-first-open-scroll-wip.md' | grep -v 'tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md'` 为空。两条读数逐字入档。
- [ ] AC7 字节纪律：任务分支相对 develop 的 `git diff --name-only develop..HEAD` 只含 `tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md`；主检出的未提交 WIP 在任务开始与结束时的 `git hash-object` 相等（至少覆盖 `src/modules/chat-session/scroll/transcriptScrollController.ts` 与 `src/modules/chat-session/hooks/chatSessionController.ts`），未改 `src/**`、`e2e/**`、`playwright.config.ts` 一个字节（判据 spec 只跑不改）。
- [ ] AC8 诚实登记：完成记录的 Evidence 必须逐字写本轮之后 ledger 的 AC-120 尾巴；若仍为 `fail` 而净检出直跑为绿，写明「被提交的 tree 满足 AC-120；台账红来自主检出未提交 transcript semantic anchor WIP」，不得写成已通过，也不得用净检出的绿替代台账读数。

## DoD

- AC-120 判据在 gate 记录的 tree（`5836322c9` / `51b97c45…`，源码面同 `b75263cf5` / `9e61804c…`）的净检出上被真的跑过一次并 exit 0，命令、退出码、Playwright 摘要、`[voice-upload]` 读数与跑动窗口逐字入档——不是复述 expect，也不是读台账尾巴。
- 归因段落里的每条读数（`composer never rendered at /?voiceDebug=1`、快照 `An error occurred while loading the chat interface.`、trace 的 `ReferenceError: Cannot access 'maintainSemanticAnchor' before initialization` 及其栈、两次 fail 的 gate 事件与 treeSha、立案时 tsc 的 TS2448/TS2454 + 其余 8 条 WIP 错误、`git status` 23 项与 sha256 漂移、401 噪声辨析、WIP 无任务/提交认领）都能由任何人在同一 checkout 上复核。
- 完成记录明确写出「被提交的 tree 满足 AC-120；台账红来自主检出的未提交 transcript semantic anchor WIP」，并给出 remedy：该 WIP 的归属方把 `maintainSemanticAnchor` 的声明移到使用之前（或改用函数声明/ref）并随 WIP 提交；若落地后 AC-120 真实回归，另立修复任务。本条不代改。
- 交付物只动 `tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md`：主检出的未提交工作树、判据 spec、实现、宿主配置一个字节未动（AC7 的 `git hash-object` 前后相等）。

## Touches

- tasks/gap-ac120-criterion-red-is-uncommitted-first-open-scroll-wip.md（自触）
- e2e/voice-trim.spec.ts（只跑不改：AC-120 判据本体）
- src/modules/chat-session/scroll/transcriptScrollController.ts（只读不改：`maintainSemanticAnchor` TDZ 崩点证据）