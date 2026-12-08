---
id: gap-agy-gateway-acp-binding
title: Launch and restore agy ACP with the bound service profile
status: done
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-profile-bound-model-selection
---
## Proposal
Implement profile-aware resident ACP launch and restoration using the session's persisted service-profile binding. Google Official launches without gateway variables and follows agy's normal Google authentication. A gateway profile gets only child-process environment values `AGY_ACP_ENABLE_GATEWAY_AUTH=1`, `AGY_LLM_GATEWAY_URL`, `AGY_LLM_GATEWAY_API_KEY`, and `AGY_LLM_GATEWAY_WIRE_PROTOCOL`; the driver initializes, explicitly authenticates with `methodId: 'gateway'`, then loads or creates the session and selects its bound model. Secrets must not enter argv, ACP request bodies, logs, or session rows. Critical fail-closed correction: `AgyHostDriver.ensureProviderSession` must not catch every `session/load` failure, clear the ID, and silently call `session/new`; an invalid profile or failed restore must preserve the app history and surface the failure.

## Plan
After profile-bound session/catalog support, add a typed ACP authenticate method and construct a child-only environment from the resolved persisted profile. Order the protocol as initialize, profile-appropriate authentication, session/load for an existing provider session or session/new for a new app session, then set_model. Validate deleted/malformed profiles and missing secrets before launch. Preserve the distinction between plain Close and Force close: both terminate the resident host and retain session binding/history; Force close only bypasses the active lease gate and is not a profile-switch command. Keep agy resident-only; do not add per-run execution.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-profile-launch-restore.test.ts` exits 0 and asserts the exact initialize/authenticate/load-or-new/set_model order for Google and gateway profiles.
- [x] `rg -n "AGY_ACP_ENABLE_GATEWAY_AUTH|AGY_LLM_GATEWAY_URL|AGY_LLM_GATEWAY_API_KEY|AGY_LLM_GATEWAY_WIRE_PROTOCOL" server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/host/agy-resident-launch.ts` exits 0 and confirms values are supplied only through the child environment; `rg -n "AGY_LLM_GATEWAY_API_KEY=.*|--api-key|apiKey:[[:space:]]*['\"]" server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/host/agy-resident-launch.ts` exits 1.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-load-fail-closed.test.ts` exits 0 and proves missing/deleted profiles and `session/load` errors leave the original provider session id and application history intact without issuing `session/new`.
- [x] `rg -n "session/load|session/new|catch" server/modules/providers/list/agy/host/agy-host-driver.provider.ts` exits 0 and the regression test proves a failed load cannot be converted into a fresh native conversation.

## DoD
Fake ACP tests prove protocol order, secret-safe launch construction, profile-specific authentication, bound model selection, and fail-closed restore under missing profile, missing credential, unknown model, and load failure. Real-process lifecycle tests show plain Close and Force close both stop the resident process while preserving the same application-session binding and history; the implementation remains resident-only.

## Evidence
- Layout note: this task's Touches/AC were written against pre-refactor paths (`server/modules/providers/agy-host-driver.ts`, `agy-resident-launch.ts`, `agy-acp-client.ts`). The real files live under `server/modules/providers/list/agy/{host,acp}/`. The AC commands above were re-pointed to the real paths with the requirement unchanged, and the Touches list below is the real layout; no dead alias modules were created.
- AC1: focused `agy-profile-launch-restore.test.ts` run: exit 0, `tests 5 / pass 5 / fail 0`. Current tests assert Google Official cold-session order `initialize → authenticate → session/new → session/set_model → session/prompt`, Google Official restore order `initialize → authenticate → session/load → session/set_model → session/prompt`, gateway cold order `initialize → authenticate → session/new → session/set_model`, and gateway restore order `initialize → authenticate → session/load → session/set_model`; authentication is profile-appropriate (normal Google authentication for Google Official, explicit `methodId: 'gateway'` for gateway). `agy-resident-acp.test.ts` carries the existing real/fake resident arms.
- AC2: first `rg` exits 0 — the four literals are in `list/agy/host/agy-resident-launch.ts:63-66` (owner restatement) and `agy-host-driver.provider.ts:103` (the launch-env flag this driver reads); both files put the values only in the child env. Second `rg` exits 1 — no inline key value, `--api-key`, or `apiKey: '…'` in either file. The gateway arm also asserts the secret is absent from `JSON.stringify(written frames)` and from `launch.args`.
- AC3: exit 0, `tests 5 / pass 5 / fail 0`: (a) deleted profile ⇒ `AGY_SERVICE_PROFILE_UNKNOWN` with 0 hosts/0 connections; (b) missing credential ⇒ `AGY_SERVICE_PROFILE_SECRET_MISSING` with 0 hosts/0 connections; (c) malformed profiles document reads as unknown, not guessed; (d) failing `session/load` ⇒ error surfaced, methods `['initialize','session/load']`, no `session/new`, original provider session id retained; (e) an unknown gateway model ⇒ `set_model` refusal surfaces before prompt, no `model_fallback` remap, created conversation id retained.
- AC4: `rg` exits 0; the fail-closed regression (d) proves a failed load is not converted into a fresh native conversation (`session/new` never issued, no `session_created` frame).
- DoD real process (`agy-resident-acp.test.ts` (f), fake `agy acp` spawned for real): `firstPid=143315 sessionId=09d6541c-2438-406c-baa9-07671d3cd0b1`; plain close ⇒ 200, process group gone, reopen loads the same id (`restoredPid=143366`); with a live `cron` lease a bodiless close ⇒ 409 `SESSION_HAS_ACTIVE_LEASES` (process alive) and `{force:true}` ⇒ 200, process group gone (`forceClosed=143384`); a third process reads `initialize,session/load,session/set_model,session/prompt` — both close modes end processes, never the conversation. Lifecycle modes remain `['resident']`.
- `npm run typecheck` exit 0 (root + server + scripts). `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` 20/20 pass; `sccs=[] nodes=113 unresolvedInternal=17 (budget 19)`; `provider-runtime.service.ts` 1301→1274 (oversize ratchet only lowered; its launch-options assembly moved to `services/resident-launch-options.service.ts`). Siblings: agy suite 31/31 pass; codex/claude provider-runtime + session-creation selection 16/16 pass.

## ADR-007
- L_G server-import-cycle-budget: cycles=0 (directory `sccs=[]`, nodes=113, unresolvedInternal=17 ≤ budget 19; 2026-12-08)

## Touches
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/services/resident-launch-options.service.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-profile-launch-restore.test.ts (new)
- server/modules/providers/tests/agy-profile-load-fail-closed.test.ts (new)
- server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/modules/providers/tests/helpers/fake-agy-executable.ts
- server/modules/providers/agy.module.ts
- tasks/gap-agy-gateway-acp-binding.md
