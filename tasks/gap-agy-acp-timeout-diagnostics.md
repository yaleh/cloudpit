---
id: gap-agy-acp-timeout-diagnostics
title: agy ACP prompt 超时的错误体带
  mode/elapsedMs/lastUpdateAgoMs/inFlightToolCalls：固定窗口、空闲看门狗、绝对上限三者可区分，且能看出切断时在飞的工具数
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

现状（立案时实读源码，2026-12-09）。三条超时路径共用同一个构造函数 `agyAcpTimeoutError(method, window)`（`server/modules/providers/list/agy/acp/agy-acp-connection.ts:504`）：它只拼一句 `agy ACP did not answer <method> within <window>`，带上 `code: AGY_ACP_REQUEST_TIMEOUT` 与 `statusCode: 504`，`details` 留空。`window` 是三段人话之一——`600000ms`（固定窗口）、`the 7200000ms ceiling`（绝对上限）、`the 120000ms idle window`（空闲看门狗）；但下游只取 `error.message`：`server/modules/providers/list/agy/host/agy-host-driver.provider.ts:586` 的 catch 把错误拍平成 `error.message` 字符串，再塞进 `kind: error` 帧。于是三种 instrument 在 UI 与日志里**长得一样**，`AppError` 上早已存在的 `details` 字段（`server/shared/utils/core.ts:92`）一路被丢掉。

代价是实测的。本会话（2026-12-08 至 2026-12-09）的 transcript 里 `agy ACP did not answer session/prompt within 600000ms` 出现 **110 次**（`grep -o` 计数、去重前），而 `server.log` 里 `AGY_ACP_REQUEST_TIMEOUT` **0 次**、环境中没有 `AGY_ACP_PROMPT_TIMEOUT_MS`。要判断「这次是固定窗口还是看门狗」只能回头读 `~/.gemini/antigravity-cli/log/acp-server-*.log`，量 `session/prompt` 与 `session/cancel` 的整数差（6 处：`600.000 / 600.001 / 600.001 / 600.000 / 600.001 / 600.001` 秒）。这是一整轮日志考古，只为了回答一个错误体本该自带的字段。

更要紧的是 **在飞工具数** 这个读数缺失。被切断的回合里相邻 step 的最大间隔只有 13–64 s（重启后那一回合 49 s），也就是说 agent **一直在动**；但错误体无法表达「此刻有 N 个 tool_call 未完成」。这一条事实本可以立刻把「静默死亡」与「活着被砍」分开，而当时只能靠人工比对日志。

修法。让 `AppError.details` 承载结构化读数 `{mode, elapsedMs, lastUpdateAgoMs, inFlightToolCalls, idleMs, ceilingMs}`；连接层在收 `session/update` 时按 `toolCallId` 与 `status`（非 `completed` / `failed` 即视为在飞）维护在飞集合，构造超时错误时把计数写进 `details`；host driver 转发错误时保留 `code` / `statusCode` / `details`，不要只留 `message`。三条超时路线各自给出自己的 `mode` 值与它对应的窗口读数。

去重读数（立案时）：全库 `grep -l AGY_ACP_REQUEST_TIMEOUT tasks/*.md` → **0**；open（todo/ready）任务里 `AGY_ACP` → **0**；`agy.*acp` 与 `acp.*agy` 交集 → **0**。机制是「错误体丢字段」，不是「超时窗口太长」——后者已由 `e72cce953` 落地，判据文件也不同。合并候选检查：无 open 任务的 Touches 命中下列文件，判 **separate**。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` 退出 **0**，且新增三条臂分别断言三种 mode 的错误体字段，读数逐字匹配。
- [ ] 空闲看门狗臂：`details.mode` 为 `idle`、`details.lastUpdateAgoMs` ≥ 配置的 idle 窗口、`details.idleMs` 等于该窗口值（把三个读数打印出来）。
- [ ] 绝对上限臂：`details.mode` 为 `ceiling`、`details.elapsedMs` ≥ 配置的 ceiling、`details.ceilingMs` 等于该值。
- [ ] 固定窗口臂：显式 `timeoutMs` 触发的错误体 `details.mode` 为 `fixed`，`details.elapsedMs` 落在 `timeoutMs` 附近。
- [ ] `details.inFlightToolCalls` 是数值：先推 N 个 `sessionUpdate: tool_call` 且不补 `completed`，超时后读数为 N；全部补 `completed` 之后再超时，读数为 0。
- [ ] host driver 不再拍平：同一次运行里 `kind: error` 帧携带 `code` / `statusCode` / `details` 三字段，而不是只有 `content` 一句人话。
- [ ] 不回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-thinking-block.test.ts` 退出 **0**；`npm run typecheck` 退出 **0**。

## DoD

真实运行的 server 上人为触发一次空闲超时：把 `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS` 调到几秒，开一个会挂起的回合，在 UI 的 error 行与 `server.log` 里读到带 `mode` / `elapsedMs` / `lastUpdateAgoMs` / `inFlightToolCalls` 的完整错误体，把两处原文贴进 Evidence；再把 `AGY_ACP_PROMPT_CEILING_MS` 调到略大于 idle，确认同一处读数的 `mode` 变为 `ceiling`。只交单测不算完成。

## Touches

- `server/modules/providers/list/agy/acp/agy-acp-connection.ts` （超时错误构造带 `details`；按 `tool_call` / `tool_call_update` 的 `status` 维护在飞集合；三条路线各自标 `mode`）
- `server/modules/providers/list/agy/acp/agy-acp-client.ts` （watchdog 入参透传 `idleMs` / `ceilingMs` 到错误体，便于断言等于配置值）
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts` （第 586 行起的 catch 不再只取 `message`：把 `code` / `statusCode` / `details` 带进 `kind: error` 帧与 `settleAgyTurn` 的 error 字段）
- `server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` （新增三种 mode 的字段臂与在飞计数臂）
- `tasks/gap-agy-acp-timeout-diagnostics.md` （自触）