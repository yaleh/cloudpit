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

- [ ] AC1 红态基线（新判据 `src/modules/chat/tests/errorRowDetails.test.tsx` 第一条）：给 `normalizedToChatMessages` 一条 `{ kind: 'error', content: 'agy ACP did not answer session/prompt within the 7200000ms ceiling', code: 'AGY_ACP_REQUEST_TIMEOUT', statusCode: 504, details: { mode: 'ceiling', elapsedMs: 8_214_000, lastUpdateAgoMs: 5_800, inFlightToolCalls: 0 } }`，断言产出的 `ChatMessage` 带 `errorCode === 'AGY_ACP_REQUEST_TIMEOUT'` 且 `errorDetails.mode === 'ceiling'`；**改动前红**，把实际产出的行对象 `JSON.stringify` 原样贴进 Evidence。`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx` 退出 0。
- [ ] AC2 渲染臂：`<MessageComponent>` 渲染该错误行，`container.textContent` 含 `AGY_ACP_REQUEST_TIMEOUT`、含 `ceiling`、含 `elapsedMs`；把三个读数打印出来。
- [ ] AC3 负向臂（无 details 的普通错误不被改坏）：`{ kind: 'error', content: 'boom' }` 渲染后 `textContent` **不含** `errorCode`/`details` 之类字样，且不出现空梢（不得出现 `details:` 后面跟空串或 `undefined`）。
- [ ] AC4 既有契约不红：`npx vitest run src/modules/chat/tests/voiceErrorMessages.test.tsx src/modules/chat/tests/voiceErrorNoticePersistence.test.tsx` 退出 0（错误行的既有呈现路径）。
- [ ] AC5 MCP 浏览器实际操作 + 截图：在本会话页面上找到那条超时错误行，截图存 `tmp/bug-repro-error-details.png`，并把展开后的 `code`/`details` 文本一并贴进 Evidence；若当前会话没有可用的超时行，则用 `?ui-scenario=1` 失败的临时探针页面截图并说明。（待外部：仅当本会话确实无超时行时才需要人工构造语料）
- [ ] AC6 静态门：`npm run typecheck` 退出 0（含 `src/shared/types/chatMessages.ts` 的新字段）；`npx oxlint --config .oxlintrc.json` 对三个改动文件 0 告警。

## DoD

真落地判据：在本会话真实页面上，一条由 ceiling 切出的错误行能够展开看到 `code=AGY_ACP_REQUEST_TIMEOUT` 与 `details` 的五个读数（含 `mode=ceiling`、`elapsedMs`、`lastUpdateAgoMs`、`inFlightToolCalls`），截图与文本读数贴进 Evidence；再用**同一个组件**渲染一条无 `details` 的普通错误行，证明未又多画一层空壳。`git diff` 只含 `src/shared/types/chatMessages.ts`、`src/modules/chat-session/hooks/useChatMessages.ts`、`src/modules/chat/transcript/MessageComponent.tsx`、`src/modules/chat-session/hooks/useChatRealtimeHandlers.ts`（若 `protocol_error` 也带上 code）、新判据、本任务文件。

## Touches

- tasks/gap-chat-error-row-drops-machine-readable-failure.md (self-touch)
- src/shared/types/chatMessages.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/tests/errorRowDetails.test.tsx (new)

## Notes

不把错误行改成可交互的重试按钮（那是另一个机制）。也不把 `details` 画成一整块 JSON：初始形态是一行 `mode=ceiling · 137min · 最后帧 5.8s 前 · 在飞 0` 的摘要，展开后才是完整键值。

与 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress` 的关系：那条把 `progressCount`/`lastProgressAgoMs` 加进 `details`，本条把 `details` 接到页面上；两条可以各自先落，页面会自动多出两个读数（不写任何“等那条”的绑定）。
