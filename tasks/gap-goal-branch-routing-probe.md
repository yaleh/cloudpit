---
id: gap-goal-branch-routing-probe
title: Goal branch 路由探针：不产生业务代码，确认任务 merge target 为 goal/GOAL-057 而非 develop
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-472
---
## Proposal

本任务只验证 goal branch 路由，不产生业务代码。隔离验收环境已作为独立任务落地在 develop；GOAL-057 已激活，`goal/GOAL-057` 已从 develop 创建。本任务带顶层 `goal_ac: AC-472`，用来验证 `task → AC → GOAL` 链路确实把 merge target 指向 `goal/GOAL-057`，而不是回退到 develop。

验证方法：`scripts/verify-goal-branch-routing.mjs` 读取主检出 `.quay/worker-round.jsonl` 中本任务最近一次 dispatch 的 `merge_targets`，要求等于 `goal/GOAL-057`；读取 `docs/evidence/goal-branch-routing-probe.md` 的 `mergeTarget` 行并要求一致；`--require-landed` 时再用 git 证明证据提交是 `goal/GOAL-057` 的祖先且不是 develop 的祖先。任何不匹配都打印具体原因并非零退出，不把「路由到 develop」改写成成功。

边界：不改产品代码、不改现有路由实现；如果观测到 merge target 是 develop，停止并 park needs-human，把观测到的 target、轮次与原因写清楚，不通过改任务字段掩盖。

## Plan

1. 新增 `scripts/verify-goal-branch-routing.mjs`：参数 `--goal`、`--task`、`--evidence`、`--main-root`、`--require-landed`、`--json`。默认主检出通过 `git worktree list --porcelain` 的第一个 worktree 推导；只读 `.quay/worker-round.jsonl` 尾部窗口，取最近一条含该 task 的 `merge_targets[task]`；校验证据文件中的 `mergeTarget=<expected>`；`--require-landed` 时用 `git log -1 --format=%H -- <evidence>` 取证据提交，要求 `git merge-base --is-ancestor <sha> goal/<goal>` 成功且对 develop 失败；失败路径逐条打印 stderr 原因。
2. 新增 `scripts/verify-goal-branch-routing.test.mjs`：用临时主根与合成 worker-round/证据覆盖匹配、不匹配、证据缺失三种情况；显式 `node --test` 执行，不依赖默认 suite 派发。
3. 新增 `docs/evidence/goal-branch-routing-probe.md`：记录 `task=`、`goal=`、`mergeTarget=goal/GOAL-057`、`workerRound=`、`observedAt=`，并注明本任务不产生业务代码。
4. 改动只限下方 Touches；不修改任何 `server/`、`src/`、`shared/` 产品代码。

## AC

- [x] AC1 `node --test scripts/verify-goal-branch-routing.test.mjs` 退出码 0，tests>0、fail=0；覆盖匹配、不匹配、证据缺失三种夹具。
- [x] AC2 在工作树执行 `node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --json` 退出码 0；输出 `ok=true` 且 `mergeTarget=goal/GOAL-057`；`docs/evidence/goal-branch-routing-probe.md` 含该 `mergeTarget` 行；主检出 `.quay/worker-round.jsonl` 中本任务最近 dispatch 的 `merge_targets` 为 `goal/GOAL-057`。
- [x] AC3 `npm run typecheck` 与 `npm run lint` 退出码 0；新 `.mjs` 落在 `scripts/tsconfig.json` 的 strict + checkJs 约束内。
- [x] AC4 无业务代码：`git diff --name-only develop...HEAD` 只含本任务 Touches 的四个路径；`git status --porcelain` 为空。

## DoD

- 探针任务被合入 `goal/GOAL-057`（不是 develop）；证据文件与 worker-round 双证据可重读；goal AC-472 随后变绿。
- 真实落地不是「脚本存在」：要求任务确实被路由到 goal 分支并落地，且 `--require-landed` 的 git 归属检查通过。
- 若 merge target 观测为 develop，不得强推或改写证据；park needs-human，写清观测到的 target、轮次、原因与恢复命令。
- 回归：AC1–AC4 全绿；不改变产品行为。

## Touches

- scripts/verify-goal-branch-routing.mjs (new)
- scripts/verify-goal-branch-routing.test.mjs (new)
- docs/evidence/goal-branch-routing-probe.md (new)
- tasks/gap-goal-branch-routing-probe.md

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只新增 scripts 探针与 docs 证据，不触碰 src/server/shared 模块图，无 L_G/L_D 读数。
