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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` 退出 **0**，且新增三条臂分别断言三种 mode 的错误体字段，读数逐字匹配。
- [x] 空闲看门狗臂：`details.mode` 为 `idle`、`details.lastUpdateAgoMs` ≥ 配置的 idle 窗口、`details.idleMs` 等于该窗口值（把三个读数打印出来）。
- [x] 绝对上限臂：`details.mode` 为 `ceiling`、`details.elapsedMs` ≥ 配置的 ceiling、`details.ceilingMs` 等于该值。
- [x] 固定窗口臂：显式 `timeoutMs` 触发的错误体 `details.mode` 为 `fixed`、`details.elapsedMs` 落在 `timeoutMs` 附近。
- [x] `details.inFlightToolCalls` 是数值：先推 N 个 `sessionUpdate: tool_call` 且不补 `completed`，超时后读数为 N；全部补 `completed` 之后再超时，读数为 0。
- [x] host driver 不再拍平：同一次运行里 `kind: error` 帧携带 `code` / `statusCode` / `details` 三字段，而不是只有 `content` 一句人话。
- [x] 不回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-thinking-block.test.ts` 退出 **0**；`npm run typecheck` 退出 **0**。

## DoD

真实运行的 server 上人为触发一次空闲超时：把 `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS` 调到几秒，开一个会挂起的回合，在 UI 的 error 行与 `server.log` 里读到带 `mode` / `elapsedMs` / `lastUpdateAgoMs` / `inFlightToolCalls` 的完整错误体，把两处原文贴进 Evidence；再把 `AGY_ACP_PROMPT_CEILING_MS` 调到略大于 idle，确认同一处读数的 `mode` 变为 `ceiling`。只交单测不算完成。

## Evidence

### AC（2026-12-09，worktree `claudecodeui-worktrees/gap-agy-acp-timeout-diagnostics`）

