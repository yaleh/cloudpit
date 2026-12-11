---
id: codebuddy-resident-feature-measurement
title: codebuddy resident feature 实测与对齐 claude/codex：unattendedTurns /
  addressable / inputWhileBusy / cancelQueuedInput / backgroundTasks /
  stopTask（后端）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

本任务只改 `server/` 下后端代码与后端判据，遵循 `.agents/skills/backend-module-standards`（模块归属 `server/modules/providers/list/codebuddy/` 与 `services/`、跨模块只经 `index.ts`、共享类型/接口落 `server/shared/`、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 外新增 provider-id 分支、新 provider 差异以 `IProvider*` capability facet 或策略对象表达）。无前端改动，若能力表变化引起 UI 差异另案。

### 现场读数

- `server/modules/providers/services/provider-capabilities.service.ts:377-391`：codebuddy 的 `residentFeatures` 只有 `interruptKeepsProcess:true` 与 `liveReconfigure:['model','permissionMode']`；`unattendedTurns`、`addressable`、`inputWhileBusy`、`cancelQueuedInput`、`backgroundTasks`、`authoritativeLeases`、`remoteControl` 全是 `false`（注释逐字写 `unmeasured ⇒ false`），`inputWhileBusy:false` 另有 §2.9「两个并发 prompt 只答一个」的实测依据。
- 对照 claude（`:134-218`）的 `residentFeatures`：`unattendedTurns:true`（E1/E3）、`addressable:true`（E6）、`inputWhileBusy:true`（E2）、`cancelQueuedInput:true`（E9/E10）、`stopTask:true`（2026-10-04 实机测量）；codex（`:237-309`）前四项也均为 measured `true`，且每个动词都注明实验编号与「未测即 false」的纪律（`tmp/codex-appserver-exp-NuPHhk/REPORT.md` E1–E8、`docs/proposals/claude-resident-sessions.md` 阶段 0 结论）。
- `codebuddy-request-ceiling-and-busy`（done）已把 `CODEBUDDY_ACP_BUSY` 显式化为前端可读状态，并确认并发 prompt 被拒绝；`codebuddy-provider-m2-resident-acp`（done）测了 cancel 保进程、`session/load` 回放；proposal §7.3 允许未来加 `per-run`，但 `lifecycleModes:['resident']` 目前是唯一已测模式。

### 实现边界

1. 照 claude E1–E10 / codex E1–E8 的模板，对 `codebuddy --acp` 2.190.0 逐项设计可复跑探针并落判据：`unattendedTurns`（一轮正常结束后下一轮无需客户端动作）、`addressable`（`session/load`/`resume` 同一 ACP session id 跨轮/跨进程）、`cancelQueuedInput`、`backgroundTasks`、`stopTask`、`remoteControl`。每个动词必须给出**实机读数**（ACP 双向帧 / CLI 日志 / pid），不得凭目录或元数据翻 true。
2. 只有 measured 的项写进 `PROVIDER_CAPABILITIES.codebuddy.residentFeatures` 并注明实验编号/日期；未测项保持 `false`，在 Evidence 里逐条列 not-evaluated，不冒充已支持。
3. 对 measured=true 的动词，在 `CodebuddyHostDriver`（或其具名 sibling + factory 注入 seam）实现 `IProviderHostDriver` 对应动词；能力经 capability facet 暴露，不在 `providers/list/` 外按 provider-id 分支。
4. 若实现跨过约 260 行棘轮，按关注点拆 sibling 文件并由 `create<Feature>*(deps)` 工厂组合；共享定义进 `server/shared/`，不建模块本地 `types.ts`/`utils.ts`。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m2-resident-acp`（done）不同：M2 建 resident 多轮/cancel/回放边界与 fake -fixture；本条是 E 系列实机动词测量与能力矩阵兑现，不是重做 driver。
- 与 `codebuddy-request-ceiling-and-busy`（done）不同：那条做 progress-aware ceiling 与 busy 显式化；`inputWhileBusy` 已由其实测为 false，本条不推翻，只把其余动词补齐。
- 与 claude/codex 的 `residentFeatures` 测量任务同机制不同 provider，且本条只动 codebuddy 行与 driver。
- 与 `gap-ac390-resident-reconcile-observability`（ready）不同：那条管对账/幽灵 run。
- 机制 grep：按 `residentFeatures` + codebuddy 实机测量 / E 编号在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] 新增精确判据文件（如 `server/modules/providers/tests/codebuddy-resident-features.test.ts`）exit 0：每个候选动词一个 arm，用真实 `codebuddy --acp`（或仓库既有 fake-ACP rig + 明确标注的实机 opt-in 臂）读出动词结果；arm 必须打印/断言 ACP 帧、pid 或 CLI 日志行之一，不得只断言常量。
- [x] `providerCapabilitiesService.getProviderCapabilities('codebuddy').residentFeatures` 的每一项都与判据读数逐字对应：measured=true 的项注明实验编号，未测项保持 false 且 Evidence 有 not-evaluated 清单；把任一未测项改成 true 而无对应读数时测试红。
- [x] 动词实现臂：对至少一个 measured=true 的动词，断言 driver 的对应方法真的向 ACP 发出该动词并产生可观测结果（对照 claude `Query.stopTask` / codex `thread/queue/delete` 的读数形状）；无动词被测为 true 时此项写明「本轮无新增动词」且不得造假。
- [x] 回归：`codebuddy-resident-acp.test.ts`、`codebuddy-resident-selection.test.ts`、`codebuddy-request-ceiling` 相关判据、`codex-resident-capabilities.test.ts`、`claude-resident-permissions.test.ts` 全绿；`npm run typecheck` exit 0。
- [x] 静态门：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts` 全绿；无新 provider-id 分支；oversize 基线无 RECORDED CHANGE 不得上调。
- [x] 负控制：临时把某个 `false` 项改成 `true`，能力矩阵臂必须红；恢复后全绿并记录变异 diff。

