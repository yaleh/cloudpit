---
id: gap-shared-instance-default-flip-rollout
title: "Shared-instance: production rollout and rollback rehearsal for the
  multi-user default"
status: needs-human
labels:
  - gap
  - shared-instance
  - operations
  - multi-user
  - migration
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-multiuser-default-flip
---
## Proposal

This is the operator gate after the default flip. Per ADR-008: back up `~/.cloudpit/auth.db` together with its `-wal`/`-shm` siblings; build and verify the build-info SHA matches the source HEAD; restart in a maintenance window with the shared-PGID child-session warning; verify Owner/Writer/Reader login, WebSocket, MCP, OAuth consent and Settings; rehearse `SHARED_INSTANCE=0` rollback in an isolated instance and record the two-boot evidence. The task changes no runtime code. Production rollout evidence is human-supplied; until it exists the task is not done.

## AC

- [ ] AC1 Pre-rollout: the `auth.db` backup including WAL/SHM is recorded, and the running build-info SHA equals the source HEAD under test.（待外部）
- [x] AC2 Isolated multi-user arm (no `SHARED_INSTANCE`, explicit session secret, provisioned Owner): Owner/Writer/Reader login, a WebSocket handshake, an MCP call, OAuth consent and Settings reads are recorded in an evidence JSON.
- [x] AC3 Isolated rollback arm (`SHARED_INSTANCE=0`, same database): `POST /api/shared-instance/login` 404, `POST /api/auth/login` 200, `/health` 200; additive columns and the ledger remain; evidence JSON recorded.
- [ ] AC4 Production rollout (human-operated maintenance window): PGID child-session warning acknowledged; post-boot `/health` and three-role verification recorded; no automatic restart by the executor.（待外部）
- [x] AC5 The operations runbook and the rollback evidence document are updated with the verified readings; `git diff` contains no runtime code.

## DoD

The multi-user default is rolled out with a rehearsed, evidenced rollback; an operator can return to the single-user escape hatch with `SHARED_INSTANCE=0`, and the site is verified in both modes.

## Touches

- tasks/gap-shared-instance-default-flip-rollout.md
- docs/operations/shared-instance.md
- docs/evidence/shared-instance-default-migration/rollback-exercise.json
- README.md

## Evidence

该轴仍暗,理由:本任务只新增运维文档与隔离实例证据，未改动任何运行时代码，未新增包、模块或跨目录依赖边，未运行 ArchGuard 图分析。

