---
id: gap-agy-cross-profile-restore-evidence
title: Verify agy cross-profile restore with isolated ACP evidence
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-gateway-auth-contract
  - gap-agy-service-profile-settings
  - gap-agy-profile-bound-model-selection
  - gap-agy-gateway-acp-binding
---
## Proposal
Add repeatable, isolated evidence that the shipped app can preserve one native agy ACP conversation while changing its bound service profile. agy 1.5.26 has already demonstrated both Google oauth-personal to gateway and gateway to Google oauth-personal using the same provider_session_id, replaying user, completed tool call/output, and assistant history, then correctly recalling a prior marker after selecting the target model. That is native behavior evidence, not proof of shipping application behavior. The app must fail closed on restore errors and never claim a fresh native session restored application history.

## Plan
After tasks 1–4, add a harness under experiments using a temporary HOME and agy data directory, with secret-safe output. Exercise Google-to-gateway and gateway-to-Google profile changes with prior user, assistant, and tool records, assert target model selection and a follow-up that recalls the marker without repeating the tool. Cover nonexistent provider session, unknown target model, deleted profile, missing secret, and failed session/load; each failure must prove session/new was not issued. Verify plain Close and Force close both terminate the resident process and preserve the app session binding/history, while Force close only bypasses the active lease gate. Do not use session/fork as a fallback.

## AC
- [x] `node experiments/agy-cross-profile-restore/probe.mjs --help` exits 0 and prints the required isolated HOME/data-dir, gateway URL, secret input method, and agy-version options without printing secret values.
- [x] `node experiments/agy-cross-profile-restore/probe.mjs --verify` exits 0 against agy 1.5.26 and a local gateway, producing a sanitized report with both Google-to-gateway and gateway-to-Google session/load replays, user/tool/assistant records, selected target model, and follow-up marker recall without repeated tool invocation.
- [x] `node experiments/agy-cross-profile-restore/probe.mjs --negative-cases` exits 0 only when nonexistent provider_session_id returns -32002, unknown target model returns -32602, missing gateway URL/key returns -32602, and missing/deleted profile plus failed load issue no session/new request.
- [x] `node experiments/agy-cross-profile-restore/probe.mjs --lifecycle` exits 0 only when plain Close and Force close each terminate the host while retaining the same application session binding and history; the report records that Force close bypasses the lease gate but does not rebind profiles.
- [x] `rg -n "session/fork" experiments/agy-cross-profile-restore` exits 1, confirming no fork-based restore fallback is implemented or claimed.

## DoD
A clean temporary HOME run against the actual supported agy 1.5.26 binary and local gateway produces reproducible, secret-redacted request/response evidence for both restore directions and all specified negative cases. The probe verifies application-level binding and prior-history continuity, confirms no fallback session/new after a failed load, records process termination/history preservation for both close modes, and leaves the user's normal agy data untouched.

## Evidence

Harness: `experiments/agy-cross-profile-restore/probe.mjs` + `README.md` + `fixtures/gateway-profile.json`. Real run 2026-12-08, `agy --version` = `1.5.26`, gateway `http://127.0.0.1:26510` (local, 19-model catalog incl. `v4.1flash`), isolated HOME under `/tmp`, key read from a `0600` file (never argv/stdout/report), OAuth token copied into the isolated data root. The real agy data root's conversation count was `100 -> 100` (`isolation.realDataUntouched=true`).

- AC1: `node experiments/agy-cross-profile-restore/probe.mjs --help` exit 0. Output names `--home`, `--data-dir`, `--gateway-url`, `--gateway-key-file` and `--google-token-file` (the two SECRET INPUT file options), `--agy-version` (default `1.5.26`), `--verify`, `--negative-cases`, `--lifecycle`. `agy-cross-profile-restore-evidence.test.ts` arm (a) runs it with a sentinel key in the environment and asserts the sentinel never appears.
- AC2: `--verify` exit 0, report `ok=true`.
  - Google→gateway: created under `google-official` — model `gemini-4-hydrogen-high`, built-in catalog (4), second turn completed `run_command`; host closed and the persisted row explicitly rebound to `gateway-local`; restore methods `initialize,authenticate,session/load,session/set_model,session/prompt`; replay `user=true,assistant=true,tool=true`; selected model `v4.1flash` (gateway catalog 19); follow-up recall `7391`, recall-turn tool calls `0`, `session/new` requests `0`.
  - gateway→Google: created under `gateway-local` — model `v4.1flash`, catalog 19, `run_command` completed; row rebound to `google-official`; restore methods `initialize,session/load,session/prompt` (native Google auth); replay user/assistant/tool `true`; selected model `gemini-4-hydrogen-high` (built-in catalog 4); recall `4826`, tool calls `0`, `session/new` `0`.
  - Persisted-binding proof: the profiles document lists a dead profile first (`settingsFirstProfileId=gateway-other` -> `http://127.0.0.1:9`); both rows restored their own `persistedProfileId` (`gateway-local` / `google-official`), so the restore did not infer the profile from Settings order.
- AC3: `--negative-cases` exit 0 (`ok=true`): nonexistent `provider_session_id` -> `-32002 Session not found: 00000000-0000-4000-8000-000000000000`, methods end at `session/load` (`session/new` 0); unknown target model -> `-32602 Unknown model ID: definitely-not-a-model`; gateway URL/key absent with `AGY_ACP_ENABLE_GATEWAY_AUTH=1` -> `-32602 Gateway authentication could not be configured: gateway URL is empty.`; deleted/unknown profile -> `AGY_SERVICE_PROFILE_UNKNOWN` with `spawned=false`; missing secret -> `AGY_SERVICE_PROFILE_SECRET_MISSING` with `spawned=false`; the failed-load arm records `sessionNewRequests=0`.
- AC4: `--lifecycle` exit 0 (`ok=true`): plain Close ended pid `1753051` (`processEnded=true`), `bindingUnchanged=true`, `profileRebound=false`; then a live `cron` lease refused an unforced close with `SESSION_HAS_ACTIVE_LEASES` (process alive), and `force:true` bypassed the gate and ended pid `1753647` (`bypassedLeaseGate=true, processEnded=true`), with `bindingUnchanged=true, profileRebound=false`; a post-force-close restore loaded the same provider session, replayed user/assistant/tool records, recalled `5164`, repeated no tool and issued no `session/new`.
- AC5: `rg -n "session/fork" experiments/agy-cross-profile-restore` exit 1 (no matches). The probe restores only through `session/load`; `agy-cross-profile-restore-evidence.test.ts` arm (b) pins the source and the zero-`session/new` assertion.
- Tests: `agy-cross-profile-restore-evidence.test.ts` 6/6 pass; `agy-profile-load-fail-closed.test.ts` 6/6 pass (the fake now answers the measured `-32002`; new arm (f) proves a cross-profile gateway restore surfaces the refusal, keeps the original provider session id and never issues `session/new`). `npm run typecheck` exit 0 (root + server + scripts).

## ADR-007
- L_G server-import-cycle-budget: cycles=0 (files=740 staticEdges=2973 dynamicEdges=4 sccs=[]; nodes=113 unresolvedInternal=17 <= budget 19; test 14/14 pass, 2026-12-08)

## Touches
- experiments/agy-cross-profile-restore/probe.mjs (new)
- experiments/agy-cross-profile-restore/README.md (new)
- experiments/agy-cross-profile-restore/fixtures/gateway-profile.json (new)
- server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts (new)
- server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- tasks/gap-agy-cross-profile-restore-evidence.md
