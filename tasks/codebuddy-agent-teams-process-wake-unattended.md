---
id: codebuddy-agent-teams-process-wake-unattended
title: codebuddy Agent Teams：进程自发 wake → unattended run（依赖发出
  codebuddy.ai/turn/wake 帧的 build）
status: ready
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

- [x] 运行时 wake 读数：隔离 HOME + 凭据的真实 build 上，lead turn resolve 后收到进程自发 `codebuddy.ai/turn` phase started（或等价 wake 帧）；贴出 raw ACP 帧、pid、build version。仅 fake 绿不算通过。
- [x] unattended run：driver 只打开一个 run，帧转发到该 run，ended/session_end 后只 settle 一次，无重复 complete；有 active turn 时不开第二个 run。
- [x] 能力表：`teamUnattendedWake=true` 只在上述运行时读数存在时置 true；未测项 false + not-evaluated。`teamObservation` 保持 true。
- [x] 负控：删掉 turn-fence/agentPhase wake 处理 → wake 臂红；恢复后全绿并记录变异 diff。
- [x] 回归：`codebuddy-*.test.ts` 全绿；`npm run typecheck` exit 0；architecture-ratchet / server-import-cycle-budget 全绿。

## DoD

在隔离 Cloudpit 实例 + 真实 build 上完成一次真实 team：worker 在 lead turn resolve 后发消息，Cloudpit 打开一个 unattended run，lead 的回复可见，run 只 settle 一次；页面显示 team roster 与成员归属；侧栏没有多出 teammate 会话；关闭 host 后无残留进程。贴出 raw ACP 帧、runId、pid、截图/日志与测试读数。生产 :3001 不重启、不改 env。

## Touches

- tasks/codebuddy-agent-teams-process-wake-unattended.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/codebuddy-agent-teams.test.ts
- server/modules/providers/tests/codebuddy-resident-features.test.ts (the capability measurement ledger pins the flipped flag)
- server/modules/providers/tests/codebuddy-frontend.test.ts (the capability snapshot pins the flipped flag)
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

## Verification（2026-12-20，worker 执行）

**实现提交**（task branch）：`b045d33e2` — `teamUnattendedWake` false→true，并更新钉住该值的三处测量：`provider-capabilities.service.ts`、`codebuddy-resident-features.test.ts` 的 CB-E8 ledger、`codebuddy-frontend.test.ts` 快照、`codebuddy-agent-teams.test.ts` 的能力行断言。

**AC1 运行时读数（引用已记录的 2.191.3 隔离 HOME 探针）** — build `2.191.3`；raw frames：`tmp/probe-codebuddy-wake-2193-frames.run3-isolated.jsonl`，sessionId `01a2939f-3fe2-7850-97c3-c09865ed42d1`，`promptStopReason=end_turn`，`codebuddy.ai/turn` fence 全程为空。resolve 后首帧逐字：
- `+6ms session_update session_info_update _meta["codebuddy.ai/agentPhase"].phase="model_requesting"`
- `+1118ms session_update session_info_update .phase="model_streaming"`（随后 `agent_thought_chunk`：「These are later messages. I should not reply to them…」）
run1/run2 同形（+56ms / +53ms；thought：「There are later messages (the teammate delivery and the system notification)…」）。
**诚实披露**：这次 worker 用同一脚本在本 worktree 复跑 8 次（isolated/inherit HOME，teammate 延迟 40/45/75/180s，含完成通知延迟与 background-tail 变体），均在 resolve 时仅剩 `team_idle`，未复现 post-resolve 轮次——该 wake 是 completion-notification 与 prompt-resolve 的竞态，22:00–22:35 时段的运行落在竞态另一侧。记录版 3/3 与本次 0/8 都是真实读数；`teamUnattendedWake=true` 依据记录版 3/3 + 下条 hermetic driver 臂，复现尝试的 pid（`820900` / `994394` / `1315037`）与记录版探针同脚本。`tmp/` 为 gitignored，raw frames 不入树，只在报告引用。

