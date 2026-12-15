# THSR-007 — Inference settings API: read/write, defaults, legacy import, profile test

Settings → Inference, backend half only (no UI): the service and HTTP surface over the shared
inference document (`~/.config/cloudpit/inference.settings.json`, or `INFERENCE_SETTINGS_PATH`).

- `GET /api/settings/inference` — source (`file` / `legacy` / `none`), content-hash revision,
  profiles with `credential: { set, masked }`, warnings, and the legacy gateway reading.
- `PUT /api/settings/inference` — `{ expectedRevision, profiles }` (or `If-Match`); validated by
  the RUNTIME registry, written atomically (dir `0700`, file `0600`), `409` on a stale revision.
- `POST /api/settings/inference/initial-draft` — `{ source: "defaults" | "legacy" }`; a draft only.
- `POST /api/settings/inference/test` — `{ profileId }` or `{ profile }`; exactly one completion
  through `GatewayInferenceClient`; a typed `InferenceError` code on failure; no key or path.

The router is mounted inside `createSettingsRouter` (`server/modules/settings/settings.routes.ts`),
so it sits under the same authenticated `/api/settings` prefix as every other settings surface.

## Commands and exit codes

Run from the THSR-007 worktree.

| command | exit |
| --- | --- |
| `npx tsc --noEmit -p server/tsconfig.json` | 0 |
| `npx tsx --tsconfig server/tsconfig.json --test server/modules/llm-gateway/tests/inference-settings.test.ts` | 0 (tests 11, pass 11, fail 0) |
| `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` | 0 (tests 25, pass 25) |
| `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` | 0 (tests 9, pass 9) |
| `npx tsx --tsconfig server/tsconfig.json docs/evidence/THSR-007/dod-probe.mjs` | 0 |

The full suite is run by the worker-driver's mechanical fan-in, not by this session.

## DoD demonstration (temporary HOME + explicit `INFERENCE_SETTINGS_PATH`)

`docs/evidence/THSR-007/dod-readings.json` is the verbatim stdout of `dod-probe.mjs` (exit 0).
The probe creates a throwaway HOME, names the document with `INFERENCE_SETTINGS_PATH`, mounts the
production route factory on a real `listen(0)` socket, and drives every leg over `node:http`.
The completion transport is the injected `complete` seam — a **fake completion endpoint**: no
network, no billable call.

The readings below are quoted from that transcript (secret values are synthetic fixtures and are
never echoed by any response).

### 1. Empty GET → initial-draft defaults → PUT → GET

```
empty GET                       200 {"source":"none","revision":"missing","profiles":[],"legacy":{"present":false,...}} ETag "missing"
initial-draft defaults          200 {"source":"defaults","ids":["default","task-history"],
                                     "timeoutMs":[5000,300000],"maxOutputTokens":[2000,4000],
                                     "structuredOutput":["json-mode","json-schema"],
                                     "budget":[{"callsPerMinute":30,...},{"callsPerMinute":20,...}]}
PUT defaults (expectedRevision="missing")
                                200 {"source":"file","revision":"0ba3e2c6…7442",
                                     "credential":[{"set":true,"masked":"••••••"},{"set":true,"masked":"••••••"}]}
                                    ETag "0ba3e2c6…7442"; response contains the secret: false
GET after PUT                   200 source=file revision=0ba3e2c6…7442; credentials {set:true,masked:"••••••"};
                                    response contains the secret: false
```

The defaults draft has the intended differences: `task-history` waits 300 s vs 5 s, emits 4000 vs
2000 tokens, declares `json-schema` vs `json-mode`, `longInput: true`, and its own report budget.
Neither the GET nor the draft creates the document (`existsSync(settingsPath) === false`).

### 2. Stale revision, unknown field, invalid value

```
PUT stale revision              409 {"error":{"code":"REVISION_CONFLICT",
                                     "details":{"expectedRevision":"missing","currentRevision":"0ba3e2c6…7442"}}}
PUT unknown field               400 {"error":{"code":"UNKNOWN_FIELD","details":{"fields":["bogus"]}}}
PUT invalid value               400 {"error":{"code":"profile-invalid",
                                     "message":"inference profile default is invalid: `temperature` must be between 0 and 2"}}
```

The stale save touched neither the document bytes nor a new key file (the refusal happens before
any write). The invalid-value arm is the RUNTIME validator's own message, not a second check.

