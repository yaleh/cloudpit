---
id: dsh-long-turn-acceptance
title: DSH 真实长回合验收：>120s 有进展不被杀、静默被杀、下一轮正常
status: ready
labels:
  - gap
  - acceptance
  - dsh
parent: null
children: []
extra: {}
goal_ac: ""
---
## Proposal

现有 DSH 验收（AC-493~499）把真实 `session/prompt`、并发 busy、跨重启、权限弹出列为 not-evaluated 或用短回合覆盖，没有一条覆盖「>120s 且带工具调用」的真实长回合——正是 12:25 事故的场景。codebuddy 已有等价 DoD（`tasks/codebuddy-request-ceiling-and-busy.md` Evidence：wallMs=105225、updateFrames=724、idle 可见错误、进程存活）。

依赖的 `dsh-progress-aware-prompt-ceiling`（idle watchdog + no-progress ceiling）在本次派发时是 `exited-not-landed`（fan-in 被无关的 claude-name 判据 flake 挡住），本任务因此携带该落地（`prompt-watchdog.ts` + host/driver 接线 + `dsh-contract.test.ts` 的 host 级判据），并在其上补 driver 级 fake 臂与真实 app 证据。

## AC

- [x] 以 `codebuddy-request-ceiling.test.ts` 为模板给 DSH 补 driver 级 fake 臂：progress 永生、idle 超时、控制请求短上限、busy、abort、负控制。五臂在 `dsh-real-app-acceptance.test.ts` §e 全绿；`DshPromptWatchdog.observe` 的续期停掉后 progress 臂在 303ms（idle 窗口）红，恢复后全绿。
- [x] 真实 app 臂：构造一个 >120s 的多工具回合（7×`sleep 20` bash 调用 + 长文），断言无 120s 超时错误、最终 end_turn 可见、进程存活。读数 `wallMs=185071`、`errorFrames=0`、`oneHundredTwentySecondTimeoutFrames=0`、`maxFrameGapMs=5002`（< 30000 idle 窗口）。
- [x] 静默臂：回合静默超过 idle 上限，可见带 code 的 error/complete（`DSH_ACP_REQUEST_TIMEOUT` + `complete.exitCode=1`），host pid 存活且下一轮成功（同 pid，`elapsedMs=34417`）。
- [x] busy 臂：第一轮未结束时发第二条，不标为已发送、消息内容可重发（草稿镜像保留 `BUSY_SECOND_650b7602`），agent 侧只收到一次 prompt（DSH journal 中 marker 出现 0 次）；driver 级并发 prompt 得到 `DSH_ACP_SESSION_BUSY`(409) 且 fake 只收到 1 个 prompt。
- [x] typecheck / 定向测试 / architecture-ratchet / server-import-cycle-budget 全绿：`tsc -p server/tsconfig.json --noEmit` exit 0；`dsh-*.test.ts` → 78 tests / 77 pass / 1 skipped（真实 app 臂需 `DSH_ACCEPTANCE=1`，已用 probe 单独跑）；architecture-ratchet 6/6；server-import-cycle-budget 16/16。

## DoD

贴真实 ACP NDJSON、WS 帧、server.log、页面截图与 `docs/evidence/dsh-long-turn-acceptance/`；仅 fake 绿不算达成。

**达成（隔离实例，`buildSha=ac754e697e05b120d95d458cf7db34d47456cfaa` = 采集时 HEAD）：**

- 环境：独立 HOME/CLOUDPIT_HOME/DATABASE_PATH/XDG 根 + 每 run 独立 `DSH_HOME`，OS 分配临时端口；`@deepseek-ai/dsh@0.2.2-rc.5` + 本地 LiteLLM `http://127.0.0.1:26510/v1` model `v4.1flash`；`DSH_ACP_PROMPT_IDLE_TIMEOUT_MS=30000`。凭据只复制进隔离 `DSH_HOME`，验收后删除隔离根。
- 产物：`docs/evidence/dsh-long-turn-acceptance/`（`readings.json`、`ws-frames.jsonl`、`dsh-acp-journal.jsonl`、`server.log`、`probe.mjs`、`01-progress-outlives-120s.png`、`02-idle-error-visible.png`、`03-next-turn-after-idle.png`）。

## Evidence

### fake 臂（driver 级，`dsh-real-app-acceptance.test.ts` §e）

对 scripted ACP child 用 100–600ms 窗口（production 120s/10min 按 1:200 缩放）：

- e1 progress：`stream-for=1500 stream-every=200 progress-every=200`，idle=300ms / ceiling=700ms / 旧固定上限 600ms → `elapsed=1502ms`、无 error 帧、`complete.success=true`、pid 存活。
- e2 idle：`stay-silent` → `elapsed=302ms`、error 帧 `code=DSH_ACP_REQUEST_TIMEOUT`（`idle window`）、`complete.exitCode=1`、进程组存活、下一轮同 pid 成功。
- e3 control：`session/set_config_option` 被拖到 1800ms，同时同会话每 80ms 有 update → 控制请求仍在 600ms 以 `DSH_ACP_REQUEST_TIMEOUT` 失败（进度不续期固定上限）。
- e4 busy：`hold` 回合未结束时第二次 `run` 得到 `DSH_ACP_SESSION_BUSY`/409，fake 的 `session/prompt` 帧数仍为 1，被拒回合不写任何帧；中断后下一轮成功。
- e5 abort：progress 回合中断写 1 条 id-less `session/cancel`，`complete.aborted=true`，进程组存活，下一轮成功。
- 负控制：把 `DshPromptWatchdog.observe` 的 `lastUpdateAt` 刷新与 `armIdle()` 同时停掉后，e1 在 `elapsed=303ms` 红（`the turn must outlive the 600ms fixed ceiling`）；恢复后 5/5 绿。

