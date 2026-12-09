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

- [ ] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-model-repair.test.ts` exits 0 and covers: fallback writes the same profile plus the resolved model; a second identical call is idempotent; a cross-profile model is rejected; a catalog read failure performs no write.
- [ ] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-profile-binding.test.ts server/modules/providers/tests/provider.routes.test.ts` exits 0 and asserts the active-model response carries `modelSelectionProblem` for an invalid pair, null for a valid pair, `unverified` when the catalog read fails, and a `suggestedModel` for the invalid pair.
- [ ] AC3 `grep -n "recordResolvedModel" server/modules/providers/list/agy/host/agy-host-driver.provider.ts server/modules/providers/list/agy/agy.provider.ts server/modules/providers/provider.registry.ts` exits 0, proving the repair callback is injected rather than imported from the host leaf.
- [ ] AC4 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` exits 0, proving the new service and callback wiring did not add a directory cycle or an import-cycle regression.
- [ ] AC5 `npm run typecheck` exits 0.
- [ ] AC6 Negative control: disable the `recordResolvedModel` call in the fallback branch; AC1 must exit non-zero on the row-model assertion; restore the call and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

## DoD

Seed a temporary database with the production invalid pair. Drive one fallback turn through the real host driver and repair service. Read back the session row: `model` is the advertised resolved model, `service_profile_id` is unchanged, and the profile was not closed or rebound. Then call `GET /api/providers/agy/sessions/<id>/active-model` and show `modelSelectionProblem` is null while the suggestion is no longer needed. Repeat on a fresh row with no valid current model and show that no repair write occurs and the visible error remains. Evidence must include the before/after row, the active-model JSON, and the structured log line. The repair must be exercised through the dispatch path, not by a direct database helper call.

## Touches

- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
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