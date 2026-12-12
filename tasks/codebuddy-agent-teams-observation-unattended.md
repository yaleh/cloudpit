---
id: codebuddy-agent-teams-observation-unattended
title: codebuddy Agent Teams Phase 1→2：消费 teamUpdate/memberEvent/turn fence，复用
  SubagentPanel，teammate 唤醒开 unattended run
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

Phase 1 做观测与归属，Phase 2 做 unattended turn。Phase 1 必须复用现有 `SubagentPanel` / `parentToolUseId` / `SubagentInfo` / `SubagentActivity` / live fold，不新建一套 agent 时间线 UI。Phase 2 复用 `SessionHostManager.openTurn({kind:'unattended'})` / `openUnattendedRun`，不伪造 run。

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

### Phase 2：unattended turn

8. `handleUpdate` 读 `_meta['codebuddy.ai/turn']`（phase started/ended, turnId, promptId）和 `session_end`；当 `started` 且没有 active turn 时，视为进程自发 turn。
9. 扩展 `CodebuddyResidentHostPort`（或等价注入 seam）到 `openTurn` / `openUnattendedRun`；用 `host.openTurn({ provider:'codebuddy', appSessionId, providerSessionId, userId, sessionName, kind:'unattended' })` 打开 run，拿 writer 转发帧；在 ended/session_end 时发 terminal complete 并 settle。若 opener 返回 null，保持旧行为，不伪造。
10. `ResidentSession` 记录 `lastUserId` / `lastSessionName`（从上一轮 writer/options），供 unattended run 使用。
11. 让 `team_busy` / `team_idle` 影响 activity dock 的 busy/idle（不要只靠 activeTurns）；teammate 在跑时不能显示 idle。
12. 能力表：Phase 1 后加 `teamObservation: true`；Phase 2 实机通过后加 `teamUnattendedWake: true`（或把 `unattendedTurns` 的读数按 team 场景重测）。未测项保持 false 并写 not-evaluated。

## AC

### Phase 1

- [ ] fake codebuddy 发出 `team_created` / `member_status_change`（含 `parentToolCallId`）/ `team_busy` / `team_idle` / `team_deleted`，判据断言 driver 记录 team 状态并通过 reading 暴露；team 帧在没有 active turn 时也不丢。
- [ ] fake 发出带 `codebuddy.ai/memberEvent` 的 `tool_call` / `tool_result` / `agent_message_chunk`，判据断言 normalized message 带 `parentToolUseId` 和 `subagent` 元数据；前端 `normalizedToChatMessages` 把行折进 `Agent` 容器（复用现有 `SubagentPanel`）。
- [ ] fake 发出 `<teammate-message teammate_id="worker" summary="...">` 用户 chunk，判据断言它被解析成 worker 消息（from/summary），不是普通用户文本。
- [ ] fake 发出带 `isTeamMember` / `memberName` / `agentColor` 的 permission request，判据断言 approval card/reading 带成员归属。
- [ ] session synchronizer 对带 `teamContext` / `parentSessionId` 的 transcript 不建 Cloudpit session；负 fixture 断言不会出现在列表。
- [ ] 回归：现有 codebuddy normalizer/driver/permission/session 测试全绿；`npm run typecheck` exit 0；architecture-ratchet / server-import-cycle-budget 全绿。

### Phase 2

- [ ] fake codebuddy 在无 active turn 时发出 `codebuddy.ai/turn` phase started、若干 `agent_message_chunk`、phase ended；判据断言 driver 只打开一个 unattended run、帧转发到该 run、ended 后只 settle 一次、没有重复 complete。
- [ ] 有 active turn 时同一帧序列不得开第二个 run；`CODEBUDDY_ACP_BUSY` 回归不变。
- [ ] `team_busy` / `team_idle` 驱动 dock/activity 状态；teammate 在跑时 reading 不是 idle。
- [ ] 真实 codebuddy 2.190.0 隔离 HOME + 凭据：lead 建 team、spawn worker、worker 发消息、lead idle 后被唤醒；判据/Evidence 贴出 raw ACP 帧、pid、unattended runId、最终回复。仅 fake 绿不算 Phase 2 通过。
- [ ] 能力表：Phase 1 的 `teamObservation`、Phase 2 的 `teamUnattendedWake` / `unattendedTurns` 只在有对应读数时置 true；未测项 false + not-evaluated。
- [ ] 负控制：删掉 teamUpdate 解析 → roster 臂红；删掉 memberEvent parent 映射 → 归属臂红；删掉 turn-fence 处理 → unattended 臂红。恢复后全绿并记录变异 diff。

## DoD

在隔离 Cloudpit 实例 + 真实 codebuddy 2.190.0 上完成一次真实 team：

1. lead 创建 team，页面出现 team roster（成员名/颜色/状态）；
2. worker 的工具行出现在 `Agent` 容器的 `SubagentPanel` 时间线里，带 worker 归属；
3. worker 发消息后，页面显示“来自 worker”的消息，不是用户消息；
4. lead 在 idle 后被 worker 消息唤醒，Cloudpit 打开一个 unattended run，lead 的回复可见，run 只 settle 一次；
5. team busy 时 dock 显示 busy，team idle 后恢复；
6. 侧栏没有多出 teammate 会话；
7. 关闭 host 后 team 目录按默认策略清理（或按 `CODEBUDDY_TEAMS_PERSIST` 保留），无残留进程。

贴出 raw ACP 帧、runId、pid、截图/日志、`npm run typecheck` 与针对性测试读数。生产 :3001 不重启、不改 env。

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