### 真实 app 臂（`docs/evidence/dsh-long-turn-acceptance/readings.json`）

1. **长回合不被 120s 误杀**：7 个独立 `sleep 20 && echo STEP_n` bash 调用 + 900 词长文，`progress.wallMs=185071`（>120000），`errorFrames=0`，`oneHundredTwentySecondTimeoutFrames=0`，`updateFrames=36`，相邻 WS 帧最大间隔 `maxFrameGapMs=5002`（< 30000 idle 窗口），marker 可见 → `01-progress-outlives-120s.png`。
2. **静默 idle 可见错误 + 进程存活 + 下一轮正常**：`sleep 45` 回合在 `elapsedMs=34417` 得到 `kind:error`/`code:"DSH_ACP_REQUEST_TIMEOUT"`，紧随 `kind:complete, exitCode=1`；host pid `processAlive=true`；下一轮 `NEXT_OK_650b7602` 在同一 pid 上成功（`errorFramesAdded=0`、`completeSuccessFrames=1`）→ `02-idle-error-visible.png`、`03-next-turn-after-idle.png`。
3. **busy 输入**：第一轮未结束时提交 `BUSY_SECOND_650b7602`；DSH journal 中该 marker 出现 **0** 次（第二个 prompt 从未到达模型），草稿镜像保留其内容（`draftMirror.entry.text`），未标为已发送。

### merge develop 后复验（2026-12-12，CLI 2.1.346）

上一轮 fan-in 的三条 claude-name 判据红是**旧断言**造成的假红：`gap-baseline-red-claude-peer-name-namesource-auto-drift` 已在 develop 提交 `cdddf1b04` 把断言改到 CLI 2.1.346 的实测行为。本任务 merge develop（含该修复）后：

- `claude-peer-name-title-guard` / `claude-peer-name-follows-ai-title` / `claude-resident-name-mirror-latency` 三条判据 `tests 3 / pass 3 / fail 0`，exit 0。
- 本任务自己的 `dsh-*.test.ts`（含新落地的兄弟 dsh 任务）`tests 87 / pass 86 / fail 0 / skipped 1`（唯一 skip = 真实 app 臂，需 `DSH_ACCEPTANCE=1`，证据见上）。

## ADR-007 dark axis

- L_D archguard: cycles=3, files=812, resolvedEdges=2778, sccs=[6,3,2]
- L_G server-import-cycle-budget: cycles=3, serverFiles=817, resolvedEdges=2792, unresolvedInternal=17/19, nonLiteralDynamic=2（merge develop 后复测）

## Touches

- tasks/dsh-long-turn-acceptance.md
- docs/proposals/dsh-provider-integration.md
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/driver-contracts.ts
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/list/dsh/acp/prompt-watchdog.ts
- server/modules/providers/tests/dsh-contract.test.ts
- server/modules/providers/tests/dsh-real-app-acceptance.test.ts
- docs/evidence/dsh-long-turn-acceptance/probe.mjs
- docs/evidence/dsh-long-turn-acceptance/readings.json
- docs/evidence/dsh-long-turn-acceptance/ws-frames.jsonl
- docs/evidence/dsh-long-turn-acceptance/dsh-acp-journal.jsonl
- docs/evidence/dsh-long-turn-acceptance/server.log
- docs/evidence/dsh-long-turn-acceptance/01-progress-outlives-120s.png
- docs/evidence/dsh-long-turn-acceptance/02-idle-error-visible.png
- docs/evidence/dsh-long-turn-acceptance/03-next-turn-after-idle.png
- docs/evidence/dsh-progress-aware-prompt-ceiling/probe.mjs
- docs/evidence/dsh-progress-aware-prompt-ceiling/readings.json
- docs/evidence/dsh-progress-aware-prompt-ceiling/ws-frames.jsonl
- docs/evidence/dsh-progress-aware-prompt-ceiling/dsh-acp-journal.jsonl
- docs/evidence/dsh-progress-aware-prompt-ceiling/01-progress-outlives-120s.png
- docs/evidence/dsh-progress-aware-prompt-ceiling/02-idle-error-visible.png
- docs/evidence/dsh-progress-aware-prompt-ceiling/03-next-turn-after-idle.png

## Blocker

**2026-12-12T07:03:17.211Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 9fe2ed82 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- 根因已定位：develop `cdddf1b04` 已把这三条断言改到 CLI 2.1.346；本分支 merge develop 后三条 3/3 绿（见 Evidence「merge develop 后复验」）。
- run_id：wk-prod-anchor
- session_id：d520df29-ebc8-4883-941e-d8f0da2bca8d