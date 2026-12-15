# THSR-010 — Inference v2: one provider, two fixed profiles, token store

Date: 2026-12-15 (worktree `task/THSR-010`, forked from `develop` at `bbe9d011c`)

Backend only. The UI rewrite is THSR-011; this document records the server contract it builds on.

## What landed

`~/.config/cloudpit/inference.settings.json` is now a single `inference-settings/v2` document:

```json
{
  "schema": "inference-settings/v2",
  "provider": { "protocol": "anthropic", "baseUrl": "http://127.0.0.1:26510/" },
  "profiles": {
    "default":      { "model": "v4.1flash", "timeoutMs": 5000,  "maxOutputTokens": 2000, "temperature": 0.3,
                      "budget": { "callsPerMinute": 30, "callsPerDay": 3000 } },
    "task-history": { "model": "v4.1flash", "timeoutMs": 300000, "maxOutputTokens": 8000, "temperature": 0.2,
                      "batchSize": 4, "maxSectionChars": 4000,
                      "budget": { "callsPerMinute": 20, "callsPerDay": 1000, "maxOutputTokensPerRun": 250000 } }
  }
}
```

The write-only access token lives beside it at `~/.config/cloudpit/inference.token` (file `0600`, directory
`0700`). It never enters the document, a GET, a log line, an error or a report.

