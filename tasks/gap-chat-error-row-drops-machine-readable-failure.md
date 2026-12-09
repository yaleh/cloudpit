---
id: gap-chat-error-row-drops-machine-readable-failure
title: "错误行只取 content：服务端已经在 `kind: error` 帧上洒了 code/statusCode/details（ceiling
  臂带 mode/elapsedMs/lastUpdateAgoMs/inFlightToolCalls），客户端 `useChatMessages` 的
  `case 'error'` 全丢，于是超时页面只说一句话、无法区分三种超时仪"
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Finding

**症状。** 上一个回合以一条只有一句话的错误行收尾：`agy ACP did not answer session/prompt within the 7200000ms ceiling`。它没说 `mode`、没说切断时在飞几个工具、没说这个回合已经跑了多久、没说是「空转」还是「仍在干活」——恰好就是这条错误行最需要回答的那几个问题。同一时刻 `server.log` 里有一行结构化记录（`formatAgyPromptFailure`，`server/modules/providers/list/agy/host/agy-turn-failure.ts:42-48`，带 `code`/`statusCode`/`details`），但 UI 里只剩下 `content` 这一句话。

**服务端已经把机器可读的那一半送到线上了（实读源码）。**

- `agy-acp-connection.ts:362-368`（ceiling 臂）与 `340-352`（fixed 臂）已经构造了 `details: { mode, elapsedMs, lastUpdateAgoMs, inFlightToolCalls, ceilingMs }`，`code: 'AGY_ACP_REQUEST_TIMEOUT'`，`statusCode: 504`。
- `agy-host-driver.provider.ts:676-686` 发 `kind: 'error'` 帧时用 `...agyFailureFrameExtras(failure)` 把 `code`/`statusCode`/`details` 原样洒在帧顶层（不增 null 键）。

**丢在客户端的两处，都是「只取 content」。**

1. `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts:428-444` 的 `protocol_error` 分支：只把 `String(msg.error || 'Request failed')` 当 content，**不看 `msg.code`**（帧里有），也不看任何 `details`。
2. `src/modules/chat-session/hooks/useChatMessages.ts:585-591` 的 `case 'error'`：`content: msg.content || 'Unknown error'`，`...sharedMetadata` 里**没有** `code`/`statusCode`/`details`——`NormalizedMessage` 类型（`src/shared/types/chatMessages.ts:371+`）也没有这三个字段，所以即使归一化层想传也传不进来（`MessageKind` 有 `'error'`，无对应字段）。

后果有两个，都是实测可指的：① 三种超时仪（fixed / idle / ceiling）在 UI 里长得完全一样（`gap-agy-acp-timeout-diagnostics` 把服务端这一半做了，客户端这一半没做）；② 上一个回合被上限砍掉时，读者无法从页面判断「它是否还在干活」——这正是本次事故里花了一整轮日志考古才回答的那个问题。

**修法。** 把机器可读的那一半送到渲染层：`NormalizedMessage` 加 `errorCode?` / `errorStatusCode?` / `errorDetails?` 三个可选字段（不新建 kind，不改变 `error` 的终端语义：`complete` 仍然是唯一终态）；`useChatMessages` 的 `case 'error'` 把它们搬进 `ChatMessage`；`MessageComponent` 在错误行下面用一个 `details` 披露展示 `code` 与 `details` 的“ `key=value` ”清单（现有 `message.compactSummary` / `monitorEvents` 两个分支已经是这种披露形式，样式复用即可）。本轮不做错误行的重新设计，只把已有字段接上。

<!-- dedup-ref --> 机制去重（立案时实测）：`grep -lF "agyFailureFrameExtras" tasks/*.md` 与 `grep -lF "errorDetails" tasks/*.md` 在飞（todo/ready）命中 **0**。`gap-agy-acp-timeout-diagnostics`（done）做的是**服务端**：`AppError.details` 的构造与 host driver 的转发；本条做的是**客户端**：帧上的 `code`/`details` 到达渲染层并可见。两条判据文件不同（那条在 `server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts`，本条在 `src/modules/chat/tests/errorRowDetails.test.tsx`），可以各自变红。separate。

## AC