## DoD

真实 codebuddy 2.190.0（本机已登录、凭据复制进隔离 HOME，不改本机配置）上跑完探针，贴出每个动词的原始 ACP 帧/CLI 日志行与 pid 读数，以及最终 `residentFeatures` 差异表（哪些从 false 变 true、哪些仍 not-evaluated）。若有动词被实现，在真实 app 的 resident 会话上从控制面调用一次并给出页面/日志读数。遵守 backend-module-standards 的「Verify the result」九条；仅 fake 绿不算完成。

## Touches

- tasks/codebuddy-resident-feature-measurement.md (self)
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts (或具名 sibling)
- server/shared/types/interfaces.ts (仅当新增 capability facet)
- server/modules/providers/tests/codebuddy-resident-features.test.ts (new，或既有精确文件)
- server/modules/providers/tests/codebuddy-frontend.test.ts (兄弟快照：addressable/stopTask 两行)
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs (若 fake 臂需要)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)

## Evidence

### 实机环境与判据

- CLI: 真实 `codebuddy 2.190.0`（`/data/home/yale/.nvm/versions/node/v24.21.0/bin/codebuddy`）。
- 隔离 HOME：每次运行在 `mkdtemp` 的临时 HOME 中，仅复制 `~/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`（0600）；未写 `~/.codebuddy/settings.json` 或真实 profile。
- 判据：`server/modules/providers/tests/codebuddy-resident-features.test.ts`。默认臂用仓库 fake rig；实机臂 (f) 用 `CODEBUDDY_RESIDENT_FEATURES_REAL=1` 打开，且要求 PATH 上的 `codebuddy --version` 恰为 2.190.0 与未过期凭据，否则显式 skip（`not-evaluated (待外部): ...`）。实机运行结果：6 tests / 6 pass / 0 fail（含实机臂，44.8 s）。实机臂 pids：A=503140，B=508586。

### CB-E1 unattendedTurns = false（not evaluated）

一轮正常结束后，无任何客户端动作的 6 s 空闲窗口内进程未发任何 frame；协议也没有 cron/wakeup 触发面。未观察到自发起轮，按纪律记 false 并列入 not-evaluated。

```
[17:58:16.686] A pid=143559 <- {"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn","userMessageId":"01a26641-6e5b-7b72-8d60-ad0bca12a6d3",...}}
[17:58:22.692] CB-E1-idle-window pid=143559 seconds=6 framesWithMethod=0 sessionUpdateFrames=0
```

### CB-E2 addressable = true

进程 A 建立 ACP session 并跑一轮写下 nonce；同 HOME 的进程 B 用**同一 session id** 发 `session/load`，回放历史帧并携带该 nonce；`session/resume` 仍指向同一会话。两次运行分别为 10 / 9 个 `session/update` 回放帧。