### 3. Initial-draft legacy → PUT (explicit migration, not silent)

```
initial-draft legacy            200 {"source":"legacy","profiles":[{"id":"default","protocol":"openai",
                                     "baseUrl":"http://legacy.example.test/v1","model":"legacy-model",
                                     "credential":{"set":true,"masked":"••••••"}}]}
PUT legacy draft                200 revision=f100bac2…ef79 profiles=["default"] apiKeyFile="~/legacy.key"
```

The legacy reply-suggestions file is byte-identical before and after the draft call; nothing is
rewritten until the operator PUTs the draft.

### 4. Write-only secret and file modes

```
readings.settingsMode            600
readings.directoryMode           700
readings.keyMode                 600
no .tmp sibling in the document directory (atomic replace)
response bodies contain the secret    false
GET credential reading            {"set":true,"masked":"••••••"}
```

A non-blank `secret` writes `~/.config/cloudpit/inference-keys/<id>.key` (0600) and records that
path; a blank save keeps the existing key file (covered by the test file).

### 5. `POST /test` against the fake completion endpoint

```
POST /test {profileId:"default"}
                                200 {"ok":true,"profileId":"default","protocol":"openai","model":"legacy-model",
                                     "stopReason":"end_turn","usage":{"inputTokens":4,"outputTokens":1},"latencyMs":1}
completions through the seam    1
POST /test {profileId:"no-such-profile"}
                                200 {"ok":false,"code":"profile-not-found",
                                     "message":"no inference profile named no-such-profile is configured"}
completions through the seam    1 (a refused profile makes no upstream call)
response contains settings path false; response contains "inference-keys" false
```

### 6. Store byte-identical; no secret in the committed artifacts

The probe writes only inside its temporary HOME. Around a probe run:

```
before  056e43d5d77cf79cc7d6062f8f1194bfbbe3720e5b43007173d89bd821905529  tasks/THSR-007.md
after   056e43d5d77cf79cc7d6062f8f1194bfbbe3720e5b43007173d89bd821905529  tasks/THSR-007.md
STORE_BYTE_IDENTICAL=yes
```

The transcript itself reports `secretLeak: false` and `settingsPathInTranscript: false`. A scan of
the committed tree shows the synthetic fixture keys only at their definition sites:

```
$ git grep -n -E "dod-(default|task-history|legacy)-gateway-key-7731" -- . | sed 's/:.*//' | sort | uniq -c
      3 docs/evidence/THSR-007/dod-probe.mjs
$ git grep -n -E "test-(default|task-history|probe)-gateway-key" -- . | sed 's/:.*//' | sort | uniq -c
      3 server/modules/llm-gateway/tests/inference-settings.test.ts
```

(Three occurrences in each file are the three fixture constants that DEFINE them; no response,
transcript or stored document carries the value.) No real credential, and no key value in any
response, is committed.

## AC coverage

- GET source/revision/profiles/warnings/legacy, `{ set, masked }`, no plaintext key — test
  “an empty GET…”, “a PUT creates…”, and DoD §1.
- PUT validates through `InferenceProfileRegistry`, refuses unknown/invalid fields, proves
  `expectedRevision`/`If-Match`, writes atomically with private modes, 409 without touching —
  tests “unknown fields and runtime-invalid values…”, “a stale revision is a 409…”, “a blank
  secret keeps the stored key file…”, DoD §2/§4.
- Both initial drafts and their differences, with no write — tests “the defaults draft…”, “the
  legacy draft…”, DoD §1/§3.
- `/test` = exactly one completion through `GatewayInferenceClient`, typed failure, no key/path,
  no report/task/session — tests “/test makes exactly one completion…”, “/test probes a draft…”,
  “/test returns the typed code…”, DoD §5.
- Write-only secret / blank keep / redaction — test “a PUT creates the document atomically…”,
  “a blank secret keeps the stored key file…”, DoD §4.
- Reuses the runtime validator and registry (no second parser) — `assertValidInferenceDocument`
  stages the candidate and calls `InferenceProfileRegistry.profileIds()`; `buildDocument` only
  normalizes field names/paths and never re-implements a range/enum/credential rule.
- Focused tests, typecheck, import-cycle and architecture ratchets, and the
  `scripts/suite-duration-baseline.tsv` row all pass/are present — command table above.

No UI, no automatic document creation on read, no silent legacy rewrite.