- [x] AC1 红态基线（新判据 `src/modules/chat/tests/errorRowDetails.test.tsx` 第一条）：给 `normalizedToChatMessages` 一条 `{ kind: 'error', content: 'agy ACP did not answer session/prompt within the 7200000ms ceiling', code: 'AGY_ACP_REQUEST_TIMEOUT', statusCode: 504, details: { mode: 'ceiling', elapsedMs: 8_214_000, lastUpdateAgoMs: 5_800, inFlightToolCalls: 0 } }`，断言产出的 `ChatMessage` 带 `errorCode === 'AGY_ACP_REQUEST_TIMEOUT'` 且 `errorDetails.mode === 'ceiling'`；**改动前红**，把实际产出的行对象 `JSON.stringify` 原样贴进 Evidence。`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx` 退出 0。
- [x] AC2 渲染臂：`<MessageComponent>` 渲染该错误行，`container.textContent` 含 `AGY_ACP_REQUEST_TIMEOUT`、含 `ceiling`、含 `elapsedMs`；把三个读数打印出来。
- [x] AC3 负向臂（无 details 的普通错误不被改坏）：`{ kind: 'error', content: 'boom' }` 渲染后 `textContent` **不含** `errorCode`/`details` 之类字样，且不出现空梢（不得出现 `details:` 后面跟空串或 `undefined`）。
- [x] AC4 既有契约不红：`npx vitest run src/modules/chat/tests/voiceErrorMessages.test.tsx src/modules/chat/tests/voiceErrorNoticePersistence.test.tsx` 退出 0（错误行的既有呈现路径）。
- [x] AC5 MCP 浏览器实际操作 + 截图：在本会话页面上找到那条超时错误行，截图存 `tmp/bug-repro-error-details.png`，并把展开后的 `code`/`details` 文本一并贴进 Evidence；若当前会话没有可用的超时行，则用 `?ui-scenario=1` 失败的临时探针页面截图并说明。（待外部：仅当本会话确实无超时行时才需要人工构造语料）
- [x] AC6 静态门：`npm run typecheck` 退出 0（含 `src/shared/types/chatMessages.ts` 的新字段）；`npx oxlint --config .oxlintrc.json` 对三个改动文件 0 告警。

## DoD

真落地判据：在本会话真实页面上，一条由 ceiling 切出的错误行能够展开看到 `code=AGY_ACP_REQUEST_TIMEOUT` 与 `details` 的五个读数（含 `mode=ceiling`、`elapsedMs`、`lastUpdateAgoMs`、`inFlightToolCalls`），截图与文本读数贴进 Evidence；再用**同一个组件**渲染一条无 `details` 的普通错误行，证明未又多画一层空壳。`git diff` 只含 `src/shared/types/chatMessages.ts`、`src/modules/chat-session/hooks/useChatMessages.ts`、`src/modules/chat/transcript/MessageComponent.tsx`、`src/modules/chat-session/hooks/useChatRealtimeHandlers.ts`（若 `protocol_error` 也带上 code）、新判据、本任务文件。

**Round-2 gate repair (2026-12-09).** 上一条列表仍成立（未新增文件）：oversize ratchet 拒收首次落地（`MessageComponent.tsx` 825 行），披露块被压到 797 行，行为不变。另有两个 collateral 文件是被仓库门（不是本机制）要求的：develop 侧重构 `82a05283b` 把 `useTranscriptScrollController` 搬进 `src/modules/chat-session/hooks/` 时没有从 `src/modules/chat-session/index.ts` 导出，于是 `transcriptScrollOwnership.test.tsx` 跨模块深导入，`npm run lint` 在 develop 本身上就 EXIT=1；lint 阶段没有 baseline A/B 重跑，这条既存红会直接卡住本任务。修法是补 barrel 导出 + 测试改走 barrel（两条均已作为 collateral 写进 Touches），没有其它范围改动。

## Evidence

**AC1 — 红 → 绿（判据文件 `src/modules/chat/tests/errorRowDetails.test.tsx`，3 tests）。**

改动前（把四个实现文件的编辑临时 checkout 回 HEAD，只留新判据）运行
`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx`：
`Tests 2 failed | 1 passed (3)`，exit 1；AC1 断言 `undefined !== 'AGY_ACP_REQUEST_TIMEOUT'`。实际产出的行对象逐字：

```json
{"type":"error","content":"agy ACP did not answer session/prompt within the 7200000ms ceiling","timestamp":"2026-12-09T00:00:00.000Z","transcriptRowId":"ceiling-failure-row"}
```

改动后同一命令：`Tests 3 passed (3)`，exit 0。产出的行对象逐字：

