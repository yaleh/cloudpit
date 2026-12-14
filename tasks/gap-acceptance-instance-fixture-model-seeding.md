---
id: gap-acceptance-instance-fixture-model-seeding
title: 验收夹具模型注入：--fixture-model 同时写入 fixture session 行，并移植
  --provider-env-file，避免讨论 launch 回落 claude-opus-5-5
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-474
---
## Proposal

最终候选的真实发送需要一个可用 provider，但当前验收脚本只把 `--fixture-model` 写进 fixture transcript，没有写入 scanner 创建的 session 行。实测候选 `1c5f93c97…` @ `127.0.0.1:30724`：fixture session `4a8e2ba3-…` 的 `sessions.model` 为 `null`；讨论创建后 `launch.model` 为空，provider 回落 `claude-opus-5-5`，本地 gateway 以 `Invalid model name` 400 拒绝。这正是已记录的 acceptance-instance recipe 陷阱。

同时，`--provider-env-file` 的 secret-safe 注入只存在于停车的 `gap-discussion-lane-ac6-local-gateway-refusal` 分支（worktree HEAD `1c5f93c97`），尚未合入 goal；没有它，隔离候选无法使用本地 gateway。

本任务把验收 harness 补完整：`--fixture-model` 同时写入 session 行；`--provider-env-file` 移植到 goal；handoff 记录可复现步骤。

## Plan

1. 以 `git diff goal/GOAL-057 1c5f93c97 -- scripts/acceptance-instance.mjs scripts/acceptance-instance.test.mjs` 为参考，把 `--provider-env-file`（0600、键白名单、fail-closed）移植到当前 goal tip。
2. 在 `ensureFixtureApi` 确认 fixture session 出现后，用 better-sqlite3 把 `sessions.model`（以及 `model_provider_id` 若需要）写成 `fixtureModel`；幂等，只更新该 session 行。DB 路径为 `<stateRoot>/cloudpit/auth.db`。不得把 key 写入 DB/证据。
3. 在 `scripts/acceptance-instance.test.mjs` 补测试：临时 DB 中插入 session 行，调用 seeding 后 `model` 等于 `--fixture-model`；缺省时不改写；provider env file 的 0600/未知键/非法 URL 的 fail-closed 用例保留。
4. 更新 `docs/evidence/discussion-lane-acceptance-handoff.md`：state dir 必须放 worktree 内、`--fixture-model` 显式给模型、`--provider-env-file` 的键白名单与权限，不记录凭据值。
5. 若自行起候选做验证，用完立即停止；确认 30723/30724/20045 未被复用、无 listener 残留。

## AC

- [x] `node --test scripts/acceptance-instance.test.mjs` exit 0，且新增用例断言 `--fixture-model v4.1flash-anthropic` 后 fixture session 行的 `model` 为该值（不是 `null`）。
- [x] 讨论创建后 `launch.model` 取到 fixture model，不再回落 `claude-opus-5-5`（受控测试或一次真实候选读数）。
- [x] `--provider-env-file` 已落地：0600、仅 `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`、缺文件/权限不对/未知键/非法 URL 均 fail closed；证据只记变量名与 endpoint。
- [x] handoff 记录上述 recipe；不含任何 key/token/密码。
- [x] 无服务残留；不停止、不复用旧实例 30723/30724/20045。

## DoD

- 用 `--fixture-model v4.1flash-anthropic` + `--provider-env-file` 从 goal tip 起一个隔离候选，fixture session 行带正确 model，讨论发送到达本地 gateway 且不被 `Invalid model name` 拒绝。
- 证据使用仓库相对路径；凭据值不落盘；handoff 可被下一次验收直接照着复跑。

## Evidence

- AC1: `node --test scripts/acceptance-instance.test.mjs` → tests 14, pass 14, fail 0.（`--fixture-model` 用例读回 `sessions.model = v4.1flash-anthropic`）
- AC2 受控读数：fixture session 行写入后在 `scripts/acceptance-instance.test.mjs` 中按产品读取链断言 `session_id → model`；产品侧 `server/modules/discussions/discussion.routes.ts` 的 `resolveSourceSession()` 返回 `model: row.model`，`server/modules/discussions/discussion-lane.service.ts` 将其编进 launch。缺省（不带 `--fixture-model`）时该行保持 `NULL`，transcript 仍为默认模型。
- AC3: `provider-env-file` 用例覆盖 0600、三键白名单、缺文件、相对路径、未知键、重复键、非法 URL、URL 内嵌凭据、空值、空文件；`instance.json` 只出现 `{variables, endpoint}`，不出现凭据值；stub server 只在 unit 内记录变量存在性与 SHA-256。
- AC4: `docs/evidence/discussion-lane-acceptance-handoff.md`（recipe，仅变量名/endpoint 占位，不含凭据值）。
- AC5: 收尾检查 `30723/30724/20045` 无 listener，`cloudpit-acceptance*` 无残留 unit；测试内 stub 单元 stop 后 residuals 全 0，未触碰旧实例。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只改 scripts/ 验收工具与证据文档，不触碰 src/server 包边界或目录结构，L_D/L_G 无新读数。

## Touches

- scripts/acceptance-instance.mjs
- scripts/acceptance-instance.test.mjs
- docs/evidence/discussion-lane-acceptance-handoff.md
- tasks/gap-acceptance-instance-fixture-model-seeding.md

## Blocker

**2026-12-14T03:16:04.504Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-live-mirror.test.ts:   AssertionError [ERR_ASSERTION]: the renamed process registers as the user's rung, the one a host-source frame lands as (nameSource="auto") [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/modules/providers/tests/claude-resident-name-live-mirror.test.ts,server/modules/providers/tests/claude-resident-name-live-mirror.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：f0989b29-6ee4-4458-8526-6bf84483769a
