---
id: goal-multiuser-default-migration-adr
title: "Draft the multi-user-default migration goal + ADR: unset SHARED_INSTANCE
  means multi-user, single-user is a one-release escape hatch, no
  project/session ACL"
status: ready
labels:
  - goal
  - shared-instance
  - security
  - auth
  - multi-user
  - adr
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Author (do not activate or achieve) the migration decision: multi-user becomes the default and single-user remains a one-release escape hatch. This task produces a draft GOAL, a draft ADR and documentation changes; it changes no runtime code and does not create/activate a goal. GOAL-067 is achieved and its AC-538 explicitly pins the single-user default; do not edit its record. The new ADR declares the supersession.

Context: production `cloudpit-server` already runs `SHARED_INSTANCE=1` on a stale build (dist 17:20 vs source HEAD 19:15). The consent failure is the OAuth inventory gap fixed by the sibling tasks. The new goal must gate the default flip on the six execution tasks and a zero-or-owned client-endpoint backlog.

The goal/ADR must carry:
- Origin: user yale 2026-12-20 decision: fully apply multi-user and replace single-user; no per-user project/session visibility. The model is a shared workspace plus Reader/Writer/Owner role gating; only personal state (tokens, credentials, drafts, preferences, notifications) is isolated. No project ACL, tenant, workspace or Pitlane.
- Default: unset/empty/unknown `SHARED_INSTANCE` => multi-user; `0`/`false` => single-user escape hatch for at least one release. Require an explicit `SHARED_INSTANCE_SESSION_SECRET` (do not rely on the `JWT_SECRET` fallback). Startup preflight: at least one active Owner and a readable DB, else fail closed with the provision command.
- Prerequisites: tasks 1-6 done; the client-endpoint backlog zero or every remaining route hidden/denied with an owner; every shipped Settings/app UI surface either works by role or is hidden; no project/session ACL.
- Migration/rollback: additive DB columns; back up `~/.cloudpit/auth.db` including the WAL; build; maintenance-window restart (the server and all child sessions share a PGID, so restart terminates them); verify Owner/Writer/Reader login, WS, MCP, consent and settings; rollback `SHARED_INSTANCE=0` + restart, tested in an isolated instance; document that the legacy JWT register/login/refresh paths are escape-hatch-only or retired.
- Docs: `docs/security/shared-instance.md`, `docs/operations/shared-instance.md`, README default table; user/data migration steps.
- ADR alternatives: keep opt-in; add project/tenant ACL (rejected as out of scope by the user); consequences and rollback.

## AC

- [x] AC1 `goals/GOAL-070-多用户为默认与单用户逃生开关.md` exists with origin, scope, non-goals (no project/session ACL, no tenant isolation), exit conditions, and each exit condition names a runnable criterion or the providing task (tasks 1-6). Status is draft/inactive; this task does not activate or achieve it.
- [x] AC2 `adr/ADR-008-多用户为默认与单用户逃生开关.md` records the decision, the supersession of GOAL-067 AC-538 and its single-user-default non-goal, alternatives (keep opt-in; tenant ACL), consequences and rollback. GOAL-067's file is not edited.
- [x] AC3 rollout checklist: DB backup including WAL, build, maintenance-window restart with the shared-PGID child-session warning, Owner/Writer/Reader + WS + MCP + consent + settings verification, and a rollback `SHARED_INSTANCE=0` exercised in an isolated instance with evidence.
- [x] AC4 docs/README updated: default value table (unset => multi-user; `0` => single-user escape hatch), explicit session secret, at-least-one-owner preflight, no per-user project/session visibility, legacy JWT disposition.
- [x] AC5 `npm run docs:check` exits 0; `git diff --name-only` contains no server/src runtime file; the goal is not marked active/achieved.
- [x] AC6 the goal lists tasks 1-6 as prerequisites and requires the client-endpoint backlog to be zero or every remaining entry explicitly hidden/denied with an owner before the flip.

## DoD

A human can read one goal and one ADR and decide the migration: why multi-user becomes the default, exactly what must be true before the flip, how to roll out safely, how to roll back, and that project/session visibility remains shared. No code or goal-state changes are made by this task.

## 验证记录

该轴仍暗,理由:本任务只新增 draft GOAL、ADR 与文档，未新增或移动模块或依赖边，没有可比的 L_D/L_G 新读数。

- AC1: `goals/GOAL-070-多用户为默认与单用户逃生开关.md` exists; frontmatter `status: draft` (not active/achieved); has 背景/范围/非目标/退出条件; the 8 exit-condition entries name task 1-6, a runnable criterion, or the providing task.
- AC2: `adr/ADR-008-多用户为默认与单用户逃生开关.md` exists; carries 决策, 取代 GOAL-067 AC-538, 备选方案 (A keep opt-in / B project/tenant ACL rejected), 影响 and 迁移与回滚; `git diff develop -- goals/GOAL-067-*.md` is empty.
- AC3: `docs/operations/shared-instance.md#roll-out-the-default-flip` lists DB backup including WAL, `npm run build`, maintenance-window restart with the shared-PGID child-session warning, Owner/Writer/Reader + WebSocket + MCP + OAuth consent + Settings verification, and the `SHARED_INSTANCE=0` isolated rollback. Real two-boot readings are in `docs/evidence/shared-instance-default-migration/rollback-exercise.json`: `SHARED_INSTANCE=1` -> `GET /api/shared-instance/session`=401, `POST /api/shared-instance/login`=401; `SHARED_INSTANCE=0` -> `POST /api/shared-instance/login`=404, `GET /api/auth/status`=200, `/health`=200 on both boots. verdict = {sharedRouterMountedWhenOn: true, sharedRouterUnmountedWhenOff: true, legacyAuthActiveWhenOff: true}.
- AC4: `docs/security/shared-instance.md` and README now carry the default value table (unset => multi-user; `0`/`false` => escape hatch), the explicit `SHARED_INSTANCE_SESSION_SECRET`, the at-least-one-active-Owner fail-closed preflight, no per-user project/session visibility, and the legacy JWT disposition.
- AC5: `npm run docs:check` exit 0 (links/images/facts/i18n/screenshots/readme all ok); `git diff --name-only develop...HEAD` lists only README.md, docs/security/shared-instance.md, docs/operations/shared-instance.md, docs/evidence/shared-instance-default-migration/rollback-exercise.json, goals/GOAL-070-*.md and adr/ADR-008-*.md (no server/ or src/ file); GOAL-070 is `status: draft`.
- AC6: GOAL-070's 执行任务（tasks 1-6） lists six prerequisites and 客户端端点积压闸 requires the backlog to be zero or every remaining entry explicitly hide/deny or owned before the flip.
- Anti-drift: `anti-drift-touches-check --merge-target develop` -> OK (6 actual files within 7 Touches); after merging develop, `npm run docs:check` still exits 0.
- Scoped pre-merge: `registry-bare-filename-scan.js --check` exits 1 on the known-sample canary because the carrier `plugin/scripts/quay-deliver.ts` is absent from this non-quay tree; the identical exit 1 reproduces on the untouched develop checkout, so it is pre-existing/environmental and fan-in records it not-applicable (no carrier fabricated).

## Touches

- tasks/goal-multiuser-default-migration-adr.md
- goals/GOAL-070-多用户为默认与单用户逃生开关.md (new)
- adr/ADR-008-多用户为默认与单用户逃生开关.md (new)
- docs/security/shared-instance.md
- docs/operations/shared-instance.md
- docs/evidence/shared-instance-default-migration/rollback-exercise.json (new)
- README.md
