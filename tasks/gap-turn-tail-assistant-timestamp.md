---
id: gap-turn-tail-assistant-timestamp
title: transcript 时间戳：每回合 assistant 只在末尾显示一次（进行中不显示、tool_use 也算末尾、导出同步）
status: done
labels:
  - transcript
  - ui
  - timestamps
  - tdd
parent: null
children: []
extra: {}
---
## Proposal

transcript 里的时间戳显示不一致：user 行始终有时间戳，但每个回合的 assistant 行只有**第一行**（通常是 thought）有时间戳，之后全部没有。这不是数据缺失，是渲染门控造成的——`rows/MessageComponent.tsx:897` 用 `{!isGrouped && <span>{formattedTime}</span>}` 渲染 assistant 时间戳，而 `isGrouped = prevMessage.type === message.type`（`MessageComponent.tsx:248-252`）。`useChatMessages` 把 thinking、`tool_use`、正文全部发成 `type: 'assistant'`，所以一个回合里只有紧跟 user 行的那一行是未分组、其余全部被分组；user 行（`:475`、`:481`）没有分组门控，因此从不消失。

期望行为：**每一回合的 assistant 消息只在末尾显示一次时间戳，中间不显示。** 采用已确认的默认值：

- **①a** 进行中的回合不显示末尾时间戳；回合结束后才出现。
- **②b** 末尾时间戳仍放在既有的 copy/speak/fork 操作条里，不新开一行。
- **③a** `tool_use` 行也算回合末尾——时间戳打在工具卡片下方。

判定采用**位置规则**而非 `forkAnchorId`：一行是回合末尾，当且仅当它的下一条可见行不存在，或下一条是回合开头（`type === 'user'` 或 `type === UNATTENDED_TURN_MESSAGE_TYPE`）。不选 `forkAnchorId` 的理由有四条：① **anchors 只落 assistant 文本行**——claude 只在回合末尾的一条 assistant 文本消息上盖锚点（`server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`，搜集器为 `server/modules/providers/list/claude/sessions/transcript.ts:582-620`），而验收 ③a 要求 `tool_use` 行也能当回合末尾，该行没有锚点；② **覆盖面局部**——实测四家 provider 写 `forkAnchorId`：claude（`server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`）、codex（`server/modules/providers/list/codex/sessions/codex-sessions.provider.ts:2291-2299`）、agy（`server/modules/providers/list/agy/sessions/agy-sessions.provider.ts:317-320`）、codebuddy（`server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts:704-714`），cursor/dsh/opencode/fake 完全不盖；③ **进行中语义各 provider 不一致**——claude/agy/codebuddy 在 `running` 时扣住最后一轮（如 `collectClaudeForkAnchorUuids(rawMessages, options.running === true)`），codex 的 `collectCodexForkAnchorRows` 无 running 抑制；④ **同一 inFlightTurnMessages 边界**——位置规则与 `src/modules/chat/transcript/ChatMessagesPane.tsx:408-425` 的 `inFlightTurnMessages` 使用同一回合边界（下一条不存在，或下一条 `type` 为 `user`/`UNATTENDED_TURN_MESSAGE_TYPE`），对所有 provider 与流式状态都成立。

两条独立渲染路径必须同步改：实时面板 `ChatMessagesPane.tsx` 与静态导出 `export/TranscriptExportDocument.tsx`。导出侧不传 `isInFlightTurn`（静态导出永远视为回合已结束），若不同步补 `nextMessage`，导出里的 assistant 时间戳会整体消失。

## Plan

**严格 TDD，顺序不可调换：**

1. **先写红测**：新增 `src/modules/chat/transcript/tests/turnTailTimestamp.test.tsx`，按 `src/modules/chat/tests/forkFromAssistantReply.test.tsx` 的 fixture 模式（`promptRow`/`turnEndingAnswer`/`inFlightAnswer` 式构造函数 + `render` + `rowFor` 定位）。断言：
   - 一个回合内 assistant 行（thought / tool_use / 正文）**只有最后一行**带时间戳，中间行没有；
   - 进行中的回合（`isInFlightTurn` 为真）末尾**不**带时间戳；
   - `tool_use` 作为回合末尾时，时间戳出现在工具卡片**之后**；
   - user 行时间戳行为不变（每行都有）；
   - 静态导出 `TranscriptExportDocument` 渲染的回合末尾仍带时间戳。
