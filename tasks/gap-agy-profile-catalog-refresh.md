---
id: gap-agy-profile-catalog-refresh
title: Refresh the agy profile model catalog after an unknown-model failure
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
  - gap-agy-stale-profile-model-repair
  - gap-composer-model-selection-send-race-and-error-visibility
---
## Proposal

The gateway profile catalog is discovered through an ACP child and cached for five minutes. When the gateway renames or removes a model, a session can keep a now-invalid id while the picker keeps serving the stale list until the TTL expires. The turn-time guard falls back, and the repair task fixes the row, but the composer still needs a way to refresh the catalog without waiting out the cache. This task adds per-profile cache invalidation and an explicit refresh path, wires invalidation to the unknown-model failure, and gives the fallback/error notice a "refresh model list" action. It also re-reads the catalog/active model on window focus so another client's repair is not invisible.

<!-- dedup-ref --> Mechanism dedup (2026-12-09): `gap-agy-turn-model-authoritative-resolution` adds the authoritative turn-time check; `gap-agy-stale-profile-model-repair` repairs the persisted pair; `codex-model-catalog-dynamic-model-list` (done) is the Codex dynamic-catalog precedent. `task-granularity-advice` returned `peers: []`, `mentions: []`. Kept separate: this is cache freshness and the explicit refresh surface, not turn resolution or row repair.

## Plan

1. Add `invalidateProfileCatalog(profileId)` and `refreshProfileCatalog(profileId)` to `AgyProviderModels` (and the catalog source beneath it). Invalidate clears the cached entry and any in-flight discovery for that profile; refresh awaits a new discovery and updates the cache. Keep per-profile isolation: refreshing one profile must not drop another profile's successful list.
2. Add a refresh surface to the models route (`GET /api/providers/:provider/models?refresh=1`, agy-specific or generic), forcing discovery for the requested profile(s); normal reads keep the TTL and single-flight behavior.
3. Wire invalidation to the failure path: the host driver's `AGY_MODEL_NOT_ADVERTISED` / `-32602` handling calls an injected `invalidateProfileCatalog(serviceProfileId)` callback; `AgyProvider` wires it to its model adapter. Do not import services from `list/agy` (AC-394). If the callback is absent, the turn guard still works; only the refresh hint is skipped.
4. Frontend: the model-fallback/error notice gets a "Refresh model list" action that calls the refresh route, updates `providerModelCatalog`, revalidates the current session selection, and clears a stale suggestion. The action must not change the selected model by itself.
5. On `window` focus / `visibilitychange`, re-read `active-model` and the agy model catalog for the open session (throttled), so a repair made in another tab is picked up without a full reload.
6. Tests: a fake catalog source that returns an old list, then a new list after invalidation/refresh; assert the old id is gone from the picker, the new id is present, and an unrelated profile's cache is untouched. Route test asserts `?refresh=1` bypasses the cache while a normal read uses it. Frontend test asserts the notice action triggers the refresh and the menu updates.
7. Log a structured refresh line with profile id and reason (`unknown-model`, `user-refresh`, `focus`); no secrets.

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-model-catalog-refresh.test.ts` exits 0 and covers: invalidation clears the old list; refresh returns the new list; a second normal read uses the refreshed cache; an unrelated profile's cache is unchanged; an unknown-model failure triggers invalidation.
- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider.routes.test.ts` exits 0 and asserts `GET /api/providers/agy/models?refresh=1` forces discovery while a normal read returns the cached list.
- [x] AC3 `npx vitest run src/modules/chat/tests/modelCatalogRefresh.test.tsx` exits 0 and covers: the notice action calls the refresh route, the menu drops the stale id and shows the new one, the current selection is revalidated, and focus/visibility re-read is throttled and does not loop.
- [x] AC4 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` exits 0, proving the new invalidation callback and route wiring did not add a directory cycle.
- [x] AC5 `npm run typecheck` exits 0.
- [x] AC6 Negative control: remove the invalidation call from the unknown-model path; AC1 must exit non-zero because the next read still returns the stale list. Restore it and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

## DoD

Use a fake catalog source that returns an old list first and a new list after the gateway changes. Drive a real turn with the old model, show the failure path triggers invalidation, and read the next `GET /api/providers/agy/models` (normal and `?refresh=1`) to prove the old id is gone and the new id is present. On a real page, use the fallback/error notice's refresh action and show the model menu updates without a reload; also verify a focus re-read picks up a catalog change made elsewhere. Evidence includes the old/new catalog JSON, the turn failure frame, the menu DOM before/after, and the structured refresh log.

## ADR-007 dark axis

- L_D 该轴仍暗,理由:本任务只新增 provider 内部的缓存失效/刷新读数与路由、前端刷新接线，未改动领域数据依赖，无 L_D 可测读数。
- L_G server-import-cycle-budget: new_cycles=0（AC4 绿：architecture-ratchet + server-import-cycle-budget 全绿，未新增目录环）

## Touches

- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/providers/list/agy/host/agy-profile-catalog.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/tests/agy-model-catalog-refresh.test.ts (new)
- server/modules/providers/tests/provider.routes.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/shared/api/clientCore.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/modelCatalogRefresh.test.tsx (new)
- tasks/gap-agy-profile-catalog-refresh.md (self-touch)