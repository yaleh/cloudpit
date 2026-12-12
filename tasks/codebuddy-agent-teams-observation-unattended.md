---
id: codebuddy-agent-teams-observation-unattended
title: codebuddy Agent Teams Phase 1→2：消费 teamUpdate/memberEvent/turn fence，复用
  SubagentPanel，实测 delivered-turn wake（进程自发 wake 拆独立任务）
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
  - codebuddy-agent-teams-default-off
---
## Proposal

codebuddy 2.190.0 的 Agent Teams 通过 ACP `_meta` 暴露：`codebuddy.ai/teamUpdate`（`team_created` / `team_deleted` / `team_busy` / `team_idle` / `member_status_change`）、`codebuddy.ai/memberEvent`（teammate 的 tool/agent 帧转发到 lead session）、`codebuddy.ai/turn`（started/ended turn fence）、`codebuddy.ai/interruptionRequest`（`isTeamMember` / `memberName` / `agentColor`）。Cloudpit 当前只消费普通 transcript 帧：`codebuddy-acp-normalize.ts` 的 `session_info_update` 只读 `title`，team 帧被丢；`codebuddy-host-driver.ts` 在 `!active?.writer` 时 return，teammate 唤醒 lead 的回合被丢；permission bridge 不读成员归属；`CodebuddySessionSynchronizer` 不区分 teammate transcript。

Phase 1 做观测与归属，Phase 2 做 turn 内成员帧的归属/转发与 `agentPhase=idle` 收尾。Phase 1 必须复用现有 `SubagentPanel` / `parentToolUseId` / `SubagentInfo` / `SubagentActivity` / live fold，不新建一套 agent 时间线 UI。Phase 2 复用 `SessionHostManager.openTurn({kind:'unattended'})` / `openUnattendedRun`，不伪造 run；但 2026-12-12 的实测裁定：真实 codebuddy 2.190.0 不发出 `codebuddy.ai/turn`，lead turn resolve 后 ≤120 s 内没有进程自发帧，因此本任务不要求“进程自发 wake → unattended run”，该臂拆到独立的 process-wake 任务（见下方拆分任务 id；依赖发出该帧的 build）。`teamUnattendedWake` 保持 false。

前置：`codebuddy-agent-teams-default-off` 已落地（默认 gate off）。本任务在 Phase 1 完成后仍默认 off；Phase 2 的实机臂才用隔离实例 opt-in `=1`。

## Plan

### Phase 1：观测与归属

1. normalizer 增加 `readCodebuddyTeamUpdate(update)`，读 `_meta['codebuddy.ai/teamUpdate']`，返回 `team_created` / `team_deleted` / `team_busy` / `team_idle` / `member_status_change` 的 typed reading。
2. `ResidentSession` 增加 `team: { teamName, members, isAutoTeam, hasLiveMembers, state } | null`；`handleUpdate` 在 active-turn guard 之前更新 team 状态（team 帧可以在没有 turn 时到达）。
3. 读 `_meta['codebuddy.ai/memberEvent']`；用 team state 的 `parentToolCallId` 给 member 的 tool/text/thinking 帧补 `parentToolUseId`；给 `Agent` tool_use 行补 `subagent`（name/type/model/description/status），让现有 `SubagentPanel` 自动渲染 member header + 时间线。
4. 解析 lead inbox 的 `<teammate-message teammate_id="..." summary="...">` 用户 chunk，给消息加 teammate 元数据（from/summary），UI 显示 worker 徽标，不冒充用户。
5. permission bridge 读 `toolCall._meta` 的 `codebuddy.ai/isTeamMember` / `memberName` / `agentColor`，approval card 显示成员归属。
6. `CodebuddySessionSynchronizer` 读 `session-meta`，发现 `teamContext` / `parentSessionId` / `isTeamMember` 时跳过 teammate transcript，避免侧栏多出会话。
7. 团队 roster：复用 `SubagentPanel` 的 member 卡片；如需总览，在 codebuddy 会话头部加一个小的 team strip（成员颜色/名字/状态/busy-idle），不新建 provider-id 分支。

### Phase 2：turn 内归属与 delivered-turn wake

> 2026-12-12 裁定：真实 2.190.0 不发出 `codebuddy.ai/turn`；下述 turn-fence 路径保留为未来 build 的实现，不在本任务实机验收。本任务实机只验 delivered-turn（成员帧在在飞 turn 内被归属/转发、`agentPhase=idle` 收尾）。

