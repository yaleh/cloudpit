---
id: gap-agy-turn-model-authoritative-resolution
title: Resolve agy turn models against the live ACP advertised list
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

The agy resident host driver discards the model list that `session/new` and `session/load` advertise, even though `AgyAcpSessionResult.models.availableModels` is already in the ACP client contract and the gateway catalog discovery path already reads it. `adoptSessionResult` records only `currentModelId`, so a gateway-bound turn passes the persisted model id straight to `session/set_model`; when the gateway catalog has renamed or removed that id, ACP answers `-32602 Unknown model ID` before any prompt and the turn dies. This task makes the live ACP session's advertised list the authority at dispatch time: capture it on new/load, resolve the requested model against it, never call `set_model` with an unadvertised id, fall back to the session's already-running model with a visible `status: model_fallback` frame when possible, and emit a visible `kind: error` when no valid fallback exists.

<!-- dedup-ref --> Mechanism dedup (2026-12-09): `gap-agy-profile-bound-model-selection` (done) covers profile-bound offers and persistence; `gap-agy-cross-profile-restore-evidence` (done) covers restore; `gap-ac443-codex-resident-create-catalog-mismatch` (needs-human) is the Codex session-creation analogue, not this turn-dispatch mechanism. `task-granularity-advice` on the Touches returned `peers: []`, `mentions: []`. Kept separate: different provider and different failure point.

## Plan

1. Extend `AgyResidentSession` with `availableModels: Array<{ id: string; name?: string }> | null`. Fill it in `adoptSessionResult` from `result.models.availableModels`, normalizing blank/duplicate entries; keep `null` when the ACP response omits the field (older agy or a fake).
2. Add a pure resolver leaf `server/modules/providers/list/agy/host/agy-turn-model-resolution.ts` (new). Inputs: `requestedModel`, `currentModelId`, `advertisedModels`, `route`, `builtinFallback`. Outputs: `no-change | set | fallback | error`. Keep it free of DB/network imports so it can be unit-tested directly and the host driver stays under the 800-line oversize ratchet.
3. In `dispatchTurn`, after `ensureProviderSession`, call the resolver. Only `set` calls `client.setModel`. `fallback` uses the current advertised model, emits `createNormalizedMessage({ kind: 'status', status: 'model_fallback', requestedModel, resolvedModel, serviceProfileId, content, ... })`, and proceeds to `prompt` without `set_model`. `error` emits `kind: 'error'` with a stable code, requested model, supported models, and profile; it does not call `prompt` and settles the turn visibly.
4. When `advertisedModels` is null, keep the existing official built-in fallback and, for gateway routes, validate against the profile-offer catalog; never pass an unknown id through.
5. Wrap `ensureProviderSession` + resolution + `setModel` in a try/catch that emits a `kind: 'error'` frame (`AGY_MODEL_NOT_ADVERTISED` / `AGY_MODEL_SET_FAILED`) and rethrows so the dispatch still sends the terminal `complete`.
6. On `-32602 Unknown model ID`, retry once without `set_model` only when `session.modelId` is advertised; otherwise emit the error. Catalog cache invalidation belongs to `gap-agy-profile-catalog-refresh`.
7. Tests: a fake ACP server/driver whose `session/new` and `session/load` return `models.availableModels` and whose `session/set_model` rejects anything not in the list. Cover: valid set; unadvertised requested + valid current (zero set_model for the invalid id, `model_fallback` frame, prompt runs); unadvertised requested + no valid current (error frame, zero prompt); missing advertised list (existing official behavior); `-32602` retry.

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-turn-model-advertisement.test.ts` exits 0, and its output names the cases for "adopts availableModels from session/new and session/load", "uses an advertised requested model", "falls back to the current advertised model with zero set_model for the unadvertised id", "emits a visible error when neither requested nor current is advertised", and "keeps the official built-in fallback when no advertised list is returned".
- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts server/modules/providers/tests/agy-profile-load-fail-closed.test.ts` exits 0, proving the existing model_fallback and fail-closed contracts still pass.
- [x] AC3 `grep -n "resolveAgyTurnModel" server/modules/providers/list/agy/host/agy-host-driver.provider.ts` exits 0, proving the dispatch path uses the new resolver rather than the old `gatewayAuthFor ? requestedModel` passthrough.
- [x] AC4 `npx oxlint --config .oxlintrc.json server/modules/providers/list/agy/host/agy-turn-model-resolution.ts server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/host/agy-resident-state.ts` exits 0.
- [x] AC5 `npm run typecheck` exits 0.
- [x] AC6 Negative control: with the resolver's unadvertised branch temporarily bypassed (pass the requested id through), AC1 must exit non-zero and name the zero-`set_model`/fallback assertion; restore the file and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

## DoD

Reproduce the production shape through the real driver: a gateway-bound resident session whose persisted model is not in the ACP `models.availableModels`, with a different current model that is. Send one turn through `AgyHostDriver.run`. Read the writer frames and ACP call log: `session/set_model` is called zero times with the invalid id, exactly one `status: model_fallback` frame carries requested/resolved/profile, `session/prompt` runs, and a transcript row is produced. Then repeat with no valid current model and show the `kind: error` frame, zero prompts, and the supported-model list. The evidence must come from the real host driver + real ACP connection (a fake ACP process is acceptable; a mocked driver is not). Also record `npm run typecheck` and the existing sibling tests green. Do not silently rewrite the profile or add alias mapping.

## Evidence

All commands run from the task worktree `/data/home/yale/work/claudecodeui-worktrees/gap-agy-turn-model-authoritative-resolution` (branch `task/gap-agy-turn-model-authoritative-resolution`, based on develop; develop merged clean).

