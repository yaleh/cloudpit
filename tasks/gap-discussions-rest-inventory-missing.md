---
id: gap-discussions-rest-inventory-missing
title: discussion lane 的 /api/discussions mount 未进 REST inventory —— develop 上
  shared-instance / entry-audit / permission-ratchet 三处确定性红
status: ready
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

- [ ] AC1（能取假）：`shared-instance-rest.test.ts` 11/11 pass，inventory 行覆盖 `/api/discussions`；贴 tests/pass/fail。
- [ ] AC2：`entry-audit.mjs --check` exit 0 且输出 `rest=51`；`permission-ratchet.mjs --check` exit 0 且输出 `117 entries`；两个 `.test.mjs` 全绿。
- [ ] AC3（负控制）：临时删除 `/api/discussions` 行 ⇒ 两条 checker 都红并点名该 mount；恢复后绿（证明不是恒绿）。
- [ ] AC4：`tsc --noEmit -p server/tsconfig.json` exit 0；scoped 门 + 机械 fan-in 绿。

## Definition of Done

- AC1–AC4 全绿；develop 上两条 checker 与测试恢复绿；land 到 develop。

## Touches

- server/modules/auth/shared-instance/rest-inventory.ts
- docs/security/shared-instance-entry-inventory.json
- scripts/shared-instance/tests/entry-audit.test.mjs
- scripts/shared-instance/tests/permission-ratchet.test.mjs
- tasks/gap-discussions-rest-inventory-missing.md
