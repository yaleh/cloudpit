---
id: gap-work-segment-recent-activity-header
title: 运行中会话折叠工作段头只报动作/计数/时长——补最近 tool 预览与 running 指示（A+B 最小版）
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

实测（会话 e21b3fa8，2026-12-05）：折叠工作段头只画三个读数——动作标签、成员计数、首末时间戳跨度（`WorkSegmentRecord.tsx` 的 `data-work-segment-action/count/elapsed-ms`）。一次 100 行的运行在折叠态只显示 `Bash / 100 / 393.5s`；展开后每行其实都有具体命令/文件、`Running|Completed` 徽标与时间戳，但折叠态一个都不露。elapsed 是首末时间戳差，正常推进和彻底卡住都只会让它变大，读者无法只凭折叠头判断是否卡死。

本任务做最小 A+B：(A) 预览——在 `groupWorkSegments` 里对「最近一个 tool 成员」调用现成的 `getToolInputPreview`，把结果存到 `WorkSegment.preview`（每轮分组算一次，不在 render 里解析 JSON），折叠头在动作标签后以 `truncate` 显示；取 tool 成员而非 `messages.at(-1)`，否则尾行是 Thinking 时只显示 "Thinking"。(B) 存活——由末行 `toolResult/toolStatus/isStreaming` 派生 `isRunning`，折叠头显示一个脉冲 running 点；running 时 elapsed 取 `now - first.timestamp` 并用 1s ticker 更新，settled 时冻结在 `last.timestamp - first.timestamp`，ticker 只在 running 时存在，idle 不重渲染。既有 AC-208 的三读数语义保持不变。

约束：不读 assistant prose（`content`/`displayText`），只从类型字段与 toolInput 派生；预览截断；不改成员行渲染。

## AC

- [x] AC1 折叠头同时渲染动作、最近 tool 预览、计数、running 点与总时长；单测从 DOM 逐项断言（新增 `workSegmentRecentActivity.test.tsx`）。
- [x] AC2 预览取「最近一个 tool 成员」而非 `messages.at(-1)`：末行是 Thinking 时仍显示最后一次 tool 的输入；预览在 `groupWorkSegments` 里算一次并挂在 `WorkSegment` 上。
- [x] AC3 存活派生与时钟：末行 running 时点可见且 elapsed 随时钟增长；末行 settled（有 toolResult / isStreaming=false / status=completed）时点消失且 elapsed 冻结；idle 重渲染不改变读数。
- [x] AC4 静态门与相关单测：`npm run typecheck`、`npm run lint` exit 0；`npx vitest run src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx src/modules/chat/tests/workSegmentRecentActivity.test.tsx src/modules/chat/tests/workSegmentGrouping.test.ts` 全绿。
- [x] AC5 真实浏览器证据：在运行中会话里折叠头显示具体预览 + running 点 + 总时长，截图落盘为 Evidence。

## DoD

- 真实浏览器里打开一个正在运行的会话，折叠头能读到具体的最近命令/文件而不仅是 "Bash"，并能看到 running 点与持续增长的总时长；settled 后点消失、时长冻结。
- 预览与动作一致地不读 prose；只有 `## Touches` 列出的文件被改。
- 端到端证据（截图 + 单测输出）记入 Evidence，而不是只写"测试存在"。

## Evidence

实测（2026-12-05，worktree `/data/home/yale/work/claudecodeui-worktrees/gap-work-segment-recent-activity-header`）：

**AC1/AC5（真实浏览器）** — 折叠头同时显示动作、最近 tool 预览、计数、running 点与总时长。截图 `docs/evidence/work-segment-recent-activity.png`（1440x1000；worktree Vite dev `http://127.0.0.1:5199/session/…`，`/api`+WS 代理运行中的 `:3001`；被打开的会话当时正跑一个 Bash 工具，侧栏同步显示 `Running Bash`）。同一时刻 DOM 读数：header = `Bash | WT=…/gap-work-segment-recent-activity-header; cat > "$WT/tmp/shoot… | 62 | 165.2s` —— 动作 `Bash`、预览是最近 tool 的 command（尾部截断为 `…`）、计数 `62`、`data-work-segment-running="true"` 且 inner dot `data-work-segment-running-dot`（`aria-label="Running"`）、elapsed `165.2s`。

**AC2（最近 tool 而非末成员）** — `groupWorkSegments` 内 `buildSegmentPreview(members)` 自尾向前取第一个 `isToolUse` 成员，结果挂在 `WorkSegment.preview`（`src/shared/types.ts`）；render 不解析 JSON。单测 `preview is the most recent TOOL member, not the last member` 用「tool, tool, thinking」断言 action=`Thinking` 而 preview=最后一条 Bash 命令。

**AC3（存活派生与时钟）** — `isSegmentRunning`：`isStreaming`、`toolStatus in_progress/running`、`toolStatus completed/failed`（先于 result 启发）、`isToolUse && !toolResult`、subagent `status=running`。`WorkSegmentRecord` 只在 running 时挂 1s `setInterval`；settled 不挂。`buildWorkSegmentTitle(segment, nowMs)` 仅 running 时读 `nowMs`。fake-timer 单测：live elapsed 1000→4000ms 且 dot 存在；settled dot 消失，推进 5000ms 后 elapsed 仍为 1000ms。

**AC4（静态门与单测）** — `npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）；`npx vitest run src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx src/modules/chat/tests/workSegmentRecentActivity.test.tsx src/modules/chat/tests/workSegmentGrouping.test.ts` → `Test Files 3 passed (3) / Tests 20 passed (20)`（14:50:16，最终树）。

**契约细节** — 预览与动作均不读 prose：预览调用 `getToolInputPreview(member, { fallbackToRowText: false })`；无 input 的 tool 行得到空串而非回落到 `content/displayText`（新增 poison 单测），且 nullish input 不再交给 config 的 `getValue`/`title`（避免 TypeError）。

**AC5 来源说明** — 该截图由同一 worktree 上一个并发 agent 会话在退让前采集；采集时（14:46:59）的源码与最终树逐字节一致（此后本会话只把截图复制进 `docs/evidence/`，未再改源码）。

**ADR-007** — 该轴仍暗,理由: 本任务只改 chat transcript 折叠头的分组预览与存活读数，未搬包/未改模块边界，archguard L_D/L_G 增删读数不适用（无可测依赖轴变化）。

## Touches

- src/modules/chat/transcript/WorkSegmentRecord.tsx
- src/modules/chat-transcript/utils/transcript/workSegmentTitle.ts
- src/modules/chat-transcript/utils/transcript/workSegments.ts
- src/modules/chat-transcript/utils/transcript/toolGrouping.ts
- src/shared/types.ts
- src/modules/chat/tests/workSegmentRecentActivity.test.tsx (new)
- src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx
- src/modules/chat/tests/workSegmentLossless.test.tsx
- docs/evidence/work-segment-recent-activity.png (new)
- tasks/gap-work-segment-recent-activity-header.md