---
id: gap-shared-instance-explicit-session-secret
title: "Shared-instance: require an explicit SHARED_INSTANCE_SESSION_SECRET and
  remove the JWT_SECRET fallback"
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
  - config
parent: null
children: []
extra:
  schema: execution
---
## Proposal

server/modules/auth/shared-instance-rest-wiring.ts currently builds the session secret with `process.env.SHARED_INSTANCE_SESSION_SECRET ?? JWT_SECRET`. ADR-008 §3 requires the shared-instance cookie/browser-session key to come from an explicit SHARED_INSTANCE_SESSION_SECRET and forbids falling back to the legacy JWT key, so that turning multi-user off and rotating the multi-user key cannot drag each other, and a leaked JWT secret cannot weaken shared sessions. Remove the fallback. When shared-instance mode is enabled and the secret is missing or empty, fail closed at composition/boot with a stable error code and a remediation hint (`openssl rand -hex 32` plus how to set it). Do not start listening. Single-user escape hatch (SHARED_INSTANCE=0) stays unchanged. Update .env.example and the shared-instance security/operations/configuration docs, and make every shared-instance test set the secret explicitly.

## AC

- [x] AC1 Code reading/grep: the shared session-secret path reads only SHARED_INSTANCE_SESSION_SECRET; no `JWT_SECRET` fallback remains in shared-instance-rest-wiring.ts or the shared session composition.
- [x] AC2 Real boot: SHARED_INSTANCE=1 with the secret missing or empty exits non-zero, stderr names SHARED_INSTANCE_SESSION_SECRET and the generation hint, and the port is not listening.
- [x] AC3 SHARED_INSTANCE=1 + explicit secret + provisioned Owner: GET /health = 200, GET /api/shared-instance/session = 401 without a cookie, POST /api/shared-instance/login = 200 with the Owner credentials.
- [x] AC4 SHARED_INSTANCE=0: legacy JWT auth behavior unchanged; the shared routes answer 404.
- [x] AC5 `npm run test:server`, `npm run typecheck`, `npm run lint` exit 0 after the shared tests set the secret; .env.example and docs/security/shared-instance.md, docs/operations/shared-instance.md and docs/reference/configuration.md are updated; no production restart.

## DoD

An operator cannot run multi-user on the legacy JWT key, and a missing SHARED_INSTANCE_SESSION_SECRET is a clear fail-closed startup error with the exact remedy. The single-user escape hatch keeps its existing auth behavior.

## Touches

- tasks/gap-shared-instance-explicit-session-secret.md
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-reader.test.ts
- server/modules/auth/tests/shared-instance-browser-session.test.ts
- server/modules/auth/tests/shared-instance-concurrency.test.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts
- .env.example
- docs/security/shared-instance.md
- docs/operations/shared-instance.md
- docs/reference/configuration.md

## ADR-007 dark axis

该轴仍暗,理由:本任务只改后端启动闸、共享实例测试与文档，没有可测的 UI/视觉轴变更。

## Blocker

**2026-12-21T08:43:07.257Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: validated-candidate CAS OK — develop still at base 088329ec04c648bbb0f5d91f1dff915ec470763c; fast-forwarding to the verified candidate a516c81342e146b5a8ad6739ee5854ebf5132c61
fan-in-ff-merge: FF FAILED — error: failed to push some refs to '.'; not a fast-forward. Retry record written (attempt 1). Return to 无锁段 step 1 (merge develop again — 必须 merge 不得 rebase, AC75), re-judge the delta (step 2) and re-run.
fan-in-ff-merge: measure ff_only_locked=false
- run_id：wk-prod-anchor
- session_id：ff23a796-ede4-469d-b76c-3910b1aeec40