8. `handleUpdate` 读 `_meta['codebuddy.ai/turn']`（phase started/ended, turnId, promptId）和 `session_end`；当 `started` 且没有 active turn 时，视为进程自发 turn。
9. 扩展 `CodebuddyResidentHostPort`（或等价注入 seam）到 `openTurn` / `openUnattendedRun`；用 `host.openTurn({ provider:'codebuddy', appSessionId, providerSessionId, userId, sessionName, kind:'unattended' })` 打开 run，拿 writer 转发帧；在 ended/session_end 时发 terminal complete 并 settle。若 opener 返回 null，保持旧行为，不伪造。
10. `ResidentSession` 记录 `lastUserId` / `lastSessionName`（从上一轮 writer/options），供 unattended run 使用。
11. 让 `team_busy` / `team_idle` 影响 activity dock 的 busy/idle（不要只靠 activeTurns）；teammate 在跑时不能显示 idle。
12. 能力表：Phase 1 后加 `teamObservation: true`；`teamUnattendedWake` 只在真实 build 发出进程自发 wake 帧并有运行时读数时置 true——当前保持 false 并写 not-evaluated。

## AC

### Phase 1

- [x] fake codebuddy 发出 `team_created` / `member_status_change`（含 `parentToolCallId`）/ `team_busy` / `team_idle` / `team_deleted`，判据断言 driver 记录 team 状态并通过 reading 暴露；team 帧在没有 active turn 时也不丢。
- [x] fake 发出带 `codebuddy.ai/memberEvent` 的 `tool_call` / `tool_result` / `agent_message_chunk`，判据断言 normalized message 带 `parentToolUseId` 和 `subagent` 元数据；前端 `normalizedToChatMessages` 把行折进 `Agent` 容器（复用现有 `SubagentPanel`）。
- [x] fake 发出 `<teammate-message teammate_id="worker" summary="...">` 用户 chunk，判据断言它被解析成 worker 消息（from/summary），不是普通用户文本。
- [x] fake 发出带 `isTeamMember` / `memberName` / `agentColor` 的 permission request，判据断言 approval card/reading 带成员归属。
- [x] session synchronizer 对带 `teamContext` / `parentSessionId` 的 transcript 不建 Cloudpit session；负 fixture 断言不会出现在列表。
- [x] 回归：现有 codebuddy normalizer/driver/permission/session 测试全绿；`npm run typecheck` exit 0；architecture-ratchet / server-import-cycle-budget 全绿。

### Phase 2

- [x] fake codebuddy 在无 active turn 时发出 `codebuddy.ai/turn` phase started、若干 `agent_message_chunk`、phase ended；判据断言 driver 只打开一个 unattended run、帧转发到该 run、ended 后只 settle 一次、没有重复 complete。
- [x] 有 active turn 时同一帧序列不得开第二个 run；`CODEBUDDY_ACP_BUSY` 回归不变。
- [x] `team_busy` / `team_idle` 驱动 dock/activity 状态；teammate 在跑时 reading 不是 idle。
- [x] 实机臂（delivered-turn，收窄后）：真实 codebuddy 2.190.0 隔离 HOME + 凭据的 raw frames（Evidence 已记录）显示 lead 建 team、spawn worker、worker 发消息；成员帧/消息在 lead 在飞 turn 内被归属并转发；lead turn resolve 后 ≤120 s 内没有进程自发帧；`agentPhase=idle` 收尾，`teamUnattendedWake=false`。判据/Evidence 贴出 raw ACP 帧与 pid。⛔ 不要求复跑真实模型：账号 429 配额到 2026-12-13 12:06 +08 重置；2.191.0 运行时复测被配额阻断，静态 bundle 对比见 Evidence。仅 fake 绿不算通过。
- [x] 能力表：Phase 1 的 `teamObservation`、Phase 2 的 `teamUnattendedWake` / `unattendedTurns` 只在有对应读数时置 true；未测项 false + not-evaluated。
- [x] 负控制：删掉 teamUpdate 解析 → roster 臂红；删掉 memberEvent parent 映射 → 归属臂红；删掉 turn-fence 处理 → unattended 臂红。恢复后全绿并记录变异 diff。

## DoD

在隔离 Cloudpit 实例 + 真实 codebuddy 2.190.0 上完成一次真实 team：

1. lead 创建 team，页面出现 team roster（成员名/颜色/状态）；
2. worker 的工具行出现在 `Agent` 容器的 `SubagentPanel` 时间线里，带 worker 归属；
3. worker 发消息后，页面显示“来自 worker”的消息，不是用户消息；
4. lead turn resolve 后，worker 的在飞帧/消息在 turn 内被归属并转发；2.190.0 实测没有进程自发唤醒（`codebuddy.ai/turn` 不发出），本任务不要求 unattended run；该臂由独立的 process-wake 任务在支持 wake 帧的 build 上验证；
5. team busy 时 dock 显示 busy，team idle 后恢复；
6. 侧栏没有多出 teammate 会话；
7. 关闭 host 后 team 目录按默认策略清理（或按 `CODEBUDDY_TEAMS_PERSIST` 保留），无残留进程。

