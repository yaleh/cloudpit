---
id: dsh-progress-aware-prompt-ceiling
title: DSH ACP session/prompt 改为按进展计量，不再用 120s 墙钟误杀长回合
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

现场：2026-12-12 12:25 用户发出 DSH prompt，12:27 UI 报 `DSH ACP session/prompt timed out after 120000ms`；但 DSH journal（`adcb866f…`）显示同一轮在 12:29 以 `turn/end completed` 结束，**整轮 242 秒**，期间约 35 次工具调用（bash/read/subagent/`wait_agent 60s`/web_fetch/search）。

根因：`server/modules/providers/list/dsh/acp/host.ts:341` 把所有 ACP 请求统一设为 `DEFAULT_REQUEST_TIMEOUT_MS = 120_000`，而 `session/prompt` 的语义是整轮结束才回帧；`driver.ts:173` 的 `requestTimeoutMs` 生产未传且无 env 旋钮。codebuddy（`codebuddy-acp-transport.ts:39,179-233`）和 agy（`agy-acp-connection.ts:38-64,195-260`）已改为 progress-aware watchdog，DSH 是三个 learner 里唯一没迁移的。

## AC

- [x] `session/prompt` 使用 idle watchdog：每收到该会话的 `session/update` 续期；仅当静默超过 `DSH_ACP_PROMPT_IDLE_TIMEOUT_MS`（默认 120s）或无进展超过 ceiling（默认 10min）才判死。
- [x] 控制类请求（initialize/session/new/resume/close/set_config_option）保留固定短上限，不继承 prompt 的 idle 窗口。
- [x] 提供 env 旋钮，生产可配置；fake 测试用 100–300ms 短窗口驱动。
- [x] progress 臂：fake 每 200ms 发 update、总时长超过旧 120s 上限，断言回合不被杀、最终 end_turn、进程存活。
- [x] idle 臂：fake 静默超过 idle 上限，断言可见超时错误 + complete，进程存活，下一轮正常。
- [x] 负控制：删掉续期逻辑后 progress 臂必须红，恢复后全绿。

## DoD

真实 `dsh@0.2.2-rc.5` + 本地 litellm 端点 + 真实 app：发一条含多次工具调用、总时长 >120s 的 prompt，页面不得出现 120s 超时错误；再发一条静默超过 idle 上限的 prompt，页面出现带 code 的可见错误且 host pid 存活、下一轮正常。贴 WS 帧、server.log、ACP NDJSON 与截图到 Evidence。仅 fake 绿不算达成。

## Evidence

### 现场读数（用户报告 + journal）

- journal `adcb866f-93b1-422e-b72a-97e8201cb373/session.v4.jsonl`：turn 3 `turn/start`=2026-12-12T04:25:17.247Z，`turn/end completed`=04:29:19.395Z，**242.148s**；本轮 38 次 tool/call（bash 27、web_fetch 5、read 2、wait_agent 2、subagent 1、web_search 1）。旧 120s 墙钟在 04:27:17Z（= 用户看到的 12:27 本地时间）先报错，agent 又跑了 2 分钟。
- 根因行：`host.ts` 旧 `DEFAULT_REQUEST_TIMEOUT_MS = 120_000` 对 `session/prompt` 生效；`driver.ts` 的 `requestTimeoutMs` 无 env 旋钮。

### 实现与 fake 判据（69/69 DSH 判据绿，14/14 本文件）

`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-contract.test.ts …`（dsh-contract / resident-acp / read-facets / permission-bridge / frontend / settings / transcript-history）→ `tests 69 / pass 69 / fail 0`。新增判据驱动生产 `DshAcpHost` + `DshHostDriver`，对 scripted ACP child 用 300ms 短窗口：