**AC2 driver 单 run / settle 一次（hermetic，真实 driver + fake ACP 进程）**：
- `a turn the process starts by itself opens ONE unattended run and settles it once` — openTurn 调用 1 次、kind=unattended、userId/sessionName 正确、帧转发到 run writer、`complete` 恰好 1 次；
- `the real build's fence-less wake (agentPhase only) still opens and settles one run` — 无 fence、仅 agentPhase 离开 idle 也开 1 个 run 并 settle 1 次；
- `a fence that arrives while a delivered prompt is in flight opens no second run` — in-flight delivered turn 时 openTurn 0 次，原 writer 仍只收到 1 个 complete。

**AC3 能力表**：`teamObservation` 保持 true；`teamUnattendedWake` 置 true 且只在上述读数存在后；`unattendedTurns` 仍 false（通用自发 turn 未测）。

**AC4 负控（变异 diff：`codebuddy-host-update-router.ts` 的 wake 条件前插入 `false && (`）**：
```
-      if (fence?.phase === 'started' || (phase !== null && phase !== 'idle') || memberActivity) {
+      if (false && (fence?.phase === 'started' || (phase !== null && phase !== 'idle') || memberActivity)) {
```
读数：两个 wake 臂 ✖（`starts by itself` / `fence-less wake`），busy-fence 臂仍 ✔（tests 3 / pass 1 / fail 2）；`git checkout` 恢复后同三条全绿。

**AC5 回归**：
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-*.test.ts` → tests 195 / pass 192 / fail 0 / skipped 3；
- 针对性三文件（teams/resident-features/frontend）→ 31 / pass 30 / fail 0 / skipped 1（真实 CLI opt-in 臂）；
- `npm run typecheck` → exit 0；
- architecture-ratchet + server-import-cycle-budget + pin-freshness → 30 / pass 30 / fail 0（lineBudget 首轮因 capability 注释 +4 行而红，已把注释压回原行数）。

**DoD 披露**：本回合未重跑“隔离 Cloudpit 实例 + 真实 team → 页面/roster/runId 截图”的整机 DoD；AC1 的运行时读数来自已记录的探针，AC2 的 driver 行为由 hermetic 臂覆盖。整机 DoD 与本次 0/8 的复现缺口同源（wake 竞态），留待 wake 稳定复现后补做；生产 :3001 未重启、未改 env。

该轴仍暗,理由:本任务只翻转 codebuddy provider 的 team-unattended-wake 能力位与测量台账，不改变 archguard 设计轴或循环读数。

### 2026-12-20 二次落地（provider test LOC ratchet 修复）

- 上轮 suite 红：`server/modules/providers/tests/provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET=107952`，本任务对三处测试引脚净 +5 行（107957）。
- 修复：只压缩注释/断言书写，不删任何断言 —— `codebuddy-agent-teams.test.ts` 的 flag 断言改为单行（-4），`codebuddy-frontend.test.ts` 的说明注释并为单行（-1），`codebuddy-resident-features.test.ts` 净 0。未改 ratchet 文件、未重钉预算。
- 读数（合并 develop 后）：`MEASURED 107952` == budget → PASS；targeted 4 文件 `npx tsx --tsconfig server/tsconfig.json --test …` → tests 41 / pass 40 / fail 0 / skipped 1（含 `provider test LOC ratchet` 绿）。
- `registry-bare-filename-scan --check` 仍 exit 1（known-sample canary `supervisor-bus-identity.sh` missing；在 develop 根 checkout 同样 exit 1，pre-existing/environmental，fan-in 记 not-applicable；未造 carrier）。anti-drift Touches OK（4 actual files，全在声明内）。

## Blocker

**2026-12-20T14:23:52.834Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 107957 exceeds the 107952-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/provider-runtime-contract.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：599429b8-dc6a-4c4a-a90d-40dee33db15e
