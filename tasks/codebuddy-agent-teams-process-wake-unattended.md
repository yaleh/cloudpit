---
id: codebuddy-agent-teams-process-wake-unattended
title: codebuddy Agent Teams：进程自发 wake → unattended run（依赖发出
  codebuddy.ai/turn/wake 帧的 build）
status: needs-human
labels:
  - gap
  - feature
  - codebuddy
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-agent-teams-observation-unattended
---
## Proposal

`codebuddy-agent-teams-observation-unattended` 的 2026-12-12 实测裁定：真实 codebuddy 2.190.0 在 lead turn resolve 后不再发出任何 ACP 帧（probe2/3/4 在 `team_idle` 后 65s / 86s / 116s 零帧），也从不发出 `codebuddy.ai/turn`；唯一终态词是 `agentPhase=idle`。因此“lead 在 idle 后被 teammate 消息唤醒 → Cloudpit 打开 unattended run”在该 build 上不可达，已从父任务拆出。

本任务只在**上游 build 真正发出进程自发 wake 帧**后执行：复跑 wake probe，拿到 raw ACP 帧（`codebuddy.ai/turn` phase started 或等价 wake 帧），确认 driver 打开且只打开一个 unattended run、帧转发、ended/session_end 后只 settle 一次；然后把 `teamUnattendedWake` 置 true。未拿到运行时读数前保持 false + not-evaluated。

当前阻断（2026-12-12）：本机全局 codebuddy 已升到 2.191.0；2.191.0 隔离复测在 `session/prompt` 返回账号 429（`Quota exceeded ... 2026-12-13 12:06:31 UTC+8 重置`），默认模型与 5 个备选模型均同；静态 bundle 对比显示 2.190.0/2.191.0 的 team/turn 发射路径未变（见父任务 Evidence）。⛔ 不要把配额阻断当成“无 wake”，也不要在没有运行时读数时置 `teamUnattendedWake=true`。

## Plan

1. 确认上游 build：`codebuddy --version` 与 `dist/codebuddy.js` SHA；在隔离 HOME + 复制凭据下启动 `codebuddy --acp`。
2. 复跑 `tmp/probe-real-wake4.ts`（或把它提交为 `scripts/probe-codebuddy-team-wake.ts` 并参数化 `REAL_CODEBUDDY_BIN` / `PROBE_ROOT`），保留 `frames.jsonl`、pid、console。
3. 判定 wake：lead `session/prompt` resolve 后，raw frames 出现 `codebuddy.ai/turn` phase started（或等价进程自发 wake 帧），且随后的成员帧被转发到新 run。
4. driver 只开一个 unattended run；ended/session_end 后只 settle 一次；有 active turn 时不开第二个 run。
5. 能力表：只有第 3/4 步的运行时读数存在时置 `teamUnattendedWake=true`；否则保持 false + not-evaluated。
6. 负控：删掉 turn-fence/agentPhase wake 处理 → 对应臂红；恢复后全绿。
7. 回归：codebuddy 套件、`npm run typecheck`、architecture-ratchet、server-import-cycle-budget。

## AC

- [ ] 运行时 wake 读数：隔离 HOME + 凭据的真实 build 上，lead turn resolve 后收到进程自发 `codebuddy.ai/turn` phase started（或等价 wake 帧）；贴出 raw ACP 帧、pid、build version。仅 fake 绿不算通过。
- [ ] unattended run：driver 只打开一个 run，帧转发到该 run，ended/session_end 后只 settle 一次，无重复 complete；有 active turn 时不开第二个 run。
- [ ] 能力表：`teamUnattendedWake=true` 只在上述运行时读数存在时置 true；未测项 false + not-evaluated。`teamObservation` 保持 true。
- [ ] 负控：删掉 turn-fence/agentPhase wake 处理 → wake 臂红；恢复后全绿并记录变异 diff。
- [ ] 回归：`codebuddy-*.test.ts` 全绿；`npm run typecheck` exit 0；architecture-ratchet / server-import-cycle-budget 全绿。

## DoD

在隔离 Cloudpit 实例 + 真实 build 上完成一次真实 team：worker 在 lead turn resolve 后发消息，Cloudpit 打开一个 unattended run，lead 的回复可见，run 只 settle 一次；页面显示 team roster 与成员归属；侧栏没有多出 teammate 会话；关闭 host 后无残留进程。贴出 raw ACP 帧、runId、pid、截图/日志与测试读数。生产 :3001 不重启、不改 env。

## Touches

- tasks/codebuddy-agent-teams-process-wake-unattended.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/codebuddy-agent-teams.test.ts
- scripts/probe-codebuddy-team-wake.ts (new, if the probe is committed)
- scripts/suite-duration-baseline.tsv (if new test file)

## 前置条件

上游 codebuddy build 必须发出进程自发 wake 帧（`codebuddy.ai/turn` phase started 或等价）。当前 2.190.0 不发出；2.191.0 运行时复测被账号 429 阻断（重置 2026-12-13 12:06:31 UTC+8），静态对比未见 team/turn 发射路径变化。满足前置前保持 needs-human 停车（⛔ promotion-driver 会把 todo 机械晋升 ready，所以不能用 todo 表达外部依赖）。



**2026-12-20 复核：条件已满足。** 2.191.3 + 重新登录后，隔离 HOME 与继承 HOME 共 3/3 次测到 post-resolve 的自发 `agentPhase` 轮次（见文末「2.191.3 wake probe」）；quota/登录阻断均已解除。此段保留为立案时读数。
## Needs-Human

