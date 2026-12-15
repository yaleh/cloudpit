---
id: THSR-010
title: "Inference v2: one provider, two fixed profiles, token store"
status: ready
labels:
  - feature
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-009
---
## Proposal

The current inference settings implementation carries three sources of avoidable complexity: a legacy reply-suggestions gateway reader/migration, a generic profile registry plus draft/CRUD endpoints, and key-file/environment-variable credential fields. It also keeps the task-history feature block in a separate file and project override. This task replaces all of it with one simplified v2 document: a single provider (protocol + base URL), exactly two fixed profiles (`default` for reply-suggestions, `task-history` for the report), and a write-only access token stored in a 0600 secret file. There is no legacy compatibility, no migration, no generic profile CRUD, no key-file/env-var field, and no second gateway source. Backend only; the UI is a separate task.

Document shape (the token is NOT in this document):

```json
{
  "schema": "inference-settings/v2",
  "provider": { "protocol": "anthropic", "baseUrl": "http://127.0.0.1:26510/" },
  "profiles": {
    "default": {
      "model": "v4.1flash",
      "timeoutMs": 5000,
      "maxOutputTokens": 2000,
      "temperature": 0.3,
      "budget": { "callsPerMinute": 30, "callsPerDay": 3000 }
    },
    "task-history": {
      "model": "v4.1flash",
      "timeoutMs": 300000,
      "maxOutputTokens": 8000,
      "temperature": 0.2,
      "batchSize": 4,
      "maxSectionChars": 4000,
      "budget": { "callsPerMinute": 20, "callsPerDay": 1000, "maxOutputTokensPerRun": 250000 }
    }
  }
}
```

The access token lives at `~/.config/cloudpit/inference.token` (file 0600, directory 0700) and is never returned by GET, logged, put in an error, or written into a report.

## Plan

1. Replace the profile registry/legacy reader with a v2 settings module under `server/modules/llm-gateway/` (same leaf; no new module directory unless the ratchet permits it):
   - `InferenceSettingsV2` value object / reader: validates `inference-settings/v2`, resolves exactly `default` and `task-history`, and refuses any other id with a stable `profile-not-found`.
   - Token secret store: read the token from the fixed 0600 file; write a non-blank token atomically; a blank token keeps the stored value; never expose it. A missing token is a stable `profile-unconfigured` (or equivalent) reason.
   - `GatewayInferenceClient` constructed from the resolved provider + one fixed profile; it remains the only HTTP transport. No legacy fallback, no draft staging, no generic profile CRUD.
   - Revision: content hash of the document; PUT proves `expectedRevision`/`If-Match` before any write and returns 409 on a stale save.
   - Capabilities are derived from the protocol by the client (OpenAI may emit a JSON response-format hint; Anthropic appends the JSON instruction), not user-configurable fields.
2. Routes under `/api/settings/inference` (authenticated like other settings routes): `GET /` returns `{ revision, provider, profiles, tokenSet, warnings }`; `PUT /` accepts `{ expectedRevision, provider, profiles, token? }` and returns the new reading + revision; `POST /test` accepts `{ profileId: "default"|"task-history" }` and performs one tiny completion. Remove `POST /initial-draft` and every legacy/import/draft route.
3. Wire reply-suggestions to the shared provider and `profiles.default` for protocol/baseUrl/model/authScheme/credential/timeout. Its remaining feature knobs (chips, prompt, expansion, usage log) stay in its own file; its legacy flat gateway fields are ignored and documented as such. No legacy reader remains.
4. Wire task-history generation to `profiles.task-history` for model/timeout/maxOutputTokens/temperature/batchSize/maxSectionChars/budget. Delete `task-history-report.settings.json` and the project-level override; the v2 document is the only feature source. Keep the in-process generation, single-flight, failed-run and last-success behavior.
5. Delete obsolete code: `inference-legacy-gateway.ts`, the generic profile drafts/initialDraft/usedByFor paths, the `apiKeyFile`/`apiKeyVar`/`secret` wire fields, and the old v1 example. Update imports/barrels and remove tests that only covered deleted mechanisms.
6. Tests: v2 read/write/revision conflict, token write/keep/redaction, exactly two fixed profiles, unknown id refusal, test endpoint with a fake completion (no real model), reply-suggestions uses the shared default, task-history uses the shared profile, no legacy file read, token file mode 0600, no token/path in any response. Add any new server test file to `scripts/suite-duration-baseline.tsv`. Commit evidence under `docs/evidence/THSR-010/`.

## AC

- [x] `GET /api/settings/inference` returns exactly one provider, the fixed profiles `default` and `task-history`, a revision and `tokenSet`; it contains no legacy source, no key-file/environment-variable field and no token.
- [x] `PUT /api/settings/inference` validates the v2 document, proves `expectedRevision`/`If-Match`, writes atomically (directory 0700, file 0600), returns the new reading + revision, and answers 409 on a stale revision without touching any file.
- [x] The resolver exposes exactly `default` and `task-history`; any other profile id is refused with a stable code, and no generic profile create/delete/rename/draft endpoint or `initial-draft` route exists.
- [x] A non-blank token is written write-only to `~/.config/cloudpit/inference.token`; a blank save keeps the stored token; GET answers only `tokenSet`, and no token or secret path appears in a response, log, error or report.
- [x] reply-suggestions uses the shared provider + `profiles.default` for its gateway/model/timeout; its legacy flat gateway fields are ignored, and its remaining feature knobs stay in its own file.
- [x] Task-history generation uses `profiles.task-history` for model/timeout/output/temperature/batchSize/maxSectionChars/budget; `task-history-report.settings.json` and the project override are gone, and in-process generation, 202/409, failed-run and last-success behavior are unchanged.
- [x] `POST /test` performs exactly one small completion through the shared client with the configured token, returns model/protocol/latency/stop/usage, and returns a stable typed code on failure; it writes no report, task or session.
- [x] Legacy/CRUD code and the old v1 example are deleted; typecheck and the relevant architecture/import-cycle ratchets pass; a new server test file is present in `scripts/suite-duration-baseline.tsv`.