```
[17:58:13.261] A pid=143559 -> {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":".../out1/work","mcpServers":[]}}
[17:58:13.798] A pid=143559 <- {"jsonrpc":"2.0","id":2,"result":{"sessionId":"01a26641-6c3b-7ae3-80ad-c15654cd2a9e","models":{...},"modes":{...},"configOptions":[...]}}
[17:58:22.693] B pid=154281 started
[17:58:24.444] B pid=154281 -> {"jsonrpc":"2.0","id":6,"method":"session/load","params":{"sessionId":"01a26641-6c3b-7ae3-80ad-c15654cd2a9e","cwd":".../out1/work","mcpServers":[]}}
[17:58:24.559] B pid=154281 <- {"jsonrpc":"2.0","id":6,"result":{"models":{...},"modes":{...},"configOptions":[...],"multitaskOn":false}}
[17:58:24.5xx] B pid=154281 <- {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"01a26641-6c3b-7ae3-80ad-c15654cd2a9e","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"CB_E2_TURN1_TOKEN"},"_meta":{...}}}}   ← 回放携带 turn 1 nonce
18:02:36.231 CB-E2-resume {"models":{...},"modes":{"currentModeId":"fullAccess"},"configOptions":[...]}   ← session/resume 保留同一会话
判据实机臂复跑: E2 load pid=508586 requested=01a26649-7694-7cad-8dee-e077934e77c4 replayFrames=9 namesSameId=true carriesTurn1Token=true
```

### CB-E3 inputWhileBusy = false

第一个 prompt 在飞行中（Bash `sleep 6` 执行中）时直接发第二个 `session/prompt`：服务器立即回 `end_turn` 且**没有 userMessageId**、没有为该内容产生任何 assistant turn；其内容只会在第一轮空闲后才开始。产品 driver 更前置地以 `CODEBUDDY_ACP_BUSY` 拒绝第二次发送，且 fake 从未收到第二个 prompt。另测到 `session/steer`（向运行中的轮注入内容）存在并返回 `{steered:true}`，但它是另一个动词、app 未承载，因此不改变本项读数。

```
[17:58:26.060] B pid=154281 -> {"jsonrpc":"2.0","id":7,"method":"session/prompt",...}   (sleep 6 在飞行)
[17:58:27.261] B pid=154281 -> {"jsonrpc":"2.0","id":8,"method":"session/prompt",...}   (第二个 prompt)
[17:58:27.271] B pid=154281 <- {"jsonrpc":"2.0","id":8,"result":{"stopReason":"end_turn","_meta":{"codebuddy.ai/outcome":"SUCCESS"}}}   (无 userMessageId)
[17:58:35.102] B pid=154281 <- {"jsonrpc":"2.0","id":7,"result":{"stopReason":"end_turn","userMessageId":"01a26641-9e2c-76b0-8764-b261ba350c37",...}}
18:02:36.215 CB-E3-steer {"steered":true,"ownerRequestId":"01a26645659a7f608301f97b31c66f90"}
判据 driver 臂: second run rejects CODEBUDDY_ACP_BUSY; "CB_SECOND" 写入 ACP 的次数 = 0
```

### CB-E4 cancelQueuedInput = false

`--acp` 端点没有队列面：读队列、入队、移除全部 method-not-found。

```
-> {"jsonrpc":"2.0","id":9,"method":"session/get_message_queue",...}
<- {"jsonrpc":"2.0","id":9,"error":{"code":-32601,"message":"\"Method not found\": session/get_message_queue","data":{"method":"session/get_message_queue"}}}
-> session/enqueue_message    <- {"code":-32601,"message":"\"Method not found\": session/enqueue_message"}
-> session/remove_queue_item  <- {"code":-32601,"message":"\"Method not found\": session/remove_queue_item"}
```

### CB-E5 backgroundTasks = false

没有把运行中工具提升为后台任务的动词。`session/set_multitask` 只切换一个配置项（`{ok:true,on:true}`），不提升任何运行中的工具。

```
-> session/background_task   <- {"code":-32601,"message":"\"Method not found\": session/background_task"}
-> session/tasks/background  <- {"code":-32601,"message":"\"Method not found\": session/tasks/background"}
-> {"jsonrpc":"2.0","id":..,"method":"session/set_multitask","params":{"sessionId":"...","multitask":true}}
<- {"ok":true,"on":true,"already":false,"message":"Multitask on. Current mode is unchanged. Run /multitask again to leave."}
tasks/list / tasks/get / tasks/result / tasks/cancel 也均 -32601（MCP task 面不在 --acp 端点）
```

### CB-E6 stopTask = false

没有常驻任务账本/停止动词。