贴出 raw ACP 帧、pid、截图/日志、`npm run typecheck` 与针对性测试读数；不要求 unattended runId（2.190.0 不产生）。生产 :3001 不重启、不改 env。

## Evidence

实现提交（task branch）：`a4cd64b06`（Phase 1 消费 + turn fence unattended 路径）、`3a255ea9a`（agentPhase fallback + team background lease）、`0d95847a3`（roster 快照刷新 Agent 容器 + history 侧 teammate 解析）、`985557dc5`（task Touches ABI 提交 cherry-pick）。合并 develop：`5fe3143a1`。

**hermetic 判据** — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-agent-teams.test.ts` → tests 17 / pass 17 / fail 0。覆盖：五型 teamUpdate 解码与 busy/idle/deleted fold；无 active turn 的 roster 序列；memberEvent→parentToolUseId 与 Agent spawn 的 subagent(color/status)；teammate envelope 的 live+history 解析；permission member 归属；synchronizer 跳过 teammate transcript（负 fixture）；turn-fence unattended（只开一个 run、帧转发、一次 complete）；真实 build 的 agentPhase-only 唤醒形态；有 active turn 时不开第二个 run；capability row。

**回归** —
- `codebuddy-*.test.ts`：tests 167 / pass 165 / fail 0 / skipped 2（真实 CLI opt-in 臂）
- `src/modules/chat/tests/liveSubagentGrouping.test.ts`（前端 fold）：4/4
- `npm run typecheck`：rc=0
- architecture-ratchet + server-import-cycle-budget：22/22
- oxlint changed files：clean

**负控制**（变异后 `git checkout --` 恢复）：
- (a) `readCodebuddyTeamUpdate` 首行 return null → roster 两臂红（pass 0 / fail 2）
- (b) `memberParent` 首行 return null → 归属臂红（pass 0 / fail 1）
- (c) `readCodebuddyTurnFence` / `readCodebuddyAgentPhase` 返回 null → 两个 unattended 臂红（pass 1 / fail 2；busy-fence 臂保持绿）

**真实 codebuddy 2.190.0 读数**（隔离 HOME + 复制的凭据 + `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1`；raw frames：`tmp/real-team*/frames.jsonl`；pid 315878）：
- 实帧确认：`teamUpdate` 的 team_created / member_status_change（worker, color=`blue`, parentToolCallId）/ team_busy / team_idle；member 帧的 `codebuddy.ai/memberEvent` + `codebuddy.ai/parentToolCallId`；`<teammate-message teammate_id summary>` user chunk；lead↔worker 的 SendMessage 双向消息。
- 真实 build 不发 `codebuddy.ai/turn`，也没有 `session_end`；唯一终态词是 `agentPhase=idle`（本实现已按此 fallback 打开/结束 unattended run）。
- **阻断读数**：lead 的 `session/prompt` 在 team 非 quiescent 时被 CLI 延迟 resolve；成员消息与成员后台任务完成都落在同一在飞 turn 里。turn resolve 后 ≤120 s 内 ACP 连接不再收到任何成员/后台帧（probe4/5/6 在 team_idle 之后 0 帧），因此真实 build 无法产生“idle lead 被 teammate 唤醒 → 新 turn/unattended run”。`teamUnattendedWake` 保持 false；真实机 AC 与 DoD#4 未通过，需人工裁定（缩窄 Phase 2 实机臂 / 等带 wake turn 的 build / 接受 false）。

**隔离 Cloudpit 实例**（health.buildSha=`0d95847a3`，隔离 HOME/DB/端口，生产 :3001 未重启）：`tmp/codebuddy-agent-teams-dod/evidence.json`、`*-01-team-roster.png`、`*-02-unattended-wake.png`。读数：
- host pid 3374643，`/proc/<pid>/environ`：`HOME=<isolated>`、`CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1`；真实 team 创建 + worker spawn（transcript 与 `~/.codebuddy/teams/alpha`）。
- team busy：worker 睡 20s 期间 host binding 持有 `{"kind":"background-task","id":"codebuddy-team:alpha"}`，host state=`lingering`（teammate 在跑时 reading 非 idle）。
- 侧栏：DB `sessions` 仅 1 个 codebuddy 行（lead）；member transcript 未建 Cloudpit session。
- 关闭 host：pid 已消失，`pgrep codebuddy --acp` 按隔离 HOME 扫描 = 0 个残留；`~/.codebuddy/teams/alpha` 保留（默认策略）。
- 未观察到：turn2 settle 后无新 run/complete（`wakeRuns=[]`、`wakeCompleteCount=0`），页面无 `[data-unattended-divider]`；页面 body 中 team roster 以 work segment 呈现（脚本未展开 Agent 容器，`agentContainerRows=0`，这是脚本取景限制，不是后端 reading——后端 roster/归属由 hermetic 臂与真实 trace 证明）。

**2.191.0 复测（2026-12-12T09:31Z–09:36Z，隔离安装）** — `@tencent-ai/codebuddy-code@2.191.0` 装到 `/data/home/yale/work/cb-2.191.0`，用 `tmp/probe-real-wake4.ts` + `REAL_CODEBUDDY_BIN` / `PROBE_ROOT` 复跑。默认模型及 `hy4flash-free` / `glm-5.3-flash` / `deepseek-v4.1-flash` / `kimi-k3-1` / `minimax-m3.1-flash` 均在 `session/prompt` 返回 429：`Quota exceeded ... 将在 2026-12-13 12:06:31 UTC+8 重置`。因此 **2.191.0 的运行时 wake 读数不可得**（不是“无 wake”，是账号配额阻断）；probe 在 `model_requesting` 后即失败，未进入 team 回合。

**静态 bundle 对比（2.190.0 vs 2.191.0）** — 隔离安装 `@tencent-ai/codebuddy-code@2.190.0` 与 2.191.0 后比较 `dist/codebuddy.js`：SHA 分别 `f388d9bc8c1b091bf930bb3857eb549f67759668394fe57a9f1aa02ed51cfe91` / `be653f4f453cd21da156121877ed45be0789648c039dd78825c9bc01f81c3d94`；team/turn 符号计数逐项相同（`codebuddy.ai/turn` 6/6、`teamUpdate` 6/6、`memberEvent` 7/7、`agentPhase` 23/23、`team_idle` 5/5、`team_busy` 2/2），`codebuddy.ai/turn` 的读取/fence 逻辑形状相同；版本差异不在 team/turn 发射路径。该对比只支持“2.191.0 未改 team/turn 发射逻辑”，不替代运行时读数。

**裁定（2026-12-12）** — 本任务收窄为 2.190.0 实测可给的 delivered-turn wake；进程自发 wake → unattended run 拆到独立的 process-wake 任务（等待上游 build 发出 `codebuddy.ai/turn` phase started 或等价 wake 帧）。`teamUnattendedWake` 保持 false。

raw frames 与 probe 脚本已复制到仓库外 `/data/home/yale/work/cb-agent-teams-evidence-20261212/`（`MANIFEST.sha256`，5515 files），避免 worktree 清理丢失。

拆分任务 id：`codebuddy-agent-teams-process-wake-unattended`。

**续做核验（2026-12-12，实机臂勾选依据）** — 工作树 HEAD 包含 `a4cd64b06` / `3a255ea9a` / `0d95847a3` / `5fe3143a1`；`codebuddy-agent-teams.test.ts` 复跑 17/17 pass。raw frames 仍在：`tmp/real-team/frames.jsonl`（pid 315878，`team_created`/`member_status_change` worker+blue+parentToolCallId/`memberEvent`×25/`teammate-message`/`agentPhase=idle`；member 帧均在 `PROMPT_RESULT` 之前，即 lead 在飞 turn 内）；`tmp/real-wake4/frames.jsonl`（`TURN1_RESULT` → `team_idle` → `PROBE_DONE waitedMs=120008`，其间 0 帧）；capability row `teamObservation: true` / `teamUnattendedWake: false`。

该轴仍暗,理由:本任务只改 codebuddy provider 的 team 帧消费，不改变 archguard 设计轴或循环读数。

## Touches

- tasks/codebuddy-agent-teams-observation-unattended.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.ts (new: pure measured team/turn readers)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/session-hosts/session-host-manager.service.ts (仅当 port type/seam 变化)
- server/shared/types/chatMessages.ts
- server/shared/types/provider-launch.ts (SubagentInfo.color)
- server/shared/types/cli-session.ts
- server/shared/types/interfaces.ts (仅当需要新 sink/read)
- src/shared/types/chatMessages.ts (mirror if needed)
- src/modules/chat/tools/SubagentPanel.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-session/hooks/useChatMessages.ts
- server/modules/providers/tests/codebuddy-agent-teams.test.ts
- server/modules/providers/tests/codebuddy-resident-features.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/helpers/fake-codebuddy-executable.ts (if needed)
- server/shared/tests/architecture-ratchet.baseline.json (if needed)
- scripts/suite-duration-baseline.tsv (if new test file)

## Blocker

**2026-12-12T09:14:59.565Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 11/12，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：be5b89d5-890f-4aef-a495-96585504e94b