## DoD

Against a temporary HOME with an explicit `INFERENCE_SETTINGS_PATH`, demonstrate: empty GET -> PUT provider + token + both profiles -> GET with `tokenSet` and no token -> `POST /test` against a fake completion endpoint -> stale-revision 409 -> invalid profile refusal -> reply-suggestions reading uses `default` -> a task-history generation run uses `task-history`. Record commands, exit codes and readings in `docs/evidence/THSR-010/README.md`. Prove the token file is 0600, the task store is byte-identical, no legacy file is read, and no secret/path appears in any committed artifact. No UI work, no automatic generation, no compatibility/migration.

## Touches

- tasks/THSR-010.md
- docs/evidence/THSR-010/ (new)
- config/inference.settings.example.json
- config/reply-suggestions.settings.example.json
- config/task-history-report.settings.json (delete)
- scripts/suite-duration-baseline.tsv
- server/modules/llm-gateway/index.ts
- server/modules/llm-gateway/inference-settings.types.ts
- server/modules/llm-gateway/inference-settings.service.ts
- server/modules/llm-gateway/inference-settings.routes.ts
- server/modules/llm-gateway/inference-settings.secrets.ts
- server/modules/llm-gateway/inference-settings.profiles.ts (delete or simplify)
- server/modules/llm-gateway/inference-profile.ts (simplify)
- server/modules/llm-gateway/inference-profile-registry.ts (delete or rewrite)
- server/modules/llm-gateway/inference-legacy-gateway.ts (delete)
- server/modules/llm-gateway/inference-budget-guard.ts
- server/modules/llm-gateway/inference-client.ts
- server/modules/llm-gateway/inference-types.ts
- server/modules/llm-gateway/tests/inference-settings.test.ts
- server/modules/llm-gateway/tests/inference-settings.token.test.ts (new)
- server/modules/llm-gateway/tests/inference-profile.test.ts
- server/modules/llm-gateway/tests/inference-client.test.ts
- server/modules/llm-gateway/tests/inference-budget-guard.test.ts
- server/modules/reply-suggestions/reply-suggestions-settings.ts
- server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts
- server/modules/reply-suggestions/tests/reply-suggestions-debug-log.test.ts
- server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts
- server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite.test.ts
- server/modules/reply-suggestions/tests/reply-suggestions-failure-reading.test.ts
- server/modules/reply-suggestions/tests/reply-suggestions-routes.test.ts
- server/modules/quay/index.ts
- server/modules/quay/task-history-generation.settings.ts
- server/modules/quay/task-history-generation.service.ts
- server/modules/quay/task-history-report.refresh.service.ts
- server/modules/quay/tests/task-history-generation.test.ts
- server/modules/quay/tests/task-history-report.refresh.test.ts
- server/modules/quay/tests/counter-voice.test.ts
- server/modules/observation/tests/session-digest-llm.test.ts
- server/modules/settings/settings.routes.ts
- server/modules/settings/task-history-feature-settings.routes.ts (delete)
- server/modules/settings/task-history-feature-settings.service.ts (delete)
- server/modules/settings/tests/task-history-feature-settings.test.ts (delete)
- server/shared/settings-file.ts
- server/shared/tests/architecture-ratchet.baseline.json (census re-pin to the measured tree)

## Evidence

`docs/evidence/THSR-010/README.md` records the commands, exit codes and readings; `docs/evidence/THSR-010/probe.ts`
is the re-runnable temporary-HOME demo (fake completion endpoint, empty GET -> PUT -> GET -> test, stale 409,
invalid refusal, reply-suggestions on `default`, a real in-process task-history run on `task-history`).

ADR-007 readings (measured in this worktree after the implementation commit):

- L_G archguard: cycles=0 files=940 staticEdges=3840
- L_D architecture-lineBudget: total=313994 pinned=313994

Census re-pin (this continuation): the grandfathered total fell 25 lines below the old 314019 pin
(`reply-suggestions-settings.ts` 398→376, `settings.routes.ts` 263→260). The baseline total and those two
entries were lowered to the measured tree; no threshold was raised and no entry was dropped.
`architecture-ratchet-pin-freshness.test.ts` 4/4 and `architecture-ratchet.test.ts` 9/9 pass (pin=measured=313994).

## Blocker

**2026-12-15T14:45:00.251Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=314019 measured=313994 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet-pin-freshness.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：c6cb825a-c522-4fbc-9b4a-1cc886e46f89
- 2026-12-15 续做已解除：把 census 下调到实测（totalLines 314019→313994，reply-suggestions-settings.ts 398→376，settings.routes.ts 263→260），freshness 4/4、architecture-ratchet 9/9 通过。