2. **跑红测并记录失败输出**（`bash scripts/test.sh --for-task gap-turn-tail-assistant-timestamp --allow-thin`，或直接 `npx vitest run <file>`）。此时因 `nextMessage` prop 尚不存在、`isTurnLast` 尚未实现而失败——这是 TDD 的第一步证据。
3. **实现**：
   - `rows/MessageComponent.tsx`：`MessageComponentProps` 新增 `nextMessage?: ChatMessage | null`；从 `nextMessage` 推导 `isTurnLast`（下一条不存在、或下一条 `type` 为 `'user'` / `UNATTENDED_TURN_MESSAGE_TYPE`，且 `!isInFlightTurn`）；时间戳槽从 `!isGrouped` 改为 `isTurnLast`；**操作条外层门控**从 `(shouldShowAssistantCopyControl || !isGrouped)` 扩为同时容纳 `isTurnLast`，否则被分组的 tool 尾巴画不出操作条。
   - `ChatMessagesPane.tsx`：在**同一次遍历**里算出 `nextMessageFor`（与 `prevMessageFor` 合并为一个 `useMemo` 返回两个 WeakMap，避免重复遍历与行数膨胀）；两处渲染 `:735`、`:791` 补 `nextMessage={nextMessageFor.get(...) ?? null}`。
   - `export/TranscriptExportDocument.tsx`：`ExportRowProps` 与 `ExportRow` 补 `nextMessage`，`TranscriptExportRows` 的 segment 内与自由行两处对称传入（segment 内用 `item.messages[memberIndex + 1]`，末位用 segment 后的下一条）。
4. **跑绿测**并记录通过输出。
5. **类型与 lint**：`npm run typecheck`、`npx oxlint` 对每个改动文件。
6. **架构棘轮**：`MessageComponent.tsx` 在 `oversizeFiles` 与 `lineBudget.grandfathered` 两处都被钉在 908 行，`ChatMessagesPane.tsx` 钉在 857 行；净增行会同时红两个维度。`ARCHITECTURE_RATCHET_WRITE_BASELINE=1` 重录口要求 pinned 总行数下降 ≥ `burnDownPerRound`（1000 行），对净增变更**必然拒绝**，不是可用路径。正确做法：在 `server/shared/tests/architecture-ratchet.baseline.json` 的 `note` 追加一条 RECORDED CHANGE（写明本任务为何必须净增、改前改后行数），并把两个维度的数值改成实测值。`TranscriptExportDocument.tsx`（158 行）不在基线内，保持 ≤260 行即可。

**不得改动无关文件。**

## AC

- [x] AC1 【TDD 红】新增 `src/modules/chat/transcript/tests/turnTailTimestamp.test.tsx`，在实现前运行并产出失败输出；失败原因是 `nextMessage`/`isTurnLast` 不存在，而非环境或 fixture 错误。
- [x] AC2 【回合末尾一次】单个回合内 assistant 行（thought、`tool_use`、正文）只有**最后一行**渲染时间戳；同一回合的中间 assistant 行不渲染时间戳。user 行每行仍带时间戳（行为不变）。
- [x] AC3 【进行中不显示 ①a】`isInFlightTurn` 为真（回合进行中）时，末尾 assistant 行**不**渲染时间戳；回合结束后重新渲染才出现。
- [x] AC4 【tool_use 也算末尾 ③a】当回合最后一行是 `tool_use` 时，时间戳渲染在工具卡片**下方**；该行的操作条外层门控被放宽到能容纳这一情形（被分组的 tool 尾巴仍画出操作条）。
- [x] AC5 【②b 操作条内】末尾时间戳仍在既有 copy/speak/fork 操作条容器内，不新增独立的一行/独立容器。
- [x] AC6 【导出同步】`export/TranscriptExportDocument.tsx` 传入 `nextMessage`；静态导出中 assistant 回合末尾仍带时间戳（不会整体消失），且导出侧行为等价于「回合已结束」。
- [x] AC7 【单次遍历】`ChatMessagesPane.tsx` 的 `nextMessageFor` 与 `prevMessageFor` 由同一个 `useMemo`/同一次遍历产出，不对 `groupedVisibleMessages` 再遍历一遍。
- [x] AC8 【棘轮】`server/shared/tests/architecture-ratchet.test.ts` 全绿；`architecture-ratchet.baseline.json` 的 `note` 含本任务的 RECORDED CHANGE 条目，`oversizeFiles`/`lineBudget` 两个维度数值等于实测值；`TranscriptExportDocument.tsx` 未超 260 行新文件上限。
- [x] AC9 【质量门】`npm run typecheck` 退出 0；`npx oxlint` 对每个改动文件退出 0；`bash scripts/test.sh --for-task gap-turn-tail-assistant-timestamp --allow-thin` 全绿。
- [x] AC10 【范围】除 Touches 列出的文件外无改动；不新增 provider、不改 `useChatMessages` 的 type 词表、不动 `forkAnchorId` 语义。

