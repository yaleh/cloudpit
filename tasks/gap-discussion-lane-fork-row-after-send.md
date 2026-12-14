---
id: gap-discussion-lane-fork-row-after-send
title: 讨论发送后 fork 会话泄漏为普通侧栏行：把 0357a7484 的 fork 抑制补丁移植到 goal，并加真实发送回归断言
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-477
---
## Proposal

讨论发送接通后暴露一个侧栏契约回归：provider-native fork 会话会被 session scanner 当成普通会话索引。实测候选 `1c5f93c97b7a7aac70bc8a30f68887a65d1eed6b` @ `http://127.0.0.1:30724`：从 fixture 主会话创建讨论 `aa39f728-…`，在讨论 composer 真实发送一次后，侧栏出现普通会话行 `/session/6fbb4f75-…`；`GET /api/discussions/by-session/aa39f728-…` 返回该 discussion 的 `providerSessionId` 恰为 `6fbb4f75-…`。也就是说侧栏把 fork 暴露成了可编辑主会话。

根因：goal 分支缺少 fork 抑制补丁。`git grep suppressForkSession goal/GOAL-057 -- server/` 为 0 命中；该补丁只存在于停车的任务分支 `0357a7484`：

`git diff goal/GOAL-057 0357a7484 -- server/http-routes-wiring.ts server/modules/discussions/discussion.routes.ts server/modules/providers/list/claude/claude-session-synchronizer.provider.ts server/shared/ports/discussion-fork-sessions.port.ts`

约 4 文件、+105/−12，含新 `discussion-fork-sessions.port.ts`。本任务把该行为移植到当前 goal tip，并补“发送后 fork 行不可见”的回归断言。绑定 AC-477（侧栏收纳）并复跑 AC-480 的 wiring 判据。

## Plan

1. 以 `0357a7484` 的四个文件 diff 为参考，把行为移植到当前 `goal/GOAL-057` tip，而不是照抄旧树：composition root 安装 fork-session 抑制；创建讨论时抑制；**每次 `startOrResume` / 发送后 fork jsonl 落盘时也要抑制**（创建时 fork 尚未有 transcript，单靠创建时抑制不足以覆盖本回归）。
2. 两个 synchronizer 入口都跳过讨论 fork 转录；侧栏普通会话列表不得出现 fork provider id，导航目标只能是 discussion app id。
3. 测试：新增/更新回归用例，模拟“创建讨论 → fork 转录在发送后出现 → scanner 跑一轮”，断言 fork id 不在普通会话列表、app id 仍可解析；负控：移除抑制后该用例必须红。
4. 复跑既有判据：`discussion-send-path`、`discussions-routes`、`session-synchronizer-exclusions`、`chat-control-send`；`npm run typecheck` exit 0。
5. 真实候选检查可留给 `gap-discussion-lane-final-candidate-mcp-recheck`；本任务至少用受控/集成测试覆盖发送后 fork 不泄漏。若自行起测试服务，用完立即停止并确认无 listener 残留。

## AC

- [x] 发送（或 `startOrResume`）使 fork 转录落盘后，普通会话列表不含 fork provider id，也不存在指向它的侧栏行；discussion app id 仍是唯一路由。`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-synchronizer-exclusions.test.ts server/modules/discussions/tests/discussions-send-path.test.ts` exit 0。
- [x] 新增回归用例覆盖“发送后才出现 fork”的时序；负控实测：移除抑制注入时该用例必须红，恢复后绿。
- [x] `discussions-routes`、`chat-control-send` 等既有判据全绿；`npm run typecheck` exit 0。
- [x] 无新聚合层、无新增目录；两个 synchronizer 入口都跳过 fork 转录。
- [x] 若本任务启动过任何隔离实例，退出前已停止并确认 30723/30724/20045 未被复用、无 listener 残留。

## DoD

- 在真实应用树中，创建讨论并真实发送一次后，侧栏只显示来源主会话与 Discussions 集合，没有 provider fork 行；discussion app id 的 URL 保持稳定。
- 抑制逻辑在 goal 分支上存在，且由回归测试与负控钉住。
- 证据使用仓库相对路径；不记录凭据；不停止/不复用旧实例。

## ADR-007 暗轴记录

- L_G server import cycles=0（server-import-cycle-budget 实测 (j)/(k) 全绿，16/16 pass，2026-12-14；复用既有 shared/ports 缝，不新增目录边）

## Touches

- server/http-routes-wiring.ts
- server/modules/discussions/discussion.routes.ts
- server/modules/providers/list/claude/claude-session-synchronizer.provider.ts
- server/shared/ports/discussion-fork-sessions.port.ts (new)
- server/modules/providers/tests/session-synchronizer-exclusions.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/modules/discussions/tests/discussions-routes.test.ts
- server/modules/discussions/tests/discussions-send-path.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-discussion-lane-fork-row-after-send.md

## Blocker

**2026-12-14T03:25:56.442Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 101088 exceeds the 100983-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=lint,server/modules/providers/tests/provider-runtime-contract.test.ts,lint,server/modules/providers/tests/provider-runtime-contract.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：335029e7-9d38-4a76-a273-6d733554aab1
