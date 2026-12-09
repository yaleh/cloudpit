---
id: gap-agy-acp-ceiling-bounds-wall-clock-not-progress
title: agy ACP 2h 上限按墙钟计量而不是按进展：1921 step / 中位 1 s 步间隔的回合在最后一步后 6 秒被砍（实测
  16:31:34 落步、16:31:40 触发），改由「完成的工具调用」续期、静默才切
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**实测读数（本会话语料直算）。** 回合 21（`step_index` 3866…5056）共 **1921 step / 1133 次工具调用 / 12 次 compaction**，`created_at` 跨度 **136.8 min**；步间隔中位数 **1 s**；**切断前 60 s 内落了 14 个 step，最后一条 step 停在 16:31:34（本地），6 秒后上限在 16:31:40 触发**（同一时刻 `acp-server-20261209_135044-29851.log` 记到 `ACP Request received: session/cancel` → `ForceStopCascadeTree`）。砍掉之后 agent 仍在产出（16:31:45 还有 `GENERIC` step 落进 transcript）。

**机制（实读源码）。** 上限是 `server/modules/providers/list/agy/acp/agy-acp-client.ts:31` 的 `DEFAULT_AGY_ACP_PROMPT_CEILING_MS = 2 * 60 * 60_000`，在 `server/modules/providers/list/agy/acp/agy-acp-connection.ts` 的 `request()` 里以 `setTimeout(..., timeout.ceilingMs)` **在请求发出时一次性布防**：入站帧只重置 `idleTimer`（`touchWatchdogs()` → `armIdleTimer()`），**从不重置 ceiling 计时器**。于是 ceiling 量的是「自 `session/prompt` 发出以来的墙钟」，而 idle 窗口量的是「多久没有帧」。一个 1921 步、每秒都在动的回合，与一个 0 步空转的回合，在上限眼里完全相同。

**为什么这是缺陷而不是「上限本来如此」。** 该常量的注释把自己的目的写成「防一个永不停的会话」（`agy-acp-client.ts:24-30`：「without it a wedged agent that keeps emitting updates would hold the turn forever」）——注意这句把 `wedged` 与 `keeps emitting updates` 当成同一件事，而这正是本次被证伪的前提：本次被砍的回合既没 wedged，也不是只在发心跳，它在完成工具调用。运维侧唯一的旋钮是 `AGY_ACP_PROMPT_CEILING_MS`，调大只是把同类切断推到 3h/4h，计量对象没变。

**修法（两条）。**

1. 计量对象从「墙钟」换成「无进展时长」：把判定抽成纯模块 `agy-acp-ceiling-policy.ts`（`server/modules/providers/list/agy/acp/` 下，非测试文件受 800 行 ratchet 约束，所以增量必须落进新文件而不是继续堆 `agy-acp-connection.ts`），导出 `shouldCease({ elapsedMs, lastProgressAgoMs, progressCount, idleMs, ceilingMs })`。连接层在每次 `tool_call` 以 `status: 'completed' | 'failed'` 收尾时把 `lastProgressAt` 推到当前时刻并 `progressCount += 1`，ceiling 计时器改为按「距上次进展」重臂；`idleMs` 仍然按帧重臂（原地不动）。
2. 被切时的错误体在既有 `mode/elapsedMs/lastUpdateAgoMs/inFlightToolCalls/ceilingMs` 之外补 `progressCount` / `lastProgressAgoMs`，让「切在一个正在干活的回合上」与「切在一个空转回合上」在错误体里就能分开（客户端侧把这两个读数画出来是另一条任务的事）。

