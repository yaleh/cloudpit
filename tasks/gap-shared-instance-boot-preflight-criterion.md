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

- [ ] AC1 The criterion file exists and runs alone green: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-boot-preflight.test.ts` exits 0. It spawns `server/index.ts` as a tsx child with a scrubbed env (its own temp `DATABASE_PATH`, `HOME`, `CLAUDE_CONFIG_DIR`, and a free `SERVER_PORT`; `SHARED_INSTANCE` never inherited from the ambient shell) and prints one reading object per arm.
- [ ] AC2 Secret-missing arm: `SHARED_INSTANCE=1` with `SHARED_INSTANCE_SESSION_SECRET` deleted ⇒ the child exits non-zero, and combined stdout+stderr contains `SHARED_INSTANCE_SESSION_SECRET_MISSING`, `openssl rand -hex 32`, and the literal `node scripts/shared-instance/provision-accounts.mjs`; a TCP connect to the assigned port fails and `/health` never answers for the whole boot window.
- [ ] AC3 Secret-empty arm: same as AC2 with `SHARED_INSTANCE_SESSION_SECRET='   '` (whitespace-only): non-zero exit, the same three stderr fragments, and the port never listens.
- [ ] AC4 No-active-Owner arm: `SHARED_INSTANCE=1` + explicit secret + a freshly migrated database with no active Owner ⇒ non-zero exit; stderr contains the `node scripts/shared-instance/provision-accounts.mjs` command (the `preflight.ts` stable code may also appear); the port never listens.
- [ ] AC5 Positive arm: `SHARED_INSTANCE=1` + explicit secret + an active Owner provisioned through the shipped `scripts/shared-instance/provision-accounts.mjs` ⇒ the child boots; `GET /health` = 200, `GET /api/shared-instance/session` = 401 without a cookie, `POST /api/shared-instance/login` = 200; then the child is stopped and its port is observed to close.
- [ ] AC6 `server/modules/auth/shared-instance-rest-wiring.ts`'s missing-secret error keeps `SHARED_INSTANCE_SESSION_SECRET_MISSING` and the `openssl rand -hex 32` hint and now also names `node scripts/shared-instance/provision-accounts.mjs`; the existing in-process pin in `shared-instance-rest.test.ts` is extended to assert the new fragment and stays green.
- [ ] AC7 `scripts/suite-duration-baseline.tsv` carries one data row for the new test file so the ≥90% coverage pin in `quay-test-script.test.ts` stays green, and `npm run typecheck` exits 0.

## DoD

On the real boot path, either missing precondition (secret absent/empty, or no active Owner) ends the process non-zero, prints the provision command on stderr, and never opens its port; with an explicit secret and a provisioned Owner the same harness boots and answers `/health`, the shared session route, and shared login. The AC-559 criterion command passes on the merged tree with the per-arm readings recorded, not merely a test file that exists.

## Touches

- tasks/gap-shared-instance-boot-preflight-criterion.md
- server/modules/auth/tests/shared-instance-boot-preflight.test.ts (new)
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- scripts/suite-duration-baseline.tsv
