---
id: gap-agy-stale-profile-model-repair
title: Repair a stale agy profile/model pair on the session row
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-turn-model-authoritative-resolution
---
## Proposal

The incident leaves the session row with an impossible pair: `service_profile_id=tokyo-alpha` and `model=gemini-4-hydrogen-high`, while the live profile catalog no longer offers that model. Turn-time validation stops the turn from dying, but the bad row remains and every cold load repeats the fallback. This task repairs the row: when the dispatch resolver falls back from an unadvertised requested model to the session's already-running model, record the resolved model under the SAME service profile. It also makes `GET /active-model` report a machine-readable problem for an invalid agy pair, plus a suggested model, so the composer can show what is wrong instead of presenting the pair as normal.

<!-- dedup-ref --> Mechanism dedup (2026-12-09): `gap-agy-profile-bound-model-selection` (done) is the write-time validation and persistence this task extends; `gap-agy-turn-model-authoritative-resolution` is the turn-time guard. `task-granularity-advice` returned `peers: []`, `mentions: []`. Kept separate: write-time validation already exists; this task is post-drift repair plus read-side visibility.

## Plan

1. Add an optional `recordResolvedModel` dependency to `AgyHostDriver`. When the resolver returns `fallback`, call it with `{ appSessionId, requestedModel, resolvedModel, serviceProfileId, reason: 'not-advertised' }`. Direct constructions and tests keep working without the dependency.
2. Implement the recorder in `server/modules/providers/services/agy-model-repair.service.ts` (new). Validate that `resolvedModel` is an offer of the same profile (use the injected catalog or the ACP advertised list), then write `{ model, serviceProfileId }` through `sessionProfileBindingDb.write`. Preserve the profile id; never change it. Make the write idempotent and non-fatal: a write failure logs and does not block the turn.
3. Wire the recorder at the composition root: `provider.registry.ts` constructs the repair service and passes the callback into `AgyProvider`, which passes it to the host driver. Do not import `providers/services` from `list/agy` (AC-394 directory-cycle rule); the host leaf receives a callback.
4. Extend the server `ProviderSessionModel` contract with `modelSelectionProblem` and `suggestedModel`. In the active-model path (`session-model-resolver.ts` and/or `provider.routes.ts`), for agy validate the recorded `(serviceProfileId, model)` against `getProviderModels('agy')`: `ok`, `invalid` (with code and supported models), or `unverified` when discovery fails. Do not update the row on GET.
5. `suggestedModel` prefers the live host's current advertised model. When no host is live, a valid default/first offer of the same profile may be suggested, never written.
6. Tests: a temp DB session seeded with an invalid pair; a fallback turn repairs it; the restored `active-model` has no problem; the profile id is unchanged; a valid pair is untouched; a catalog read failure returns `unverified` and performs no write; a cross-profile model is rejected.
7. Add a structured log line `[agy] model fallback session=... requested=... resolved=... profile=... reason=not-advertised` with no secrets.

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-model-repair.test.ts` exits 0 and covers: fallback writes the same profile plus the resolved model; a second identical call is idempotent; a cross-profile model is rejected; a catalog read failure performs no write.
- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-profile-binding.test.ts server/modules/providers/tests/provider.routes.test.ts` exits 0 and asserts the active-model response carries `modelSelectionProblem` for an invalid pair, null for a valid pair, `unverified` when the catalog read fails, and a `suggestedModel` for the invalid pair.
- [x] AC3 `grep -n "recordResolvedModel" server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/agy.provider.ts server/modules/providers/provider.registry.ts` exits 0, proving the repair callback is injected rather than imported from the host leaf.
- [x] AC4 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` exits 0, proving the new service and callback wiring did not add a directory cycle or an import-cycle regression.
- [x] AC5 `npm run typecheck` exits 0.
- [x] AC6 Negative control: disable the `recordResolvedModel` call in the fallback branch; AC1 must exit non-zero on the row-model assertion; restore the call and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

## DoD

Seed a temporary database with the production invalid pair. Drive one fallback turn through the real host driver and repair service. Read back the session row: `model` is the advertised resolved model, `service_profile_id` is unchanged, and the profile was not closed or rebound. Then call `GET /api/providers/agy/sessions/<id>/active-model` and show `modelSelectionProblem` is null while the suggestion is no longer needed. Repeat on a fresh row with no valid current model and show that no repair write occurs and the visible error remains. Evidence must include the before/after row, the active-model JSON, and the structured log line. The repair must be exercised through the dispatch path, not by a direct database helper call.

## Touches

- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/host/agy-turn-model-resolution.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/provider.registry.ts
- server/modules/providers/services/agy-model-repair.service.ts (new)
- server/modules/providers/services/runtime/session-model-resolver.ts
- server/modules/providers/provider.routes.ts
- server/shared/types/provider-launch.ts
- server/modules/providers/tests/agy-model-repair.test.ts (new)
- server/modules/providers/tests/agy-session-profile-binding.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- tasks/gap-agy-stale-profile-model-repair.md (self-touch)

## Evidence

Implementation commit: `ea9091927` on `task/gap-agy-stale-profile-model-repair`.

Layout note: `agy-host-driver.provider.ts` (894 lines) and `provider.routes.ts` (1204 lines) are oversize-ratchet pins, so the implementation stays net ≤ pin by moving the driver's session-state reads into `list/agy/host/agy-resident-state.ts` and the fallback input type into `list/agy/host/agy-turn-model-resolution.ts`; both host files are declared in Touches. `provider-launch.ts` stays 795 ≤ 800. No new directory was created (the new service and test sit in existing directories).

### AC1 — `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-model-repair.test.ts`

```
✔ a fallback turn repairs the row under the same profile, idempotently
✔ a model offered only by another profile, or a different run profile, is rejected
✔ a catalog read failure performs no write
ℹ tests 3  pass 3  fail 0
```

The first case drives `AgyHostDriver.run` with an in-memory ACP agent; the recorder is `createAgyModelRepairService(...).recordResolvedModel` wired exactly where the registry puts it. Assertions: row `model=v4.1flash`, `service_profile_id=gateway-main` unchanged, one write, structured log line; second identical turn → still one write. Cross-profile model and different run profile → `rejected`, zero writes. Catalog failure → `rejected`, zero writes, failure logged.

### AC2 — active-model problem report

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-session-profile-binding.test.ts \
  server/modules/providers/tests/provider.routes.test.ts
ℹ tests 13  pass 13  fail 0
```