- progress：`stream-for=1500 stream-every=200 progress-every=200`，idle=300ms / ceiling=700ms / 旧固定上限 600ms（120s 按 1:200 缩放）→ `elapsed=1500ms`、`end_turn`、`alive=true`；固定 600ms 计时器下本应被杀。
- idle：`DSH_ACP_PROMPT_IDLE_TIMEOUT_MS=300` 经生产 env 路径进入 host，静默回合在 `301ms` 以 `DSH_ACP_REQUEST_TIMEOUT` 失败、`details.mode='idle'`；driver 级断言 error 帧同 code + `complete.exitCode=1`，host 存活，下一轮 `end_turn`。
- ceiling：只有 `agent_message_chunk`（无完成 tool call）时在 `401ms` 以 `DSH_ACP_REQUEST_TIMEOUT`/`details.mode='ceiling'` 判死，`progressCount=0`。
- control：`session/set_config_option` 回复被 fake 拖到 1800ms，同时同会话每 80ms 有 update；控制请求仍在 `600ms` 以 `DSH_ACP_REQUEST_TIMEOUT` 失败（进度未续期固定上限）。
- 负控制：把 `observe()` 的 `lastUpdateAt` 刷新与 `armIdle()` 续期同时停掉后，progress 臂红（`DSH ACP session/prompt made no progress for 300ms (idle window)`，`lastUpdateAgoMs=301`）；恢复后全绿。
- 与 develop 上已落地的 cancel gate 的集成：prompt 超时沿用 `DSH_ACP_REQUEST_TIMEOUT`，driver 的超时分支因此会发 id-less `session/cancel` 并进入 cancelling gate；未显式配置 prompt idle 时 idle 窗口回落到 `requestTimeoutMs`，所以 sibling 的 1s 截止判据仍在 1s 触发（`dsh cancelling gate` 4 条判据全绿）。

### DoD（真实 dsh + 本地 litellm + 真实 app，隔离实例）

`dsh@0.2.2-rc.5`（npx 缓存解析）+ LiteLLM `http://127.0.0.1:26510/v1` model `v4.1flash` + 本 worktree 干净树构建（`health.buildSha=4facc02b20dd4b94785dda15665e304ae6803ff1` = 采集时 HEAD）。隔离 HOME/DB/端口，DSH profile 走产品自己的 `PUT /api/settings/dsh/profile`。`DSH_ACP_PROMPT_IDLE_TIMEOUT_MS=30000`。全部读数在 `docs/evidence/dsh-progress-aware-prompt-ceiling/`（`readings.json`、`ws-frames.jsonl`、`dsh-acp-journal.jsonl`、`server.log`、`probe.mjs`、3 张 PNG）。

1. **长回合不被 120s 误杀**：7 个独立 `sleep 20 && echo STEP_n` bash 调用 + 900 词流式长文，journal `turn 1` **214.4s completed**（18 次 tool/call）；页面 `wallMs=219894`，`errorFrames=0`，`oneHundredTwentySecondTimeoutFrames=0`，`PROGRESS_ad1f9202` 可见 → `01-progress-outlives-120s.png`。
2. **静默 idle 可见错误 + 进程存活 + 下一轮正常**：`sleep 45` 回合在 `elapsedMs=34578` 得到可见错误 `DSH ACP session/prompt made no progress for 30000ms (idle window)`，WS 帧 `kind:error, code:"DSH_ACP_REQUEST_TIMEOUT"`，紧随 `kind:complete, exitCode:1`；页面同时显示 code → `02-idle-error-visible.png`；driver 发 cancel 后 journal `turn 2` 32.0s `aborted(user)`；host pid `2932712` `processAlive=true`；下一轮 `NEXT_OK_ad1f9202` 在同一 pid 上成功（journal `turn 3` 1.7s completed；`errorFramesAdded=0`, `completeSuccessFrames=1`）→ `03-next-turn-after-idle.png`。
3. 产物：`dsh-acp-journal.jsonl` 为 DSH 自身 NDJSON（turn/start、tool/call、job/settled、turn/end），`ws-frames.jsonl` 为页面收到的全部 WS 帧。

## ADR-007 dark axis

- L_G server-import-cycle-budget: cycles=0, files=812, staticEdges=3255, unresolvedInternal=17/19, nonLiteralDynamic=2

## Touches

- tasks/dsh-progress-aware-prompt-ceiling.md
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/driver-contracts.ts
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/list/dsh/acp/prompt-watchdog.ts
- server/modules/providers/tests/dsh-contract.test.ts
- docs/evidence/dsh-progress-aware-prompt-ceiling/probe.mjs
- docs/evidence/dsh-progress-aware-prompt-ceiling/readings.json
- docs/evidence/dsh-progress-aware-prompt-ceiling/ws-frames.jsonl
- docs/evidence/dsh-progress-aware-prompt-ceiling/dsh-acp-journal.jsonl
- docs/evidence/dsh-progress-aware-prompt-ceiling/server.log
- docs/evidence/dsh-progress-aware-prompt-ceiling/01-progress-outlives-120s.png
- docs/evidence/dsh-progress-aware-prompt-ceiling/02-idle-error-visible.png
- docs/evidence/dsh-progress-aware-prompt-ceiling/03-next-turn-after-idle.png

## Blocker

**2026-12-12T06:07:04.688Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 a64b05b9 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：fa2a157a-5a28-423a-81e8-fc9e0430040f