- AC1 PASS — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-turn-model-advertisement.test.ts` → 7 tests, 7 pass, 0 fail. The output names all five required cases: "adopts availableModels from session/new and session/load", "uses an advertised requested model", "falls back to the current advertised model with zero set_model for the unadvertised id", "emits a visible error when neither requested nor current is advertised", "keeps the official built-in fallback when no advertised list is returned".
- AC2 PASS — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts server/modules/providers/tests/agy-profile-load-fail-closed.test.ts` → 15 tests, 15 pass, 0 fail. `agy-profile-load-fail-closed.test.ts` (e) was updated to the new contract (the live advertised list is authority: an unadvertised gateway id falls back to the session's own current model with a visible `model_fallback` frame, never the official built-in, and the prompt still runs); the (a)–(d),(f) profile/load fail-closed arms are unchanged and green.
- AC3 PASS — `grep -n "resolveAgyTurnModel" server/modules/providers/list/agy/host/agy-host-driver.provider.ts` exits 0 (matches at the import and at `dispatchTurn`'s `const resolution = resolveAgyTurnModel({...})`); the old `gatewayAuthFor ? requestedModel` passthrough is gone.
- AC4 PASS — `npx oxlint --config .oxlintrc.json server/modules/providers/list/agy/host/agy-turn-model-resolution.ts server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/host/agy-resident-state.ts` exits 0 (no diagnostics).
- AC5 PASS — `npm run typecheck` exits 0 (root, server and scripts tsconfig projects).
- AC6 PASS — negative control. Mutation applied to `resolveAgyTurnModel`'s `advertisedModels !== null` branch (replaced the fallback + error returns with a requested-id passthrough):
  ```
  -    if (currentModelId !== null && advertised.has(currentModelId)) {
  -      return { action: 'fallback', modelId: currentModelId, requestedModel };
  -    }
  -    return {
  -      action: 'error',
  -      code: AGY_MODEL_NOT_ADVERTISED,
  -      requestedModel,
  -      supportedModels: [...advertised],
  -    };
  +    return { action: 'set', modelId: requestedModel, requestedModel, fallback: false };
  ```
  AC1 then exits 1 with 3 failing cases:
  - "falls back to the current advertised model with zero set_model for the unadvertised id" → `Error [AppError]: agy ACP session/set_model failed: Unknown model ID: legacy-custom-id` (the zero-`set_model` assertion is violated — the unadvertised id reached `session/set_model`).
  - "emits a visible error when neither requested nor current is advertised" → `agy ACP session/set_model failed: Unknown model ID: model-b`.
  - "the gateway route falls back to its current advertised model and produces a transcript row" → `agy ACP session/set_model failed: Unknown model ID: removed-gateway-model`.
  Restore: reverted the mutation block with the Edit tool (the resolver is a new, untracked file, so `git checkout -- server/modules/providers/list/agy/host/agy-turn-model-resolution.ts` does not apply); reran AC1 → 7/7 pass, exit 0.

### DoD readings (real `AgyHostDriver` + real `AgyAcpConnection`)

- DoD-fallback (gateway production shape; `agy-turn-model-advertisement.test.ts` case "the gateway route falls back to its current advertised model and produces a transcript row"): a gateway-authenticated fake `agy acp` advertises `[v4.1flash, gpt-5.5, qwen3.8-omni-flash]` with current `qwen3.8-omni-flash`; the persisted/requested id `removed-gateway-model` is absent. Readings: `session/set_model` is called 0 times (never with the invalid id); exactly one `kind: status, status: model_fallback` frame carries `requestedModel=removed-gateway-model`, `resolvedModel=qwen3.8-omni-flash`, `serviceProfileId=gateway-main`; `session/prompt` runs; `readSession().modelId=qwen3.8-omni-flash`; and the fake persisted a `transcript_full.jsonl` row.
- DoD-error (no valid current; case "emits a visible error when neither requested nor current is advertised"): a session advertising `[model-a]` with current `model-z` (not advertised) and requested `model-b` → one `kind: error` frame with `code=AGY_MODEL_NOT_ADVERTISED`, `requestedModel=model-b`, `supportedModels=[model-a]`, plus a `complete` with `success=false`; `session/prompt` and `session/set_model` never run.
- No profile is rewritten and no alias mapping is added: the resolver only decides which advertised id to select.
- Sibling suites green in the worktree: every `server/modules/providers/tests/agy-*.test.ts` (agy-resident-acp, agy-profile-launch-restore, agy-resident-only, agy-gateway-auth-contract, agy-profile-session-binding, agy-turn-segments, agy-transcript-origin/thinking, agy-read-facets, agy-permission-bridge, agy-acp-*, agy-settings, agy-profile-model-catalog, agy-cross-profile-restore-evidence, agy-profile-session-rebind, agy-resident-only-frontend, …) passes, and `server/shared/tests/architecture-ratchet.test.ts` is green (the driver stays at its 894-line baseline, so the oversize ratchet does not rise).
- Anti-drift: `anti-drift-touches-check` → `ANTI-DRIFT OK ... 5 actual file(s), all within declared Touches`.

### ADR-007 dark-axis record

- L_G server-import-cycle-budget: cycles=0 (the new `agy-turn-model-resolution.ts` leaf adds no file-level import cycle; `server/shared/tests/server-import-cycle-budget.test.ts` is green — `sccs=[]` for the scanned directories, directory manifest committed, no non-trivial SCC outside the baseline).

## Touches

- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/host/agy-turn-model-resolution.ts (new)
- server/modules/providers/tests/agy-turn-model-advertisement.test.ts (new)
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- tasks/gap-agy-turn-model-authoritative-resolution.md (self-touch)
