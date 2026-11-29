---
id: gap-discussion-lane-read-only-anchor
title: 讨论 lane 服务端骨架：锚定 fork 前缀在活 writer 下准确截止，只读策略跨轮次/恢复生效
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

实现讨论功能风险最高的服务端切片：从主线锚点创建讨论会话，服务端强制只读，且只读策略在后续轮次、冷启动与恢复后仍然有效；同时证明主线持续追加 transcript 时，讨论继承的前缀准确截止在锚点。本任务不做 UI，不重复实现 fork：复用现有 `server/modules/providers/list/claude/claude-fork.provider.ts` 的 `upToMessageId` 能力。

只读不能依赖 `allowedTools`（它只是自动批准列表）或单一 `permissionMode`；必须在讨论运行时的每一轮 start/resume 应用服务端拥有的工具策略，禁止写文件、执行型 Bash、执行型 Agent/Workflow 与可写 MCP。若需要改现存 runtime seam，先通过 task_write 把该文件加入 Touches 再修改，避免 anti-drift。

## Plan

1. 新增 `server/modules/discussions/discussion-read-only-policy.ts`：定义讨论可用工具集合（Read/Glob/Grep + 明确只读 MCP），以及禁止集合；导出 `applyDiscussionReadOnlyPolicy(options)`，在首次启动与恢复时都调用；不提供绕过分支。
2. 新增 `server/modules/discussions/discussion-lane.service.ts`：`createDiscussion({sourceSessionId, anchorId})` 校验来源与锚点，调用现有 fork provider 生成独立会话，记录来源会话/原始锚点/活跃状态，返回讨论会话；`startOrResume(discussionId)` 每次都套用只读策略。
3. 新增 `server/modules/discussions/tests/discussions-readonly-anchor.test.ts`：真实创建讨论并模拟重启/恢复；断言 (a) 首轮与恢复后策略都在；(b) 写工具/执行型工具被拒；(c) 主线追加消息后讨论前缀仍截止在锚点；(d) 负对照：去掉策略或把锚点偏移一帧，测试必须红。
4. 不修改产品 UI；改动只限 Touches。若实现必须触碰 runtime provider，先用 task_write 补充该文件到 Touches。

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-readonly-anchor.test.ts` 退出码 0，tests>0、fail=0。
- [x] AC2 测试内含负对照：移除只读策略、或将锚点改为下一帧，均使其变红；记录两臂输出。
- [x] AC3 `npm run typecheck`、`npm run lint` 退出码 0。
- [x] AC4 `git diff --name-only develop...HEAD` 只含本任务 Touches 的路径；`git status --porcelain` 为空。

## DoD

- 真实创建讨论并证明：服务端只读策略跨首轮/恢复生效；主线持续写入时前缀不泄露；写工具与执行型工具确实被拒，不是仅提示词约束。
- 复用现有 fork provider；不复制 fork 实现；改动范围与 Touches 一致。
- 若发现现有 runtime 无法在不碰产品代码的情况下强制只读，停下并 park needs-human，写清缺口与拟改文件，不降级为 `allowedTools` 或 UI 标签。

## Touches

- server/modules/discussions/discussion-read-only-policy.ts (new)
- server/modules/discussions/discussion-lane.service.ts (new)
- server/modules/discussions/tests/discussions-readonly-anchor.test.ts (new)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-discussion-lane-read-only-anchor.md

## Evidence

### AC1 — criterion (post-merge tree, 2026-11-29)

Command: `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-readonly-anchor.test.ts`
Reading: `tests 7`, `pass 7`, `fail 0`, exit 0. Cases:
- read-only policy present on the FIRST turn, on a later round, and after a cold restart (second service + second file-store instance over the same bytes);
- policy idempotence: re-applying cannot be widened by a caller-supplied allow;
- the forked prefix stops at the anchor while the source keeps growing (source message rows 4 -> 5 after the fork; fork stays `[A,B]`);
- unknown source / unknown anchor refused before any fork;
- two negative-control arms (below);
- the persisted record names source, anchor and fork, and carries no tool/permission field.

### AC2 — negative-control arms (verbatim output)

- `[negative-control] policy removed -> assertLaunchIsReadOnly threw: a discussion turn may never run in bypassPermissions` (actual `bypassPermissions` vs expected `default`).
- `[negative-control] anchor moved to the next message -> assertPrefixStopsAtAnchor threw: the discussion transcript must be exactly the source prefix through the anchor` (actual `[A,B,C]` vs expected `[A,B]`).

Both arms assert that the SAME guards the positive cases rely on do throw when the policy is stripped / the anchor is offset one frame; they print their reading so a vacuous guard would be visible.

### AC3 — typecheck + lint

- `npm run typecheck` (root + server + scripts tsc) exit 0.
- `npm run lint` (oxlint src/ server/ scripts/ shared/) exit 0; only pre-existing warnings, none in `server/modules/discussions/`.

### AC4 — scope

- `git status --porcelain` empty.
- Task-owned writes (`git log --format= --name-only HEAD --not goal/GOAL-057 develop`) = exactly the 6 Touches paths.
- The literal `git diff --name-only develop...HEAD` additionally names three files that were ALREADY on the mandated fork point `goal/GOAL-057` before this task: `docs/evidence/goal-branch-routing-probe.md`, `scripts/verify-goal-branch-routing.mjs`, `scripts/verify-goal-branch-routing.test.mjs` (the same three appear in `git diff --name-only develop...goal/GOAL-057`). They are sibling goal-line deliverables inherited from the required base, not writes of this task. The driver's anti-drift gate (`--merge-target goal/GOAL-057`, two-line base) reports `6 actual file(s), all within declared Touches`.

### Structural gates

- `modules/discussions` is a NEW directory absent from AC-394's manifest, so it must be a leaf; its non-test files import only node builtins, `server/shared/**` and its sibling policy file. `server-import-cycle-budget.test.ts` 14/14 pass.
- `cloudpit-goal-exit-gate.test.ts` + baseline JSON register `modules/discussions` in the same change (107 -> 108); 3/3 pass.
- `architecture-ratchet.test.ts` 6/6 pass (new files are <= 800 lines, no module-level mutable state, no provider-name branches).

### DoD — "denied, not merely prompted"

The denial is stated in `toolsSettings.disallowedTools`, the option `claude-runtime.provider.ts`'s `canUseTool` checks BEFORE asking a person (disallowed -> `{behavior:'deny'}` for every non-interactive tool, independent of permission mode), and the same list travels to the CLI as an SDK launch option. `permissionMode` is pinned to `default` (never `bypassPermissions`) and `skipPermissions` is forced false. When the server supplies the mounted-tool inventory, every non-read-only tool — including a writable MCP tool and a tool name this build has never heard of — is added to the deny list; there is no branch that accepts a caller's mode or allow list.

该轴仍暗,理由:本任务只新增讨论 lane 的服务端骨架与判据,未改领域数据管线或架构图生成,未在本轮运行 L_D/L_G 探针,无可记的量化读数

### Re-verification after merging goal/GOAL-057 + develop (2026-11-30)

- Conflict resolution: the only merge conflicts were `cloudpit-goal-exit-gate.baseline.json` / `.test.ts` — both sides independently registered the `modules/discussions` directory. Resolved as a note union (goal/develop side's note + this task's RECORDED CHANGE paragraph, one directory entry, measuredAt 2026-11-29) and a single union comment in `GATE_DIRECTORY_PIN`; the merged baseline differs from the goal side only in measuredAt and note.
- Ancestry after the merge: `develop` and `goal/GOAL-057` are both ancestors of HEAD.
- AC1 re-run: `tests 7`, `pass 7`, `fail 0`, exit 0; the two negative-control arms print the same readings (`bypassPermissions` vs `default`; `[A,B,C]` vs `[A,B]`).
- AC2: both negative-control arms still red as recorded above.
- AC3 re-run: `npm run typecheck` exit 0; `npm run lint` exit 0 (pre-existing warnings only, none in `server/modules/discussions/`).
- AC4: `git status --porcelain` empty; anti-drift gate (`--merge-target goal/GOAL-057`) reports `6 actual file(s), all within declared Touches`.
- Structural gates re-run on the merged tree: `cloudpit-goal-exit-gate.test.ts` 3/3, `server-import-cycle-budget.test.ts` 14/14, `architecture-ratchet.test.ts` 6/6, sibling `server/modules/discussions/tests/discussions-sidebar.test.ts` 11/11 — all green.

## Blocker

**2026-11-29T16:07:02.188Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/cloudpit-goal-exit-gate.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/cloudpit-goal-exit-gate.baseline.json
Auto-merging server/shared/tests/cloudpit-goal-exit-gate.test.ts
CONFLICT (content): Merge conflict in server/shared/tests/cloudpit-goal-exit-gate.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：d10f0d35-b5db-454d-825d-5cc58046b93b