```
-> session/stop_task    <- {"code":-32601,"message":"\"Method not found\": session/stop_task"}
-> session/task/cancel  <- {"code":-32601,"message":"\"Method not found\": session/task/cancel"}
-> session/background   <- {"code":-32601,"message":"\"Method not found\": session/background"}
```

### CB-E7 remoteControl = false

ACP 是 stdio loopback，没有远程桥/attach 面。

```
-> session/remote_control <- {"code":-32601,"message":"\"Method not found\": session/remote_control"}
-> session/attach         <- {"code":-32601,"message":"\"Method not found\": session/attach"}
```

### residentFeatures 差异表

| field | before | after | reading |
| --- | --- | --- | --- |
| interruptKeepsProcess | true | true | M2 §2.8（不变） |
| liveReconfigure | ['model','permissionMode'] | 同左 | M2/M3（不变） |
| unattendedTurns | false | false | CB-E1：未观察到自发起轮，not-evaluated |
| addressable | false | **true** | CB-E2：跨进程 session/load 回放同一会话 |
| inputWhileBusy | false | false | CB-E3：并发第二个 prompt 不被服务 |
| cancelQueuedInput | false | false | CB-E4：--acp 无队列动词 |
| backgroundTasks | false | false | CB-E5：无提升动词；multitask 只是配置 |
| authoritativeLeases | false | false | 未测：无 CLI liveness 事件 |
| stopTask | 未声明 | false（显式） | CB-E6：-32601 |
| remoteControl | false | false | CB-E7：无远程桥 |

### not-evaluated 清单

- `unattendedTurns`（CB-E1）：没有观察到自发起轮；该能力未取得正读数，保持 false。
- `authoritativeLeases`：未测到 CLI 自己的 lease/liveness 事件，保持 false。

### 本轮新增动词

本轮**无新增 driver 动词**。唯一 measured=true 的 `addressable` 由既有 `CodebuddyHostDriver.ensureProviderSession` 的 `session/load` 路径承载：判据臂 (b) 断言 driver 真的以恢复的 id 发出 `session/load`（`sessionId=restored-codebuddy-conversation`）并读到回放（`replayItems=2 messages=2 spawns=1`），非常量翻转。

### 回归 / 静态门 / 类型检查

- 兄弟判据（38 tests）：`codebuddy-resident-acp`、`codebuddy-resident-selection`、`codebuddy-request-ceiling`、`codebuddy-frontend`、`codebuddy-capability-measurements`、`codex-resident-capabilities`、`claude-resident-permissions` —— 38 pass / 0 fail。
- 附加 codebuddy 消费方（provider-capabilities-cancel-queued、model-catalog、token-usage、edit-rewind、read-facets、real-app-acceptance）：34 pass / 2 fail；两个失败均为 `codebuddy-real-app-acceptance` 的负载假红：6 文件并发时臂 (b) 5.0 s 超时，单独复跑 6.9 s / 7.2 s 绿，臂 (c) 同轮恢复绿（记录为负载 flake，不是本任务引入）。
- 静态门：`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` 20 pass / 0 fail；无新 provider-id 分支；oversize 基线未改（service 703→约 731 行，仍 <800；`codebuddy-host-driver.ts` 未改）。
- `npm run typecheck` exit 0。

### 负控制（AC6 实变异）

变异 diff（临时写入后已恢复）：

```
-      cancelQueuedInput: false, // CB-E4: no queue exists
+      cancelQueuedInput: true, // CB-E4: no queue exists
```

变异后判据红（同一 reading 逐字出现）：

```
✖ (a) codebuddy residentFeatures equals the CB-E1..E7 measurement ledger
  AssertionError: residentFeatures.cancelQueuedInput must equal the CB-E4 reading: session/get_message_queue, session/enqueue_message and session/remove_queue_item answer -32601 on --acp: no queue exists to withdraw from
✖ (d) cancelQueuedInput/backgroundTasks/stopTask/remoteControl are not carried
✖ (e) claiming an unmeasured capability turns the matrix reading red
```

恢复后：5 pass / 0 fail / 1 skipped（skip 为默认关闭的实机 opt-in 臂）。判据臂 (e) 还把“复制 service 并翻转一个 false 为 true ⇒ 同一断言必红”固化为常驻负控制。

### ADR-007

该轴仍暗,理由:本任务只改 provider 能力表与后端判据，未在本里程碑采集架构/依赖轴的新 L_D/L_G 读数，故不声称该轴已测。