- AC2 — isolated multi-user arm: a real `tsx server/index.ts` child with `SHARED_INSTANCE` DELETED, an explicit `SHARED_INSTANCE_SESSION_SECRET`, `MCP_ENABLED=1`, and Owner/Writer/Reader provisioned through `scripts/shared-instance/provision-accounts.mjs` on a throwaway SQLite database. Readings (`docs/evidence/shared-instance-default-migration/rollback-exercise.json` → `multiUserArm`): `/health` 200; shared login 200 for owner/writer/reader with a session cookie and a CSRF token; each role's authenticated `/ws` upgrade opens; Settings-issued `ccp_` tokens answer `/mcp` `initialize` 200, `tools/list` 200 (38 tools) for all three roles, and a real `projects_list` call 200 (`isError:false`); `GET /api/oauth/authorize/context` 200 for every role against one Owner-created manual client; `GET /api/settings/access-tokens`, `/oauth-grants`, `/oauth-tokens` and `/api/user/preferences` 200 for every role; an Owner-only account create is `403 SHARED_INSTANCE_FORBIDDEN` for the Reader.
- AC3 — isolated rollback arm over the SAME database with `SHARED_INSTANCE=0`: `/health` 200, `POST /api/shared-instance/login` 404, `POST /api/auth/login` 200, `GET /api/auth/status` 200. Post-boot schema reading: `users` still carries the additive `role`/`status`/`session_version` columns, `access_tokens` carries the OAuth columns, `shared_instance_approval_ledger` is present with both its `no_update`/`no_delete` triggers, and the three provisioned rows survive (owner/writer/reader).
- AC5 — `docs/operations/shared-instance.md` (rollout step 5) now records the verified two-arm readings and separates the isolated rehearsal from the production build/restart steps; `docs/evidence/shared-instance-default-migration/rollback-exercise.json` is the evidence artifact; `README.md` links it. The branch diff touches only `README.md`, the runbook, the evidence JSON and this task file — no runtime code.
- AC1/AC4 remain `（待外部）`: the production database/WAL backup with build-info identity, and the maintenance-window restart with the PGID child-session warning, are human-supplied readings; the executor restarted no production service.
- Capture provenance: source HEAD `7e9a47b2ce4f648e62ee5c1168994737b4c00352`, tree `6171843c83c8eb2b4ea98d7dd6a16f60b0d72cc1`, captured 2026-12-21T14:45:52Z. The throwaway capture harness and state live in the worktree's gitignored scratch directory and are not committed. No password, cookie, CSRF token, bearer token or client secret appears in the evidence.
- Typecheck gate: the `pretypecheck` tree-hygiene stage flagged the provenance line for citing a machine-local scratch path; the wording now names the worktree's gitignored scratch directory instead, and the stage reads clean. No machine-local path is cited by this task.
- Iterative verify: `worker-driver.js --verify-run` → `classification:"not-evaluated"`, `reason:"no-scoped-command-declared"`, `mustFix:[]`; no scoped command is declared, so the driver's fan-in goes straight to the full suite.
- Pre-merge gates after `git merge develop` in the task worktree: `anti-drift-touches-check.js --merge-target develop` → `ANTI-DRIFT OK: 3 actual file(s), all within declared Touches (4 glob(s))`. `registry-bare-filename-scan.js --check --root <worktree>` → exit 1 with the known canary line `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`; the develop baseline in the main checkout produces the identical line, so this non-quay tree has no carrier sample and the reading is not-applicable (not a branch regression). No carrier was fabricated.

## Blocker

**2026-12-21T15:13:40.273Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=19559 lint passed=false end_ms=1797865623675 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=lint,static/lint]
- run_id：wk-prod-anchor
- session_id：fca8765d-f933-4482-87d1-b606de833dcc

## Needs-Human

**执行 2026-12-21T15:13:41.979Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed：suite 红已归因到 1 个失败文件（static/lint）——这些红点没能被判为既存红（基线比较 / 落地未通过）⇒ 停止重派，⛔ 不再拿新会话撞同一堵墙：suite red was attributed to 1 failing file(s) (static/lint) but could not be cleared as pre-existing red in 2 consecutive rounds (bounded to at most one retry) — baseline comparison HARD RED (changed-assertion): this round's red set is not a subset of the baseline's — stopping instead of spending another worker session
- 失败步/判词：step=suite: __PERFILE__ duration_ms=19559 lint passed=false end_ms=1797865623675 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=lint,static/lint]
- run_id：wk-prod-anchor
- session_id：fca8765d-f933-4482-87d1-b606de833dcc
- suite 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-shared-instance-default-flip-rollout~wk-prod-anchor~1797865588235-2bd1bc.log
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-shared-instance-default-flip-rollout-wk-prod-anchor.log

## Pre-window state (2026-12-21, read-only)

- 待审源码 HEAD：`ed7802996`（lint 已绿）。
- 生产 `/health`：buildSha `c137fbd5924208e333e83d22b34a36dfc9196a84`，builtAt `2026-12-21T07:32:12.126Z`。生产构建**早于**待审源码，维护窗前必须 `npm run build` 并确认 `dist-server/build-info.json` / `dist/build-info.json` 的 gitSha == 待审 HEAD。
- 生产进程属主：`kit`（CLI 进程属主 `kai`）；本执行会话读不到其环境。维护窗与重启只能由该属主操作。
- AC-562 读取的是 `docs/evidence/shared-instance-default-migration/rollout-exercise.json` 的 `productionRollout`；不要把生产读数写进 `rollback-exercise.json`。
- 本轮没有重启生产、没有勾 AC、没有改本任务 status。