## DoD

每回合 assistant 只在末尾显示一次时间戳、中间不显示；进行中回合不显示、结束才出现；`tool_use` 作为末尾时时间戳在卡片下方；时间戳仍在操作条内；实时面板与静态导出两条路径一致；TDD 红→绿的过程有实际执行输出作为证据；架构棘轮以 RECORDED CHANGE 方式诚实重录并通过；typecheck/oxlint/scoped tests 全绿。

## Touches

- tasks/gap-turn-tail-assistant-timestamp.md
- src/modules/chat/transcript/rows/MessageComponent.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/export/TranscriptExportDocument.tsx
- src/modules/chat/transcript/tests/turnTailTimestamp.test.tsx (new)
- server/shared/tests/architecture-ratchet.baseline.json

## Context

### 证据来源（只读诊断，2026-12-17）

- `src/modules/chat/transcript/rows/MessageComponent.tsx:248-252` — `isGrouped = prevMessage && prevMessage.type === message.type && (assistant|user|tool|error)`。
- `src/modules/chat/transcript/rows/MessageComponent.tsx:897` — `{!isGrouped && <span>{formattedTime}</span>}`，时间戳的唯一 assistant 门控；`:322` 定义 `formattedTime`。
- `src/modules/chat/transcript/rows/MessageComponent.tsx:872` — 操作条外层门控 `(shouldShowAssistantCopyControl || !isGrouped)`；`:874/:877` copy+speak、`:880` fork、`:897` 时间戳。
- `src/modules/chat/transcript/rows/MessageComponent.tsx:475`、`:481` — user 行时间戳，无分组门控。
- `src/modules/chat/transcript/rows/MessageComponent.tsx:708` — `message.isToolUse ?` 的 `ToolRenderer` 分支；tool 行与其它行共用同一个组件，故 ③a 不需要新分支，只需要放宽外层门控。
- `src/modules/chat-session/hooks/useChatMessages.ts:21` — `UNATTENDED_TURN_MESSAGE_TYPE = 'unattended'`（回合开头 token 之一）。
- `src/modules/chat/transcript/ChatMessagesPane.tsx:408-425` — `inFlightTurnMessages` 的回合遍历，`row.type === 'user' || row.type === UNATTENDED_TURN_MESSAGE_TYPE` 即回合开头；本任务的 `isTurnLast` 复用同一语义。
- `src/modules/chat/transcript/ChatMessagesPane.tsx:601-616` — `prevMessageFor`（WeakMap + 对 `groupedVisibleMessages` 的修复循环）；`:735/:791` 两处渲染。
- `src/modules/chat/export/TranscriptExportDocument.tsx` — `ExportRowProps`/`ExportRow` 只转发 `message`/`prevMessage`，不传 `isInFlightTurn`；`TranscriptExportRows` 用 `groupWorkSegments(messages)` 分别处理 segment 成员与自由行。
- `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717` — `forkAnchorId` 每回合只盖一条 assistant 文本、进行中扣住（搜集器 `server/modules/providers/list/claude/sessions/transcript.ts:582-620`）；这是不选它作判据的原因。codex（`server/modules/providers/list/codex/sessions/codex-sessions.provider.ts:2291-2299`）、agy（`server/modules/providers/list/agy/sessions/agy-sessions.provider.ts:317-320`）、codebuddy（`server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts:704-714`）也写 `forkAnchorId`，cursor/dsh/opencode/fake 不写。

### 架构棘轮读数（实测）

- `oversizeFiles`：`MessageComponent.tsx` = 908，`ChatMessagesPane.tsx` = 857。
- `lineBudget.grandfathered`：同上 908 / 857；`totalLines` = 314222，`newFileLimit` = 260，`burnDownPerRound` = 1000。
- `compareLineBudget`（`architecture-ratchet.test.ts:438-473`）：非祖父文件超 `newFileLimit` 报 `基线外→N — 新文件不得超过 260 行`；pinned 总行数 `只降不升`；`enforceBurnDown` 时要求下降 ≥ 1000 行。
- 重录口（`:887-918`）在 burn-down 不足时 `refusing to re-record` 并 `exitCode=1`——净增变更无法走重录口，只能走 `note` 里的 RECORDED CHANGE。

### 测试落点

- 新测试放 `src/modules/chat/transcript/tests/`（同目录已有 `closedSurfaceUnmountInvariant.test.tsx`）；fixture 模式参照 `src/modules/chat/tests/forkFromAssistantReply.test.tsx`。
- `src` 测试不在 `scripts/suite-duration-baseline.tsv` 内，无需补基线行。
- AC 自测命令必须带 `--for-task gap-turn-tail-assistant-timestamp`，不得跑全量 suite（全量会触发 suite-scope-check 中止）。