New unit arm `(f)` asserts valid pair → `modelSelectionProblem=null`; invalid pair → `status=invalid`, `code=AGY_MODEL_NOT_ADVERTISED`, `supportedModels=['v4.1flash','gpt-5.5']`, live-host suggestion preferred and first-offer suggestion without a host; catalog failure → `status=unverified`, `code=AGY_MODEL_CATALOG_UNAVAILABLE`, `suggestedModel=null`; read side performed 0 writes; non-agy neutral. New HTTP test asserts the same over `GET /api/providers/agy/sessions/<id>/active-model`: valid → null; invalid → `invalid` + `supportedModels=['v4.1flash']` + `suggestedModel='v4.1flash'`; catalog failure → `unverified`; the row is unchanged after every GET.

### AC3 — injection grep

```
$ grep -n "recordResolvedModel" server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/agy.provider.ts server/modules/providers/provider.registry.ts
agy.provider.ts:139:  constructor(options: { recordResolvedModel?: AgyHostDriverOptions['recordResolvedModel'] } = {}) {
agy.provider.ts:153:      ...(options.recordResolvedModel ? { recordResolvedModel: options.recordResolvedModel } : {}),
agy-host-driver.provider.ts:110:  recordResolvedModel?: (fallback: AgyResolvedModelFallback) => unknown;
agy-host-driver.provider.ts:191:  private readonly recordResolvedModel: ...
agy-host-driver.provider.ts:212:    this.recordResolvedModel = options.recordResolvedModel ?? null;
agy-host-driver.provider.ts:613:        await this.recordResolvedModel?.({
provider.registry.ts:34:    recordResolvedModel: (fallback) => agyModelRepairService.recordResolvedModel(fallback),
grep-exit=0
```

### AC4 — architecture ratchet + import-cycle budget

```
$ npx tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts
files=760 staticEdges=3050 dynamicEdges=4 sccs=[]
ℹ tests 20  pass 20  fail 0
```

Oversize pins: `agy-host-driver.provider.ts` 893 ≤ 894, `provider.routes.ts` 1204 ≤ 1204, `provider-launch.ts` 795 ≤ 800; no ratchet violations printed. Directory SCCs remain `sccs=[]` (no new directory cycle from `services/<->list/agy/host`).

