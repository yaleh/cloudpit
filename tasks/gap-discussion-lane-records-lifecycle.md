---
id: gap-discussion-lane-records-lifecycle
title: 讨论记录与生命周期：来源会话/原始锚点多讨论，结束只改活跃状态，打开/收回可逆
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-475
depends_on:
  - gap-discussion-lane-read-only-anchor
---
## Proposal

在讨论服务端骨架上补齐记录与生命周期，不涉及 UI。讨论必须保存来源会话、原始锚点、独立会话 id、只读属性与活跃状态；同一主线可有多个锚点，同一锚点可有多条讨论；结束讨论只改变活跃状态并保留历史，继续讨论恢复原上下文；侧栏可见性与活跃状态解耦，收回不删除、不改变只读。记录存储使用讨论模块自己的 store，不改现有 sessions DB schema，避免与其它任务的文件重叠。

## Plan

1. 新增 `server/modules/discussions/discussion-records.ts`：讨论记录类型与持久化（创建、按来源会话/锚点列出、读取、更新活跃状态与可见性）；记录来源会话、原始锚点、fork 会话 id、active/ended、sidebarVisible。
2. 新增 `server/modules/discussions/discussion-lifecycle.ts`：`endDiscussion`、`continueDiscussion`、`openInMain`/`returnToLane`；只改状态，不删除历史、不给讨论加写权限。
3. 新增 `server/modules/discussions/tests/discussions-records-lifecycle.test.ts`：多锚点/多讨论互不覆盖；结束→继续保持同一上下文；收回侧栏可见性不改变只读与历史；重复打开/收回幂等。
4. 不改 UI；改动只限 Touches。

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-records-lifecycle.test.ts` 退出码 0，tests>0、fail=0。
- [x] AC2 测试覆盖：同一主线两个锚点各一条讨论、同一锚点两条讨论、结束/继续、打开/收回；各记录 id 与锚点可区分。
- [x] AC3 负对照：把结束实现成删除、或让收回改变只读属性，测试必须红；记录两臂。
- [x] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only develop...HEAD` 只含 Touches。

## DoD

- 真实落地：记录可持久化并从 store 读回；结束只改活跃状态，历史仍可读；继续恢复原讨论；打开/收回可逆且幂等。
- 不修改现有 sessions schema；不新增写权限；改动范围与 Touches 一致。

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-records-lifecycle.test.ts` → tests 6, pass 6, fail 0, cancelled 0, exit 0.
- AC2: the criterion asserts one main line with two anchors (one discussion each), one anchor with two discussions, end→continue on the same record, and open/return; record ids are distinct and `listByAnchor(sourceSessionId, anchorId)` keeps the groups apart (including the same anchor id under another source session).
- AC3: two negative controls are recorded as test diagnostics — an end implemented as deletion reds the `must still be readable` invariant; a return that clears read-only reds the `read-only` invariant — while both positive arms pass over the real store.
- AC4: `npm run typecheck` exit 0; `npm run lint` exit 0; `npx oxlint server/modules/discussions` exit 0. Task-authored delta vs the merge target `goal/GOAL-057` (`git diff --name-only goal/GOAL-057...HEAD`) is exactly the three new source/test files plus this task file. The literal `git diff develop...HEAD` additionally lists AC-472's routing-probe commits (`docs/evidence/goal-branch-routing-probe.md`, `scripts/verify-goal-branch-routing.mjs`, `scripts/verify-goal-branch-routing.test.mjs`, `tasks/gap-goal-branch-routing-probe.md`); those are inherited from the goal branch base (AC-472 is intentionally goal-only) and are not changes authored by this task. The anti-drift gate against `goal/GOAL-057` reports 4/4 files within Touches.
- DoD: records persist and read back from a fresh store over the same directory; ending leaves the record readable with its source/anchor/fork id; continuing reuses the same record; open/return are reversible and idempotent; no sessions DB schema is touched and `readOnly` is absent from the mutable patch surface.
- Ratchet repair (2026-11-30, round 2): the new `modules/discussions` directory is a LEAF (imports only `server/shared/**` and itself; no modules-peer edge, no SCC), so it is registered as a recorded change in `server/shared/tests/cloudpit-goal-exit-gate.test.ts` (`GATE_DIRECTORY_PIN`) and `server/shared/tests/cloudpit-goal-exit-gate.baseline.json` (`moduleDirectories` + note) together. `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts` → tests 3, pass 3, fail 0; reading `measured=107 frozen=108 extra=[] baselineOutsidePin=[]`.
- Ratchet repair (2026-11-30, round 2): `discussion-records.ts` no longer holds module-level mutable state — `PATCH_KEYS` was a module-level `new Set(...)` and is now a frozen readonly list with an `isPatchKey` type guard. `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → tests 6, pass 6, fail 0 (no `moduleMutableState` entry for the new file).
- `server/modules/providers/tests/provider-models.service.test.ts` (`the predefined Codex catalog equals the packaged CLI account catalog`) was red in the same round: the signed-in Codex account now exposes `gpt-6.2-astra`/`gpt-6.2-sol`, while `CODEX_PREDEFINED_MODELS` has 8 entries. This is external account-catalog drift, not caused by this task (this task touches no provider code); it is in the goal baseline red set (fan-in `added=` names only the two ratchets).

该轴仍暗,理由:本任务只新增讨论记录存储与生命周期模块及其判据，未运行 archguard 的 L_D/L_G 探针，没有周期/分层量化读数可记。

## Touches

- server/modules/discussions/discussion-records.ts (new)
- server/modules/discussions/discussion-lifecycle.ts (new)
- server/modules/discussions/tests/discussions-records-lifecycle.test.ts (new)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-discussion-lane-records-lifecycle.md

## Blocker

**2026-11-29T15:58:26.834Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: moduleMutableState server/modules/discussions/discussion-records.ts 基线外→1 — 基线外的文件模块级可变状态必须为 0 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：5f4cd467-3dd7-4b36-a8e0-83e592660a32