**2026-12-12T09:38Z — 外部依赖未满足，停车等待上游 build**

- 缺的是：上游 codebuddy build 发出进程自发 wake 帧（`codebuddy.ai/turn` phase started 或等价）。当前 2.190.0 不发出；2.191.0 运行时复测被账号 429 阻断（`Quota exceeded ... 2026-12-13 12:06:31 UTC+8 重置`），静态 bundle 对比未见 team/turn 发射路径变化。
- 结构依赖：`depends_on: codebuddy-agent-teams-observation-unattended`（本任务的 turn-fence/unattended 路径由父任务先落地）。
- 处置：满足上述两个条件前不晋升 ready、不派发 worker；满足后由人/调度器重新 triage。

## 2.191.3 wake probe（2026-12-20；登录恢复后 3/3 复现 wake）

- **build**：`codebuddy --version` → `2.191.3`（`/home/yale/.nvm/versions/node/v24.21.0/bin/codebuddy`）。相对立案时的 2.190.0 已前进，quota 重置日（2026-12-13）也已过去。
- **探针**：`tmp/probe-codebuddy-wake-2193.mjs`（tmp 为 gitignored，未提交）。它真实 spawn `codebuddy --acp`，`initialize → session/new → session/set_mode(fullAccess)` 均成功，然后发一条 `session/prompt`：创建 team、spawn 一个 `sleep 25` 后向 lead 发 `CB_WAKE_*` 标记的 teammate，并让 lead 立即结束本轮；prompt resolve 后继续监听 90s，按 host router 的三类唤醒信号计数（`codebuddy.ai/turn` phase started / `agentPhase != idle` / `memberEvent` 活动帧）。
- **读数**：`session/prompt` 在模型轮开始前即返回 `Error: Authentication required`；两次隔离 HOME（复制 auth + device-id + security/local_storage）与一次 `PROBE_HOME_MODE=inherit` 均相同。独立复核 `codebuddy -p "Reply with exactly OK"`：exit 0、stdout 为空、stderr 逐字为 `401 Authentication required. Please use /login command to sign in to your account (auth-type:cli-external-link, token-type:Bearer, token-length:1662) (target: https://copilot.tencent.com)`。
- **结论**：这次不是 wake 读数，也不能反证 wake——授权在模型请求前就失败。`teamUnattendedWake` 保持 `false` + not-evaluated。
- **缺的外部条件**：一个有效的 codebuddy 登录会话（需人执行交互式 `/login` 重新登录；token 文件存在且 Bearer 长度 1662，但服务端 401）。登录恢复后复跑：`PROBE_HOME_MODE=inherit node tmp/probe-codebuddy-wake-2193.mjs`，读 `wakeFramesCount` / `firstWakeFrame` / `markerFramesAfterResolve`；若仍为 0，再按任务正文结论保持 false。


### 登录恢复后（人 yale 执行 `codebuddy login`，同日复测）

- **授权**：`codebuddy -p "Reply with exactly OK"` → exit 0、stdout `OK`、stderr 空（2.191.3）。
- **探针修正**：先前 25s 的 teammate 延迟会把投递落在 lead 的本轮之内（实测 marker 早于 `end_turn`），不构成真正的 post-resolve 唤醒测试。把 teammate 改为 `sleep 75`（`PROBE_TEAMMATE_DELAY_SECS`），确保投递发生在 lead turn resolve 之后；post-resolve 监听 120s。
- **3/3 次运行读数**（同一 build 2.191.3；`codebuddy.ai/turn` fence 在三次中均为空 `{}`）：
  - run1（inherit HOME）：`stopReason=end_turn`；resolve 后 45 帧；**wake 帧 4**（`agentPhase`: model_requesting×2 / model_streaming×1 / model_done×1），首个 wake 在 resolve 后 **+56ms**；
  - run2（inherit HOME）：resolve 后 24 帧；**wake 帧 4**（同上相位），首个 **+53ms**；
  - run3（**隔离 HOME**：复制 auth + device-id + security/local_storage；登录恢复后隔离模式也可用）：resolve 后 61 帧；**wake 帧 2**（model_requesting×1 / model_streaming×1），首个 **+6ms**。
- **唤醒内容**：resolve 后的自发轮次里模型自己的 thought 逐字写明「There are later messages (the teammate delivery and the system notification)…」（run1）与「Both messages arrived…」（run2）——即这次 turn 是 teammate 投递触发、进程自发开始的，不是我们发的新 prompt。
- **信号形状**：没有 `codebuddy.ai/turn` fence；命中的是 router 已有的 fallback 臂 `readCodebuddyAgentPhase`（`codebuddy.ai/agentPhase.phase` 从 `idle` 离开到 `model_requesting → model_streaming [→ model_done]`），`codebuddy-host-update-router.ts` 的条件是 `phase !== null && phase !== 'idle'`，因此 driver 能据此 `openCodebuddyUnattendedTurn`。
- **工件**（tmp 已 gitignore，未提交）：`tmp/probe-codebuddy-wake-2193.mjs`；`tmp/probe-codebuddy-wake-2193-report.run1.json`、`.run2.json`、`.run3-isolated.json` 与对应 `*-frames*.jsonl`。若要把探针提交，按 Touches 用 `scripts/probe-codebuddy-team-wake.ts`，并把 `PROBE_TEAMMATE_DELAY_SECS=75` 固定进默认值。
- **结论**：前置条件（上游 build 发出进程自发 wake）**已满足**。`teamUnattendedWake` 仍须等 AC2/AC3 的 driver 单 run / settle 验证通过后才置 true；本段只提供上游运行时读数。