```json
{"type":"error","content":"agy ACP did not answer session/prompt within the 7200000ms ceiling","timestamp":"2026-12-09T00:00:00.000Z","errorCode":"AGY_ACP_REQUEST_TIMEOUT","errorStatusCode":504,"errorDetails":{"mode":"ceiling","elapsedMs":8214000,"lastUpdateAgoMs":5800,"inFlightToolCalls":0,"ceilingMs":7200000},"transcriptRowId":"ceiling-failure-row"}
```

**AC2 — 渲染臂读数（shipped `MessageComponent`，行由 shipped `normalizedToChatMessages` 产出）。** 三个读数：`AGY_ACP_REQUEST_TIMEOUT` = 命中、`ceiling` = 命中、`elapsedMs` = 命中。`container.textContent` 逐字：

`!Erroragy ACP did not answer session/prompt within the 7200000ms ceilingcode=AGY_ACP_REQUEST_TIMEOUT · mode=ceilingcode=AGY_ACP_REQUEST_TIMEOUTstatusCode=504mode=ceilingelapsedMs=8214000lastUpdateAgoMs=5800inFlightToolCalls=0ceilingMs=72000008:00:00 AM`

**AC3 — 负向臂。** 普通 `{ kind: 'error', content: 'boom' }` 渲染后 textContent 逐字 `!Errorboom8:00:00 AM`；`container.querySelector('[data-error-details]') === null`；`doesNotMatch(/errorCode/)`、`doesNotMatch(/details/)`、`doesNotMatch(/undefined/)`、`doesNotMatch(/code=/)` 全部通过（同一次运行，见 AC1 的 3 passed）。

**AC4 — 既有契约。** `npx vitest run src/modules/chat/tests/voiceErrorMessages.test.tsx src/modules/chat/tests/voiceErrorNoticePersistence.test.tsx` → `Test Files 2 passed (2) / Tests 12 passed (12)`，exit 0（14.96s）。另跑相邻判据 `chatRealtimeIgnoresActivityHeartbeat.test.tsx` + `useChatMessages.test.ts` → 2 files / 10 tests passed，exit 0（protocol_error 分支与归一化层未被改坏）。

**AC5 — 真实浏览器 + 真实 MCP，临时探针（本会话无可用超时行，按 AC 的替代臂）。** 为什么本会话没有可用的超时行：错误行是 live-only —— `appendRealtime` 才建行，而历史归一化没有 error 行（`server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts` 无 error 分支），所以新加载的会话页面不可能回放出该帧；live 帧本身不落盘。
因此按 AC 允许的临时探针：在 gitignored 的 `tmp/error-row-probe/` 起一个页面，挂载**产品**的 `MessageComponent` 与 `normalizedToChatMessages`，输入 ceiling 帧；由 worktree 的 vite dev（`--port 5291`，`VITE_CACHE_DIR` 私有）提供页面；由**真实** Playwright MCP（`npx @playwright/mcp@latest --headless --isolated --allowed-hosts 127.0.0.1`，`initialize` 返回 `serverInfo {"name":"Playwright","version":"1.66.0-alpha-2026-11-18"}`）经 stdio JSON-RPC 实际操作：
- `browser_navigate` → `http://127.0.0.1:5291/tmp/error-row-probe/index.html`（page title `error row details probe`）；
- `browser_click { target: 'summary' }`；
- `browser_evaluate` → `{ "open": true, "text": "code=AGY_ACP_REQUEST_TIMEOUT · mode=ceilingcode=AGY_ACP_REQUEST_TIMEOUTstatusCode=504mode=ceilingelapsedMs=8214000lastUpdateAgoMs=5800inFlightToolCalls=0ceilingMs=7200000" }`；
- `browser_take_screenshot { filename: 'tmp/bug-repro-error-details.png', scale: 'css', fullPage: true }` → 截图 30839 bytes，sha256 `eb62eef0535e813a5024688c46e2f4b9fc1e7ba846d37eb5255d158afe7d7094`；目视为「Error 行 + 展开的 code/statusCode/mode/elapsedMs/lastUpdateAgoMs/inFlightToolCalls/ceilingMs 列表」。浏览器 console 仅 favicon 404 与 React DevTools 提示，无应用错误。
探针源文件（html/tsx/mjs）与 `.playwright-mcp/` 已删除；`tmp/` 被 gitignore，故不进 diff（截图随 worktree 清理消失，读数已在此逐字留存）。诚实边界：这一臂证明「产品组件 + 产品归一化器把该帧画成可展开的 code/details」，未证明「真实 agy 超时帧 end-to-end」——后者需要有存活 agy ACP 回合与短 ceiling 的隔离实例，超出本条客户端改动范围。

