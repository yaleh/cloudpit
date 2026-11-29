---
id: gap-discussion-lane-acceptance-package
title: 讨论 lane 人工验收包：goal 分支候选独立启动、真实浏览器截图与候选记录（不代写人工通过）
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-478
depends_on:
  - gap-discussion-lane-app-integration
---
## Proposal

为人工验收准备一个可复现的候选包，不代替用户做通过决定。复用已落地的隔离验收环境（`scripts/acceptance-instance.mjs`）从 `goal/GOAL-057` 的候选 worktree 构建并启动独立实例，真实浏览器登录 fixture 用户、打开 fixture 项目/会话，采集截图与候选 SHA/构建身份，写入候选记录；实例随后停止。用户通过后由人写入 `docs/evidence/discussion-lane-human-acceptance.json`（AC-478），执行者不得预填或代写。

## Plan

1. 新增 `scripts/verify-discussion-lane-acceptance.mjs`：参数 `--worktree`（必须是 goal 分支 worktree）、`--out`；调用 `acceptance-instance.mjs start/status/stop`，记录 candidate SHA、buildSha、URL/port/unit、真实浏览器登录与 fixture 会话截图；输出 `docs/evidence/discussion-lane-candidate.md`，明确“未人工通过”。
2. 新增 `scripts/verify-discussion-lane-acceptance.test.mjs`：用合成/桩覆盖参数校验、证据字段、失败清理；不启动真实服务。
3. 在 goal/GOAL-057 worktree 真实跑一次，记录候选与截图路径；不写 `discussion-lane-human-acceptance.json`。
4. 不改产品代码；只新增脚本、测试与证据文档。

## AC

- [ ] AC1 `node --test scripts/verify-discussion-lane-acceptance.test.mjs` 退出码 0，tests>0、fail=0。
- [ ] AC2 在 `goal/GOAL-057` worktree 真实运行 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json` 退出码 0；记录 candidate SHA、buildSha、URL/port/unit、真实浏览器截图路径；`docs/evidence/discussion-lane-candidate.md` 存在且明确“等待用户人工验收”。
- [ ] AC3 证据不包含 `discussion-lane-human-acceptance.json` 的 approved 记录；执行者不得代写 AC-478。
- [ ] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only develop...HEAD` 只含 Touches。

## DoD

- 真实候选可访问：用户拿到 URL、测试账号与截图，可在隔离实例上实际使用；候选 SHA 与实际 `/health` buildSha 一致。
- 不把自动化截图或脚本通过当作人工通过；AC-478 仍红，等待用户明确结论。
- 失败时只清理本实例资源；改动范围与 Touches 一致。

## Touches

- scripts/verify-discussion-lane-acceptance.mjs (new)
- scripts/verify-discussion-lane-acceptance.test.mjs (new)
- docs/evidence/discussion-lane-candidate.md (new)
- tasks/gap-discussion-lane-acceptance-package.md
## Needs-Human

**执行 2026-11-29T15:42:46.257Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：unsatisfiableUnannotatedAc=[AC3 证据不包含 `discussion-lane-human-acceptance.json` 的 approved 记录；执行者不得代写 AC-478。]（连续 3 轮被结构上不可派的拦截挡住 ⇒ 作者/人改写；⛔ 不派 fix worker）