### AC5 — typecheck

```
$ npm run typecheck
> tsc --noEmit -p tsconfig.json && tsc --noEmit -p server/tsconfig.json && tsc --noEmit -p scripts/tsconfig.json
(no output; exit 0)
```

### AC6 — negative control (mutation)

Mutation diff (disable the fallback repair branch):

```diff
-    if (resolution.action === 'fallback') {
+    if (false && resolution.action === 'fallback') {
       // The row still names the unadvertised id; repair it under the SAME profile.
```

AC1 under the mutation: exit 1. Failing assertion, exactly:

```
✖ a fallback turn repairs the row under the same profile, idempotently
AssertionError [ERR_ASSERTION]: the row records the model the turn actually ran on
  actual: 'removed-gateway-model'
  expected: 'v4.1flash'
  at server/modules/providers/tests/agy-model-repair.test.ts:320:14
```

Restore + rerun:

```
$ git checkout -- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-model-repair.test.ts
ℹ tests 3  pass 3  fail 0
```

### DoD — dispatch-path repair, read-back row, active-model JSON, structured log

Temp DB, real `AgyHostDriver` + `AgyAcpConnection` (in-memory ACP agent), repair recorder wired as in `provider.registry.ts`, shipping `providerRouter` mounted for the GET.

Scenario 1 — stale pair (`removed-gateway-model` under `gateway-main`):

```
=== BEFORE (dod-stale row) ===
{"provider":"agy","model":"removed-gateway-model","service_profile_id":"gateway-main"}
[agy] model fallback session=dod-stale requested=removed-gateway-model resolved=v4.1flash profile=gateway-main reason=not-advertised
[agy] model repair session=dod-stale requested=removed-gateway-model resolved=v4.1flash profile=gateway-main reason=not-advertised
=== AFTER (dod-stale row) ===
{"provider":"agy","model":"v4.1flash","service_profile_id":"gateway-main"}
=== ACTIVE-MODEL (dod-stale) ===
{"success":true,"data":{"provider":"agy","sessionId":"dod-stale","model":"v4.1flash","effort":null,"permissionMode":null,"modelProviderId":null,"modelProviderProblem":null,"source":"session","serviceProfileId":"gateway-main","modelSelectionProblem":null,"suggestedModel":null}}
=== LIVE SESSION (dod-stale) ===
{"hostId":"agy-host-dod-stale","pid":918302,"sessionId":"acp-dod-stale","modelId":"v4.1flash","lastStopReason":"end_turn","availableCommands":null,"availableModels":[{"id":"v4.1flash","name":"v4.1flash"}],"busy":false}
```

`service_profile_id` is unchanged (`gateway-main`); the profile was neither closed nor rebound (same row, same host). `modelSelectionProblem` is null and no suggestion is needed.

Scenario 2 — fresh row, no runnable current model (`removed-again`; live current `gone-model` is also unadvertised):

```
=== BEFORE (dod-unrepairable row) ===
{"provider":"agy","model":"removed-again","service_profile_id":"gateway-main"}
=== ERROR FRAME (dod-unrepairable) ===
{"kind":"error","provider":"agy","sessionId":"acp-dod-unrepairable","content":"Model \"removed-again\" is not advertised by the live agy ACP session and no advertised current model is available; supported models: [v4.1flash].","code":"AGY_MODEL_NOT_ADVERTISED","requestedModel":"removed-again","supportedModels":["v4.1flash"],"serviceProfileId":"gateway-main",...}
=== AFTER (dod-unrepairable row) ===
{"provider":"agy","model":"removed-again","service_profile_id":"gateway-main"}
=== ACTIVE-MODEL (dod-unrepairable) ===
{"success":true,"data":{"provider":"agy","sessionId":"dod-unrepairable","model":"removed-again",...,"modelSelectionProblem":{"status":"invalid","code":"AGY_MODEL_NOT_ADVERTISED","message":"Model \"removed-again\" is not offered by agy service profile \"gateway-main\".","serviceProfileId":"gateway-main","supportedModels":["v4.1flash"]},"suggestedModel":"v4.1flash"}}
```

No repair write occurred (row unchanged) and the visible error remains; the read side reports `invalid` plus a suggestion.

### ADR-007

- L_G server-import-cycle-budget: sccs=0（目录级 SCC 为 0；files=760 staticEdges=3050 dynamicEdges=4，architecture-ratchet 20/20 通过）
