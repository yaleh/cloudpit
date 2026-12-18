---
id: gap-discussions-rest-inventory-missing
title: discussion lane 的 /api/discussions mount 未进 REST inventory —— develop 上
  shared-instance / entry-audit / permission-ratchet 三处确定性红
status: done
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
**type:** execution

## Proposal

GOAL-057 的 discussion lane 在 `server/http-routes-wiring.ts:248` 新增了 `app.use('/api/discussions', ...)`，但 MU-04 的 REST inventory 没有对应行。develop `86f89f3a5` 上实测：

- `server/modules/auth/tests/shared-instance-rest.test.ts` → `every /api mount must have an inventory row`，actual `['/api/discussions']`；
- `scripts/shared-instance/entry-audit.mjs --check` → `entry-audit: unregistered rest mount server/http-routes-wiring.ts:248 use("/api/discussions")`；
- `scripts/shared-instance/tests/entry-audit.test.mjs` 的 `restMounts` pin 仍是 49（committed inventory 已 50），`permission-ratchet.test.mjs` 的 `116 entries` pin 也已过期。

`scripts/*.test.mjs` 不在全量 suite 派发内，所以 GOAL-057 suite 没有红；MU-04 fan-in 的 red-file rerun 又跑在主检出的旧树（未含 discussions mount），把这条确定性失败误报成 `rerun-green` 并落地。develop 目前因此是红的。

## Plan

1. `server/modules/auth/shared-instance/rest-inventory.ts` 为 `/api/discussions` 增加行：`GET /` 与 `GET /by-session/:sessionId` 为 read（`sessions.list` / `sessions.detail`）；`POST /` 为 `sessions.create`；`POST /:id/{end,continue,open,return}` 为 `sessions.update`；兜底 `* *` 写 `null`（未分类默认拒绝）。
2. `docs/security/shared-instance-entry-inventory.json` 增加 `rest:/api/discussions`（mixed / allow-read-only / writer），并更新 counts（restMounts +1、total +1、byCategory.rest +1）。
3. 更新 `scripts/shared-instance/tests/entry-audit.test.mjs`（`rest=51`）与 `scripts/shared-instance/tests/permission-ratchet.test.mjs`（`117 entries`）的 pin。
4. 跑 `shared-instance-rest.test.ts`、`entry-audit.test.mjs`、`permission-ratchet.test.mjs`、`tsc --noEmit -p server/tsconfig.json`。

## Acceptance Criteria

- [x] AC1（能取假）：`shared-instance-rest.test.ts` 11/11 pass，inventory 行覆盖 `/api/discussions`；贴 tests/pass/fail。
- [x] AC2：`entry-audit.mjs --check` exit 0 且输出 `rest=51`；`permission-ratchet.mjs --check` exit 0 且输出 `117 entries`；两个 `.test.mjs` 全绿。
- [x] AC3（负控制）：临时删除 `/api/discussions` 行 ⇒ 两条 checker 都红并点名该 mount；恢复后绿（证明不是恒绿）。
- [x] AC4：`tsc --noEmit -p server/tsconfig.json` exit 0；scoped 门 + 机械 fan-in 绿。

## Evidence

实现提交：`b83b58e1d`（分支 `task/gap-discussions-rest-inventory-missing`，基于 develop `6998679a2`）；4 个文件 = rest-inventory.ts、entry inventory、两个 .test.mjs，与 `## Touches` 完全一致（anti-drift 读数：4 actual files，全在声明内）。

- AC1：`npx tsx --test --tsconfig server/tsconfig.json server/modules/auth/tests/shared-instance-rest.test.ts` → `tests 11 / pass 11 / fail 0`；其中 `inventory: every wiring mount is classified and rows agree with the contract` 绿，`docs/security/shared-instance-entry-inventory.json` 含 `rest:/api/discussions`（`server/http-routes-wiring.ts:248`，`app.use('/api/discussions'`）。
- AC2：`node scripts/shared-instance/entry-audit.mjs --check` → exit 0，输出 `entry-audit: 117 entries — rest=51 ws={paths:5,types:18} mcp=38 process=5`；`node scripts/shared-instance/permission-ratchet.mjs --check` → exit 0，输出 `permission-ratchet: 117 entries — classes=middleware,mixed,read,static,write reader-allow=55 overrides=2 unclassified=0`；`node --test scripts/shared-instance/tests/entry-audit.test.mjs scripts/shared-instance/tests/permission-ratchet.test.mjs` → `tests 17 / pass 17 / fail 0`。
- AC3（负控制）：临时从 inventory 删除 `rest:/api/discussions`（117→116）后，`entry-audit --check` → exit 1 `unregistered rest mount server/http-routes-wiring.ts:248 use("/api/discussions")`；`permission-ratchet --check` → exit 1 `entry-audit refused the source/inventory pair: ... unregistered rest mount ... use("/api/discussions")`。从备份字节还原后 sha256 与变异前一致（`738dafe5f2f2c871874aacd8a349f7d734fdf954a7d694dbc2c43caf9af68b91`），两条 checker 复跑 exit 0 —— 非恒绿。
- AC4：`npx tsc --noEmit -p server/tsconfig.json` → exit 0。本任务未声明 scoped command（no-scoped-command-declared），机械 fan-in 由 driver 执行。
- 退出前闸：`anti-drift-touches-check` → `ANTI-DRIFT OK ... 4 actual file(s), all within declared Touches`。`registry-bare-filename-scan --check` 的 exit 1 是 known-sample/canary 自检：本树 `plugin/scripts/quay-deliver.ts` 与 `plugin/scripts/registry-bare-filename-scan.ts` 均不存在（HEAD 与 develop 同样不存在），driver fan-in 对该树判 `not-applicable`；`--check-delta develop` 读数 `scanned=3 refs=0 extra=0`，本 delta 未引入裸文件名引用。

## ADR-007

该轴仍暗,理由:本任务只补 shared-instance REST inventory 的分类、计数与测试 pin，不新增/删除 server 模块依赖边，L_D/L_G 无本任务可归因读数。

## Definition of Done

- AC1–AC4 全绿；develop 上两条 checker 与测试恢复绿；land 到 develop。

## Touches

- server/modules/auth/shared-instance/rest-inventory.ts
- docs/security/shared-instance-entry-inventory.json
- scripts/shared-instance/tests/entry-audit.test.mjs
- scripts/shared-instance/tests/permission-ratchet.test.mjs
- tasks/gap-discussions-rest-inventory-missing.md

## Blocker

**2026-12-18T10:23:39.849Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: fatal: not a git repository (or any parent up to mount point /)
Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).
- run_id：wk-prod-anchor
- session_id：68bd0b03-5b86-44a5-a2fd-3694e06cba18