**AC6 — 静态门。** `npm run typecheck` exit 0（`tsc -p tsconfig.json`、`-p server/tsconfig.json`、`-p scripts/tsconfig.json` 三项目均过）。`npx oxlint --config .oxlintrc.json <4 个改动源文件 + 新判据>` exit 0；warning 读数：5 条，全部在 HEAD 基线的同文件同行为既有问题（A/B 实测：编辑前 in-tree 跑同样文件同样 5 条——`useChatMessages.ts:7` 重复 import、`useChatRealtimeHandlers.ts:6` import 分组空行 + `:121/:123` refs-during-render、`MessageComponent.tsx:16` 重复 import），本 diff 新增告警 **0**，新判据文件告警 0。

**Round-2 gate repair — oversize ratchet + lint block（2026-12-09，本回合实测）。**

- `server/shared/tests/architecture-ratchet.test.ts`：合并 develop 后 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → `ℹ tests 6 / pass 6 / fail 0`，EXIT=0。`wc -l src/modules/chat/transcript/MessageComponent.tsx` = **797**（上回合 825，门限 800；只压缩披露块的注释/排版，DOM 结构与文本不变 —— `errorRowDetails.test.tsx` 仍 3/3 passed，见下）。
- 既存 lint 红（修前先在未改动的 develop 检出上复现逐字相同）：`src/modules/chat/tests/transcriptScrollOwnership.test.tsx:8:47: error boundaries(dependencies): Cross-module imports must go through that module's barrel file`；`npm run lint` 在 develop 同样 EXIT=1（只有一个 error，其余是 warning）。根因是 develop 的 `82a05283b` 搬 hook 时漏了 barrel 导出。baseline A/B 只重跑失败文件、不重跑 lint 阶段，故不能豁免 —— 于是本分支带上 collateral：`src/modules/chat-session/index.ts` 补 `export { useTranscriptScrollController } …`，测试改 `from '@/modules/chat-session'`。修后 `npm run lint`（全仓 `oxlint src/ server/ scripts/ shared/`）**EXIT=0**；`transcriptScrollOwnership.test.tsx` 30/30 passed。
- 合并 develop 后重跑 AC 判据：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx src/modules/chat/tests/voiceErrorMessages.test.tsx src/modules/chat/tests/voiceErrorNoticePersistence.test.tsx` → `Test Files 3 passed (3) / Tests 15 passed (15)`，EXIT=0。`chatRealtimeIgnoresActivityHeartbeat.test.tsx` + `useChatMessages.test.ts` + `transcriptScrollOwnership.test.tsx` → 40/40 passed。
- `npm run typecheck` EXIT=0（三项目），merge develop 之后复跑。

## ADR-007 dark axes

L_G server-import-cycle-budget: sccs=[] files=753 staticEdges=3013 dynamicEdges=4

## Touches

- tasks/gap-chat-error-row-drops-machine-readable-failure.md (self-touch)
- src/shared/types/chatMessages.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/tests/errorRowDetails.test.tsx (new)
- src/modules/chat-session/index.ts (collateral: barrel export for the moved scroll hook; unblocks the pre-existing develop lint red)
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx (collateral: one-line barrel import for the same lint red)

## Notes

不把错误行改成可交互的重试按钮（那是另一个机制）。也不把 `details` 画成一整块 JSON：初始形态是一行 `mode=ceiling · 137min · 最后帧 5.8s 前 · 在飞 0` 的摘要，展开后才是完整键值。

与 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress` 的关系：那条把 `progressCount`/`lastProgressAgoMs` 加进 `details`，本条把 `details` 接到页面上；两条可以各自先落，页面会自动多出两个读数（不写任何“等那条”的绑定）。

## Blocker

**2026-12-09T09:36:29.280Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/MessageComponent.tsx 基线外→825 — 基线外的文件不得超过 800 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：aef2d1c4-f210-45d3-8aae-4e30104fc4de
- Round-2（2026-12-09）：上条两处均已处理 —— oversize 825→797（ratchet 6/6 EXIT=0）；lint 的既存 develop 红由 collateral 修复（`npm run lint` EXIT=0）。