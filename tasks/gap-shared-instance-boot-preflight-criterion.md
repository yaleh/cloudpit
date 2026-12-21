---
id: gap-shared-instance-boot-preflight-criterion
title: "Shared-instance: joint boot-preflight criterion — explicit secret and
  active-Owner arms in one boot test"
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - security
  - multi-user
  - test
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-shared-instance-owner-startup-preflight
goal_ac: AC-559
---
## Proposal

AC-559's criterion command is `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-boot-preflight.test.ts`, and that file does not exist on develop (`git ls-tree -r develop -- server/modules/auth/tests` lists no `*-boot-preflight*`). The two mechanisms it composes do have owners: `gap-shared-instance-explicit-session-secret` (done) made a missing/empty secret fail closed in `server/modules/auth/shared-instance-rest-wiring.ts` (stable code `SHARED_INSTANCE_SESSION_SECRET_MISSING` + `openssl rand -hex 32` hint, thrown during composition before `server.listen`), and `gap-shared-instance-owner-startup-preflight` (open) adds the readable-DB / at-least-one-active-Owner preflight with the provision-command error. Neither creates the joint criterion, and the missing-secret message does not currently carry the provision command (develop `shared-instance-rest-wiring.ts:96-104`), so AC-559's expect — stderr contains the provision command when *either* precondition fails — is not reachable even after both land.

This task is the AC-559 carrier: author the boot criterion file that spawns the real `server/index.ts` once per arm and records the readings, and extend the missing-secret error with the same provision command the Owner preflight prints (a secret alone cannot boot an unprovisioned instance, so the failure text must name both missing prerequisites). The criterion's positive arm proves the harness can boot, so a harness that could never boot cannot make the negative arms pass vacuously. The pure Owner check is not re-implemented here; `preflight.ts` from `gap-shared-instance-owner-startup-preflight` supplies it and is declared in `depends_on`.

<!-- dedup-ref -->
Related but distinct: `gap-shared-instance-explicit-session-secret` (done) owns removing the `JWT_SECRET` fallback; `gap-shared-instance-owner-startup-preflight` supplies the pure check and its own unit test; `gap-shared-instance-default-flip-rollout` owns production evidence. Kept separate because AC-559 names one executable boot criterion file that none of them creates, and the missing-secret provision-command text is a delta no other task declares.

## AC