<!-- dedup-ref --> 机制去重（立案时实测，按机制不按关键词）：`grep -lF "DEFAULT_AGY_ACP_PROMPT_CEILING_MS" tasks/*.md` 命中 `gap-agy-acp-turn-step-budget`（done，量的是每回合 step 数的放大器，落的是 step 经济）与 `gap-agy-acp-timeout-diagnostics`（done，量的是超时错误体的字段，落的是 `AppError.details` 与 host driver 转发）；在飞（todo/ready）命中 **0**。本条既不改 step 经济，也不改错误体字段的管道，改的是「上限按什么计量」。separate（判据文件另起 `agy-acp-ceiling-progress.test.ts`，与 `agy-acp-prompt-watchdog.test.ts` 各自可红）。

## AC

- [ ] AC1 判据 `server/modules/providers/tests/agy-acp-ceiling-progress.test.ts` 第一条：真 `AgyAcpConnection` + 注入 transport，`{ idleMs: 60_000, ceilingMs: 300 }`，transport 每 50 ms 回一帧 `session/update`、每 100 ms 回一帧 `tool_call`（`status: 'completed'`），prompt 回复在 t≈600 ms；**改动前**该 promise 以 `code: 'AGY_ACP_REQUEST_TIMEOUT'` reject 且 `details.mode === 'ceiling'`，把 `details` 原样打印。`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-ceiling-progress.test.ts` 退出 0，红臂读数逐字贴进 Evidence。
- [ ] AC2 同一用例改动后 resolve（`stopReason` 原样返回），断言 `elapsedMs >= 600` 且 `elapsedMs > ceilingMs`（活过了原来的墙），打印两个数。
- [ ] AC3 负向臂（不许把上限拆掉）：同一 `ceilingMs: 300`，transport 只发 `agent_thought_chunk`、一个 `tool_call` 都不发 ⇒ 仍在 `elapsedMs >= 300` 处以 `details.mode: 'ceiling'` reject，且 `details.progressCount === 0`。
- [ ] AC4 错误体扩读：被切时 `details` 同时含 `mode / elapsedMs / lastUpdateAgoMs / inFlightToolCalls / ceilingMs / progressCount / lastProgressAgoMs` 七个键，AC1 与 AC3 两臂各打印一次，键名与读数逐字相符。
- [ ] AC5 既有契约不红：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` 退出 0（该文件钉住三种 instrument 的错误体与 idle/ceiling 计时算术，改臂时必须仍绿）。
- [ ] AC6 静态门：`npm run typecheck` 退出 0；改动文件 `npx oxlint --config .oxlintrc.json <改动文件>` 0 告警；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` 6 条仍绿（新模块本身留在这条 ratchet 的 800 行内）。

## DoD

真落地判据（不是「测试存在」）：用**产品**的 `shouldCease` 对**真实** 1921 步时序重放——把该回合 `created_at` 的差值序列按 50 ms 粒度展成「帧时刻」，工具调用时刻取每个 `PLANNER_RESPONSE` 的 `tool_calls` 落点——给出两个读数并贴进 Evidence：① 旧规则（墙钟）在 +7 200 s 处判切，切在第 N 步；② 新规则在同一点判不切，直到最后一个 step 之后 `idleMs` 的静默才判切，切在第 M 步（M > N）。临时探针用完即删，`git diff` 只含 `agy-acp-connection.ts`、`agy-acp-ceiling-policy.ts`（新）、`agy-acp-client.ts`、`agy-acp-ceiling-progress.test.ts`（新）、本任务文件。

## Touches

- tasks/gap-agy-acp-ceiling-bounds-wall-clock-not-progress.md (self-touch)
- server/modules/providers/list/agy/acp/agy-acp-ceiling-policy.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-connection.ts
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/tests/agy-acp-ceiling-progress.test.ts (new)

## Notes

不把「上限」删掉，也不靠调大常量：AC3 就是那条「空转回合仍要被切」的负向臂。

另有一条相邻但不同的机制不做进本条：`run_command` 这类 agy 工具名在 `src/modules/chat-tool-configs/configs/toolConfigs.ts` 里没有条目，因而落到 `Default` 分支把 `toolInput` 整段 `JSON.stringify` 当成 body——那是渲染层的事，本条只碰 ACP 的计时与错误体。