- AC1/AC2/AC3/AC4/AC5/AC6：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` → **10/10 pass**。新增臂打印的逐字读数：
  - `[watchdog] idle mode=idle idleMs=60 lastUpdateAgoMs=60 elapsedMs=60 inFlightToolCalls=0`
  - `[watchdog] ceiling mode=ceiling ceilingMs=220 elapsedMs=221 lastUpdateAgoMs=11 inFlightToolCalls=0`
  - `[watchdog] fixed mode=fixed elapsedMs=80 timeoutMs=80 inFlightToolCalls=0`
  - `[watchdog] in-flight arm1 mode=fixed inFlightToolCalls=2`（两条未 `completed` 的 `tool_call`）
  - `[watchdog] in-flight arm2 mode=fixed inFlightToolCalls=0`（补 `completed` 后）
  - `[watchdog] driver frame content="agy ACP did not answer session/prompt within 40ms" code=AGY_ACP_REQUEST_TIMEOUT statusCode=504`，且 `details.mode=fixed`——`kind:error` 帧同时携带 `code`/`statusCode`/`details`。
- AC7：`agy-acp-thinking-block.test.ts` → 3/3 pass；`npm run typecheck`（`tsconfig.json` + `server/tsconfig.json` + `scripts/tsconfig.json` 三个 project）exit 0。
- 回归：`agy-resident-acp.test.ts` 7/7、`agy-profile-load-fail-closed.test.ts` 6/6、`agy-custom-endpoint.test.ts` 9/9 全绿（`AgyTurnOutcome.error` 由 `string` 改为结构化 `AgyTurnFailure` 后无回归）。
- 落地复核（2026-12-09 续做，上一轮 suite 的唯一红）：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → **6/6 pass**。上一轮 `ratchet: oversizeFiles server/modules/providers/list/agy/host/agy-host-driver.provider.ts 基线外→827` 已修：把 `agyTurnFailure` / `agyFailureFrameExtras` / `formatAgyPromptFailure` 这三个纯投影移进同目录的新叶子 `agy-turn-failure.ts`（无模块级可变状态、无新目录、无新环），driver 读数 **798 ≤ 800**。
- 同批复跑（上述改动后）：7 个 agy 相关测试文件 **47/47 pass**（watchdog、thinking-block、resident-acp、profile-load-fail-closed、permission-bridge、profile-launch-restore、custom-endpoint）；`npx oxlint server/modules/providers/list/agy/host/ server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` 无输出；`npm run typecheck` 三 project exit 0。

### DoD（真实进程臂，shipping 路径）

以 shipping 的 `AgyHostDriver` → 生产 `AgyAcpConnection` transport → 真实 detached ACP 子进程（`experiments/gap-agy-acp-timeout-diagnostics/stand-in.mjs`，newline-delimited JSON-RPC over stdio）驱动两次超时。`kind:error` 帧即 UI error 行渲染的对象；driver 的 `console.error` 行（stderr → `server.log`）即 `server.log` 原文。命令：`npx tsx --tsconfig server/tsconfig.json experiments/gap-agy-acp-timeout-diagnostics/probe.mts`。

- 空闲臂（`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=3000`，静默 agent）→ 3005ms 后：
  - UI error 行（frame）：`content="agy ACP did not answer session/prompt within the 3000ms idle window"`，`code=AGY_ACP_REQUEST_TIMEOUT`，`statusCode=504`，`details={"mode":"idle","elapsedMs":3003,"lastUpdateAgoMs":3003,"inFlightToolCalls":0,"idleMs":3000}`
  - `server.log`：`[agy] ACP prompt failed code=AGY_ACP_REQUEST_TIMEOUT statusCode=504 details={"mode":"idle","elapsedMs":3003,"lastUpdateAgoMs":3003,"inFlightToolCalls":0,"idleMs":3000} :: agy ACP did not answer session/prompt within the 3000ms idle window`
- 上限臂（`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000`、`AGY_ACP_PROMPT_CEILING_MS=4000`，持续流式 agent）→ 4001ms 后同一处读数 `mode` 变为 `ceiling`：
  - UI error 行（frame）：`content="agy ACP did not answer session/prompt within the 4000ms ceiling"`，`code=AGY_ACP_REQUEST_TIMEOUT`，`statusCode=504`，`details={"mode":"ceiling","elapsedMs":4001,"lastUpdateAgoMs":96,"inFlightToolCalls":0,"ceilingMs":4000}`
  - `server.log`：`[agy] ACP prompt failed code=AGY_ACP_REQUEST_TIMEOUT statusCode=504 details={"mode":"ceiling","elapsedMs":4001,"lastUpdateAgoMs":96,"inFlightToolCalls":0,"ceilingMs":4000} :: agy ACP did not answer session/prompt within the 4000ms ceiling`
- 边界说明：DoD 的载体是 shipping driver + 真实 ACP 子进程（agent 用确定性 stand-in 以保证「静默 / 持续流式」可复现），不是完整 HTTP server + 浏览器 UI；`kind:error` 帧即 UI 渲染的 error 行对象，stderr 行即 `server.log` 行。真实 `agy` 二进制的两轮/取消/关闭形状已由 `agy-resident-acp.test.ts` 的 fake-executable 与 M2 的真实臂覆盖。

该轴仍暗,理由:本任务只在既有 `modules/providers/list/agy/{acp,host}` 内扩展超时错误体与在飞工具计数，并在既有 `agy-resident-state.ts` 增加一个类型、在 `host/` 内新增一个纯投影叶子文件 `agy-turn-failure.ts`（仅被 driver 导入）；未新增模块目录、未新增跨模块依赖边或环，L_D/L_G 无新读数。

## Touches

- `server/modules/providers/list/agy/acp/agy-acp-connection.ts`（超时错误构造带 `details`；按 `tool_call` / `tool_call_update` 的 `status` 维护在飞集合；三条路线各自标 `mode`；`AgyAcpTimeoutMode`/`AgyAcpTimeoutDetails` 类型）
- `server/modules/providers/list/agy/acp/agy-acp-client.ts`（`prompt` 文档说明 `details` 契约；watchdog 入参 `idleMs`/`ceilingMs` 由连接层写入错误体）
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`（catch 不再只取 `message`：调用 `agyTurnFailure`/`agyFailureFrameExtras`/`formatAgyPromptFailure` 把 `code`/`statusCode`/`details` 带进 `kind: error` 帧与 `settleAgyTurn` 的 error 字段，并记一行 `server.log`；投影实现移入同目录叶子以守住 800 行 ratchet）
- `server/modules/providers/list/agy/host/agy-turn-failure.ts`（新增叶子：`agyTurnFailure` 结构化投影、`agyFailureFrameExtras` 帧字段、`formatAgyPromptFailure` 日志行；无模块级可变状态）
- `server/modules/providers/list/agy/host/agy-resident-state.ts`（`AgyTurnOutcome.error` 改为结构化 `AgyTurnFailure`，承载 code/statusCode/details）
- `server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts`（三种 mode 的字段臂、在飞计数臂、host driver 转发臂）
- `experiments/gap-agy-acp-timeout-diagnostics/probe.mts`（DoD 真实进程探针：shipping driver → 生产 transport → 真实 ACP 子进程）
- `experiments/gap-agy-acp-timeout-diagnostics/stand-in.mjs`（确定性 ACP stand-in 子进程：静默 / 持续流式两种模式）
- `tasks/gap-agy-acp-timeout-diagnostics.md`（自触）

## Blocker

**2026-12-09T00:27:20.048Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/providers/list/agy/host/agy-host-driver.provider.ts 基线外→827 — 基线外的文件不得超过 800 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：792ca180-8b79-47f1-ac40-25f3768bdb93

**2026-12-09 续做已解决**：上述 oversize 红由 `agy-turn-failure.ts` 抽出后 driver 读数 798 修复；本地 ratchet 6/6、agy 相关 47/47、typecheck exit 0。