Removed: the v1 profile registry precedence/legacy fallback (`inference-legacy-gateway.ts`), per-profile
`apiKeyFile`/`apiKeyVar` key files, the `initial-draft` route, generic profile CRUD, `capabilities` document
fields (now derived from the protocol), `task-history-report.settings.json` (dev config), the project-level
`.quay` override, and the `/api/settings/inference/task-history` settings route + service (THSR-009's file editor
has no file left to edit; THSR-011's Task history card saves into the v2 profile instead).

Routes: `GET /api/settings/inference` → `{ revision, provider, profiles, tokenSet, warnings }`;
`PUT` accepts `{ expectedRevision, provider, profiles, token? }` (revision proved by body or `If-Match`, stale = 409);
`POST /test` accepts `{ profileId }` and makes exactly one small completion.

## Commands, exit codes and readings

| Command | Result |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.json` | exit 0 |
| `npx tsc --noEmit -p server/tsconfig.json` | exit 0 |
| `npx tsc --noEmit -p scripts/tsconfig.json` | exit 0 |
| `npx oxlint server/modules/llm-gateway server/modules/reply-suggestions server/modules/quay server/modules/observation server/modules/settings` | exit 0 (warnings only, pre-existing) |
| `npx tsx --tsconfig server/tsconfig.json --test server/modules/llm-gateway/tests/*.test.ts` | **40 pass / 0 fail** (incl. the new `inference-settings.token.test.ts`) |
| `... --test server/modules/quay/tests/task-history-generation.test.ts server/modules/quay/tests/task-history-report.refresh.test.ts server/modules/quay/tests/counter-voice.test.ts` | **11 pass / 0 fail** |
| `... --test server/modules/reply-suggestions/tests/*.test.ts server/modules/settings/tests/*.test.ts server/modules/observation/tests/*.test.ts` | **387 pass / 0 fail** |
| `... --test server/modules/quay/tests/*.test.ts` | **238 pass / 0 fail / 1 skipped** |
| `... --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/quay-test-script.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/shared-domain-boundary.test.ts` | **all pass** |
| `npx tsx --tsconfig server/tsconfig.json docs/evidence/THSR-010/probe.ts` | exit 0, the DoD flow below |

Ratchet readings from the same run:

- `(c) static-only: files=940 staticEdges=3840 dynamicEdges=0 sccs=[]` (directory scope, 0 cycles, no new SCC)
- `(j) server file graph files=940 resolvedEdges=3317 sccs=[6,3]` (the two committed baseline file groups only)
- `ratchet: lineBudget <total> 314019→313994，可下调基线` (new/rewritten files each ≤ 260 lines)

## DoD flow (temporary HOME + explicit `INFERENCE_SETTINGS_PATH` + fake completion endpoint)

`probe.ts` starts a local fake Anthropic Messages endpoint, a temporary HOME, and the production express router over
the production service; it then runs the whole flow. Emitted readings (token and home path deliberately absent):

```json
{
  "emptyGet": { "revision": "missing", "tokenSet": false, "profileIds": ["default", "task-history"], "providerProtocol": "anthropic" },
  "put": { "status": 200, "revision": "<64-hex sha256 of the saved bytes>", "tokenSet": true },
  "get": { "tokenSet": true, "profileIds": ["default", "task-history"], "reportBatchSize": 4,
           "hasTokenInBody": false, "hasTokenPathInBody": false, "hasKeyFileField": false, "hasLegacySource": false },
  "test": { "ok": true, "profileId": "default", "protocol": "anthropic", "model": "probe-default",
            "stopReason": "end_turn", "usage": { "inputTokens": 5, "outputTokens": 2 }, "upstreamCalls": 1, "hasTokenInBody": false },
  "staleSave": { "status": 409, "code": "REVISION_CONFLICT" },
  "invalidProfile": { "status": 400, "code": "profile-invalid" },
  "replySuggestions": { "enabled": true, "protocol": "anthropic", "model": "probe-default",
                        "baseUrlIsShared": true, "timeoutMs": 5000, "maxOutputTokens": 321 },
  "taskHistory": { "ok": true, "status": "succeeded", "profile": "task-history", "model": "probe-report",
                   "protocol": "anthropic", "taskStoreByteIdentical": true },
  "tokenFile": { "mode": "600", "documentMode": "600", "directoryMode": "700", "tokenInDocument": false }
}
```

How each DoD clause is read:

- **empty GET → PUT → GET with `tokenSet`**: `emptyGet.revision == "missing"`, `put.status == 200`,
  `get.tokenSet == true`, and the GET body carries neither the token nor the token URL.
- **`POST /test` against a fake completion endpoint**: `test.upstreamCalls == 1`, `model = "probe-default"`,
  `usage.inputTokens/outputTokens` reported, `hasTokenInBody == false`.
- **stale-revision 409**: `staleSave.status == 409`, and the probe re-reads the token file afterwards — the bytes
  are still the first save's token.
- **invalid profile refusal**: a third profile id is `400 profile-invalid`.
- **reply-suggestions uses `default`**: the reply file on purpose carries the old flat
  `baseUrl: "http://legacy.invalid"`, `model: "legacy-model"`, `apiKeyFile: "…/legacy.key"`; the reading reports
  the shared `probe-default` model and `baseUrlIsShared: true`, i.e. the flat fields are ignored (no legacy read).
- **task-history run uses `task-history`**: the run manifest's `provider.profile` is `task-history` and its model is
  the profile's `probe-report`; the generation service resolved batch size/section cap from the v2 profile.
- **token file 0600**: `tokenFile.mode == "600"`; document `0600` inside directory `0700`; `tokenInDocument == false`.
- **task store byte-identical**: `taskHistory.taskStoreByteIdentical == true` (sha256 over the fixture task tree
  before/after the run).
- **no secret/path in a committed artifact**: `probe.ts` asserts that its own printed summary contains neither the
  random token nor the temporary home path; the committed probe generates a fresh random token per run.

## ADR-007 readings

- L_G server-import-cycle-budget: cycles=0 files=940 staticEdges=3840 (directory scope; file-level SCCs are the two committed baseline groups [6,3])
- L_D architecture-lineBudget: total=313994 pinned=313994 (only falls; each new/rewritten file ≤ 260 lines)

The line-budget census was re-pinned from the measured tree in the same change: `totalLines` 314019→313994,
`server/modules/reply-suggestions/reply-suggestions-settings.ts` 398→376 and
`server/modules/settings/settings.routes.ts` 263→260. No threshold was raised and no entry was dropped;
`architecture-ratchet-pin-freshness.test.ts` and `architecture-ratchet.test.ts` both pass (13/13 combined).