## Evidence

### TDD 红 → 绿（同一命令）

- 红（实现前）：`npx vitest run src/modules/chat/transcript/tests/turnTailTimestamp.test.tsx` → exit 1，`Tests 4 failed (4)`，四条均为行为缺陷、非环境/fixture 错误：
  - `a mid-turn thought must not draw a timestamp`（当时首行未分组 ⇒ 有）
  - `a turn in flight must not draw its tail timestamp`
  - `the tool card ending a turn must draw the timestamp`
  - `the export must not draw a mid-turn timestamp`
- 绿（实现后）：同一命令 exit 0，`Test Files 1 passed (1)` / `Tests 4 passed (4)`。

### 质量门

- `npm run typecheck` → exit 0（tsconfig.json / server/tsconfig.json / scripts/tsconfig.json 三个工程）。
- `npx oxlint <四个改动文件>` → exit 0（仅既有 warning，无 error）。
- `bash scripts/test.sh --for-task gap-turn-tail-assistant-timestamp --allow-thin` → exit 0，`# pass 1` / `# fail 0`；suite-scope-check `PASS`，`__PERFILE__ ... turnTailTimestamp.test.tsx passed=true`。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → exit 0，9/9 通过。

### 架构棘轮（RECORDED CHANGE）

- 实测 `MessageComponent.tsx` 908 → 932、`ChatMessagesPane.tsx` 857 → 864，`lineBudget.totalLines` 314222 → 314253；`architecture-ratchet.baseline.json` 的 `note` 已追加本任务 RECORDED CHANGE 条目，`oversizeFiles` 与 `lineBudget.grandfathered` 两处数值均改为实测值，未上调任何阈值（`newFileLimit`=260、`burnDownPerRound`=1000 不变）。

### 预合并检查

- `git merge --no-edit develop` → `Already up to date.`（develop 自 fork 点 4a5659d94 未前进）。
- `anti-drift-touches-check.js --task gap-turn-tail-assistant-timestamp --merge-target develop` → `ANTI-DRIFT OK`，5 个实际改动文件全部落在 Touches 内。
- `registry-bare-filename-scan.js --check --root <worktree>` → exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`。本仓库没有 quay 的 `plugin/scripts/` carrier，canary 样本在 develop 上同样缺失（环境性 not-applicable），机械 fan-in 仅在存在 `plugin/scripts/registry-bare-filename-scan.ts` 时才判该轴；不为此在 Touches 之外造 carrier。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只移动 transcript 行时间戳的渲染位置（实时面板与静态导出两条渲染路径的 nextMessage 传递），未新增或删除模块依赖边、未改 provider 运行时调用面与持久化能力，L_D/L_G 没有可量化的新读数；质量面由 TDD 红绿、typecheck、oxlint 与 architecture-ratchet 覆盖。

## 更正记录

日期：2026-12-17。

本小节仅更正本文档中两处论证事实错误，**不影响实现，不重判 AC/DoD，不改变本任务的 done 判定**（实现 commit `6b801f961` 已在 develop）。

1. **provider 路径错误**：原文在 `server/modules/providers/claude/` 下引用了 `claude-sessions.provider.ts:698-717`（缺 `list/claude/sessions/` 层级），该组合路径在 git 全历史中不存在（`git log --all -- <该路径>` 为空）。真实路径为 `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`（锚点盖章点 `:711`），搜集器本体为 `server/modules/providers/list/claude/sessions/transcript.ts:582-620`。
2. **`forkAnchorId` 覆盖面写反**：原文把覆盖面写成 claude 独占（仅 claude 盖、其它 provider 不盖）。实测当前树有四家 provider 写 `forkAnchorId`：claude（`server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:711`）、codex（`server/modules/providers/list/codex/sessions/codex-sessions.provider.ts:2293`）、agy（`server/modules/providers/list/agy/sessions/agy-sessions.provider.ts:320`）、codebuddy（`server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts:714`）；cursor/dsh/opencode/fake 四个 provider 目录 grep 零命中。
3. **不选 `forkAnchorId` 的理由**按 Proposal 改写为四条：① anchors 只落 assistant 文本行，覆盖不了 `tool_use` 回合末尾；② 覆盖面局部（cursor/dsh/opencode/fake 不盖）；③ 进行中语义各 provider 不一致（claude/agy/codebuddy 传 `running` 扣最后一轮，codex 无 running 抑制）；④ 位置规则与 `ChatMessagesPane.tsx:408-425` 的 `inFlightTurnMessages` 使用同一回合边界，对所有 provider 与流式状态都成立。
