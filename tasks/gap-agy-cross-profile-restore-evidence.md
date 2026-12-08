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
- [ ] `node experiments/agy-cross-profile-restore/probe.mjs --help` exits 0 and prints the required isolated HOME/data-dir, gateway URL, secret input method, and agy-version options without printing secret values.
- [ ] `node experiments/agy-cross-profile-restore/probe.mjs --verify` exits 0 against agy 1.5.26 and a local gateway, producing a sanitized report with both Google-to-gateway and gateway-to-Google session/load replays, user/tool/assistant records, selected target model, and follow-up marker recall without repeated tool invocation.
- [ ] `node experiments/agy-cross-profile-restore/probe.mjs --negative-cases` exits 0 only when nonexistent provider_session_id returns -32002, unknown target model returns -32602, missing gateway URL/key returns -32602, and missing/deleted profile plus failed load issue no session/new request.
- [ ] `node experiments/agy-cross-profile-restore/probe.mjs --lifecycle` exits 0 only when plain Close and Force close each terminate the host while retaining the same application session binding and history; the report records that Force close bypasses the lease gate but does not rebind profiles.
- [ ] `rg -n "session/fork" experiments/agy-cross-profile-restore` exits 1, confirming no fork-based restore fallback is implemented or claimed.

## DoD
A clean temporary HOME run against the actual supported agy 1.5.26 binary and local gateway produces reproducible, secret-redacted request/response evidence for both restore directions and all specified negative cases. The probe verifies application-level binding and prior-history continuity, confirms no fallback session/new after a failed load, records process termination/history preservation for both close modes, and leaves the user's normal agy data untouched.

## Touches
- experiments/agy-cross-profile-restore/probe.mjs (new)
- experiments/agy-cross-profile-restore/README.md (new)
- experiments/agy-cross-profile-restore/fixtures/gateway-profile.json (new)
- server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts (new)
- server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- tasks/gap-agy-cross-profile-restore-evidence.md