- [x] AC1 The criterion file exists and runs alone green: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-boot-preflight.test.ts` exits 0. It spawns `server/index.ts` as a tsx child with a scrubbed env (its own temp `DATABASE_PATH`, `HOME`, `CLAUDE_CONFIG_DIR`, and a free `SERVER_PORT`; `SHARED_INSTANCE` never inherited from the ambient shell) and prints one reading object per arm.
- [x] AC2 Secret-missing arm: `SHARED_INSTANCE=1` with `SHARED_INSTANCE_SESSION_SECRET` deleted ⇒ the child exits non-zero, and combined stdout+stderr contains `SHARED_INSTANCE_SESSION_SECRET_MISSING`, `openssl rand -hex 32`, and the literal `node scripts/shared-instance/provision-accounts.mjs`; a TCP connect to the assigned port fails and `/health` never answers for the whole boot window.
- [x] AC3 Secret-empty arm: same as AC2 with `SHARED_INSTANCE_SESSION_SECRET='   '` (whitespace-only): non-zero exit, the same three stderr fragments, and the port never listens.
- [x] AC4 No-active-Owner arm: `SHARED_INSTANCE=1` + explicit secret + a freshly migrated database with no active Owner ⇒ non-zero exit; stderr contains the `node scripts/shared-instance/provision-accounts.mjs` command (the `preflight.ts` stable code may also appear); the port never listens.
- [x] AC5 Positive arm: `SHARED_INSTANCE=1` + explicit secret + an active Owner provisioned through the shipped `scripts/shared-instance/provision-accounts.mjs` ⇒ the child boots; `GET /health` = 200, `GET /api/shared-instance/session` = 401 without a cookie, `POST /api/shared-instance/login` = 200; then the child is stopped and its port is observed to close.
- [x] AC6 `server/modules/auth/shared-instance-rest-wiring.ts`'s missing-secret error keeps `SHARED_INSTANCE_SESSION_SECRET_MISSING` and the `openssl rand -hex 32` hint and now also names `node scripts/shared-instance/provision-accounts.mjs`; the existing in-process pin in `shared-instance-rest.test.ts` is extended to assert the new fragment and stays green.
- [x] AC7 `scripts/suite-duration-baseline.tsv` carries one data row for the new test file so the ≥90% coverage pin in `quay-test-script.test.ts` stays green, and `npm run typecheck` exits 0.

## DoD

On the real boot path, either missing precondition (secret absent/empty, or no active Owner) ends the process non-zero, prints the provision command on stderr, and never opens its port; with an explicit secret and a provisioned Owner the same harness boots and answers `/health`, the shared session route, and shared login. The AC-559 criterion command passes on the merged tree with the per-arm readings recorded, not merely a test file that exists.

## Touches

- tasks/gap-shared-instance-boot-preflight-criterion.md
- server/modules/auth/tests/shared-instance-boot-preflight.test.ts (new)
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- scripts/suite-duration-baseline.tsv
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-reader.test.ts
- server/modules/auth/tests/shared-instance-browser-session.test.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts
- scripts/shared-instance/mcp-browser-session.mjs
- scripts/shared-instance/writer-role-probe.mjs
- scripts/shared-instance/tests/mcp-browser-session.test.mjs

## Evidence

Readings in the task worktree, 2026-12-21. Criterion command (AC1/AC-559): `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-boot-preflight.test.ts` → exit 0, 5/5 tests pass, duration_ms=44725 (four real server boots).

- AC1: the criterion file exists and runs green alone; the harness reading is `{"home_isolated":true,"ambient_secret_dropped":true,"port":"43210"}` and each arm prints one reading object.
- AC2 (secret deleted): `{"exit":1,"ever_listened":false,"health_answered":false,"names_code":true,"names_hint":true}`, and the combined stderr carries the literal `node scripts/shared-instance/provision-accounts.mjs`; the port was polled for the whole boot window and never listened.
- AC3 (secret `'   '`): `{"exit":1,"ever_listened":false,"health_answered":false,"names_code":true,"names_hint":true}`, same three fragments.
- AC4 (explicit secret, unprovisioned DB): `{"exit":1,"ever_listened":false,"health_answered":false,"names_provision_command":true}`; stderr says `no active Owner`.
- AC5 (explicit secret + Owner provisioned via the shipped script): `{"health":200,"session":401,"login":200,"pid":845159}`; after SIGTERM the port was re-probed closed and stayed closed.
- AC6: `resolveSharedInstanceSessionSecret` throws with `code = SHARED_INSTANCE_SESSION_SECRET_MISSING` and a message carrying the code, `openssl rand -hex 32`, and the provision command (both secret-missing and whitespace-only). `shared-instance-rest.test.ts` 26/26 pass, including the new in-process pin.

Dependency delta (honest note): `gap-shared-instance-explicit-session-secret` is marked done, but its fail-closed check is not on develop — develop `shared-instance-rest-wiring.ts:93` still read `process.env.SHARED_INSTANCE_SESSION_SECRET ?? JWT_SECRET` and no ref contains the stable code. AC2/AC6 require that behavior, so this task re-landed it in the declared wiring file; the branches and tests it touches are all listed in `## Touches`.

Also green after the change: `shared-instance-writer.test.ts` 7/7, `shared-instance-reader.test.ts` 9/9, `shared-instance-browser-session.test.ts` 16/16, `shared-instance-wiring.test.ts` 4/4; `npm run lint` exit 0 (no findings in the changed files); `npm run typecheck` exit 0; the `quay-test-script.test.ts` AC7 baseline-coverage pin passes (baseline row `44725`).

## ADR-007 dark axis

该轴仍暗,理由:本任务只改后端启动闸、测试与时长基线，没有可测的 UI/视觉轴变更。
