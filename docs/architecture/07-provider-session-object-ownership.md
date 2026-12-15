# Provider and session object ownership

## Decision

Treat coding-agent variation and session lifecycle as explicit object boundaries. Each provider-specific behavior, session-level transition, run, and process host has one owner with a narrow contract and one mutation path. Shared services coordinate those owners; they do not reproduce provider policy or maintain shadow lifecycle state.

This is not a requirement to turn every function into a class. Stateless transformations remain functions. Long-lived state, lifecycle policy, and replaceable agent behavior belong to objects with explicit responsibilities. A class or a closure-backed controller is an implementation choice; neither excuses unowned variation or state.

The proposed object relationships are in [07-provider-session-object-ownership.puml](./07-provider-session-object-ownership.puml).

## Current implementation

### Provider variation

`IProvider` already groups required facets such as runtime, models, auth, MCP, skills, sessions, and session synchronization, with optional capabilities such as host driver, fork, shell, token usage, and settings. `AbstractProvider` composes common facets, and `providerRegistry` constructs the concrete provider set. `providerRuntimeService` resolves the provider runtime and chooses resident-driver or per-run dispatch. These are useful adapter and strategy foundations; provider-specific session subclasses are not needed.

Some provider-specific policy still sits in shared orchestration. Examples include DSH's owner-scoped indexing path in `sessionSynchronizerService`, OpenCode's database-file watcher matching in `sessionsWatcherService`, Agy-specific launch/profile handling in the provider route and resident launch option resolver, and provider-name dispatch in conversation search and Git commit-message generation. These are known abstraction leaks: a new provider or a new provider behavior can require edits to shared callers. DSH authorization and ownership are security policy and must remain explicit when moved behind a declared capability.

The provider registry and the separate `PROVIDER_CAPABILITIES` table are also two provider description surfaces. Their agreement should be enforced at composition time or replaced by a single typed descriptor assembled by each provider registration. The current provider guide lists fewer providers than the registry, so the guide should be reconciled as provider wiring changes.

### Session and execution lifecycle

The durable application session is created by `sessionsService.createAppSession` and stored in one database row. Its stable app session ID is the address used by URLs, frontend stores, and chat frames. The provider-native session ID is learned later and stored as a mapping on that row. The gateway rewrites outbound frame IDs to the app ID and swallows `session_created`; this identity contract must not change.

Execution is intentionally split across different owners. `chatRunRegistry` owns per-turn run status, event sequencing, replay, and socket audience. `sessionHostManager` owns process hosts, session bindings, leases, and host-to-driver state. `providerRuntimeService` chooses resident versus per-run execution by consulting the stored lifecycle mode and provider capabilities. Preserve the distinction between a Run and a ProcessHost, but centralize the session-level decision that coordinates them.

Disposal is the clearest current policy gap. The single-session archive/delete path updates persisted session/transcript state and emits a closed event without using the bulk path's active-run/live-host protection. Lifecycle-mode switching separately closes a host and then updates the row. Those are multiple entry points implementing related lifecycle decisions.

### Client state

The browser correctly keeps the WebSocket connection app-scoped. Session message slots are keyed by app session ID, but transcript data, processing state, current selection/loading, replay references, and realtime stream buffers are held by different stores, contexts, hooks, and components. Consolidate session facts behind a session-keyed controller/store while keeping viewport geometry and scroll operations in a separate view owner.

## Proposed architecture

### ProviderAdapter

Each coding agent is a composed provider adapter selected through `ProviderRegistry`. Its typed descriptor declares implemented capabilities alongside the implementation. Capabilities should own the variation they name, including runtime/host driving, native session history and normalization, artifact synchronization and matching, transcript search, and launch metadata where applicable. A provider can omit an unsupported optional capability; shared callers use the capability contract rather than branching on provider ID.

Keep cross-cutting orchestration out of provider implementations only when it is genuinely provider-neutral. For example, a shared synchronizer may schedule scans and record common metrics, while the selected provider strategy supplies roots, ownership scope, file matching, and per-artifact indexing. Authentication and tenant/owner checks remain explicit policy objects with tests; they must not be weakened to make dispatch generic.

### Session and execution objects

- `Session` is the durable aggregate boundary for stable app identity, project/provider association, lifecycle preference, and the server-side provider-session mapping. Its repository is the persistence port. Provider-native identity remains private to server-side adapters and mapping services.
- `SessionExecution` is the session-level command and policy owner for `start`, `send`, `interrupt`, `changeMode`, and `dispose`. It resolves provider capability once for each transition and coordinates Run and host operations. It must not duplicate their internal state.
- `Run` owns one turn's state machine, terminal result, event sequence/replay contract, and delivery correlation. The registry may index runs and route replay/fanout, but it is not a second lifecycle policy owner and a run never belongs to a socket.
- `HostFleet` allocates and tracks shared process hosts and leases. `ProcessHost` owns one process lifecycle and its bindings. A `SessionExecution` holds a lease/reference, not a copied host record.
- `SessionExecutionRegistry` (or an equivalent factory boundary) creates/resolves the per-session coordinator. It is an index/composition service, not the place where start, abort, archive, and delete policies are independently reimplemented.

The coordinator resolves the current durable Session and provider adapter, then applies one transition policy. For disposal it must define behavior for idle sessions, active per-run execution, resident hosts, provider-native transcript artifacts, and partial failure. Single and bulk archive/delete entry points call the same policy and differ only in selection and reporting. A failed close must not silently delete the identity needed to recover or report the still-live execution.

### Client session workspace

Keep `WebSocketContext` app-scoped. Route normalized frames by app session ID to a `SessionWorkspaceController` (or equivalent external store) owning the session's transcript projection, activity, replay cursor, and pending delivery state. Keep selection of the active session at the workspace/navigation level. Keep scrolling, viewport measurements, and gesture state in a separate `TranscriptViewportController`; it observes the session projection but does not own transcript lifecycle.

## Invariants and design rules

1. The stable app session ID remains the only session address used in URLs, frontend stores, and chat frames. The provider-native ID remains a server-side mapping, except for the already documented sidebar surfaces.
2. `session_created` is captured server-side and never forwarded as a client chat frame.
3. One session-level execution policy owns start, mode change, interruption, and disposal. Run and ProcessHost remain separate state owners with no duplicated mutable state.
4. Provider differences are declared as typed capabilities/strategies at registration. Shared orchestration adds no provider-ID dispatch outside provider implementation code.
5. Every long-lived mutable state has one owner, explicit lifecycle/command methods, and one write path. Stateless parsing/mapping functions stay functions.
6. Cross-module imports use module barrels; the package graph remains acyclic. New packages are registered in the import-cycle manifest in the same change.
7. Structural acceptance demonstrates reduced recursive size or fan-out at the target boundary, not only a lower direct file count. Existing ratchets are not widened to pass a refactor.

## Quay implementation plan

The following is a proposed goal/task decomposition for later authoring through the Quay task ABI. It is not a set of created Quay records. Keep each task independently reviewable, declare all touched tests/docs/ratchets, and do not promote work until its acceptance checks are executable against the current tree.

### Goal: provider and session lifecycle ownership

Goal outcome: provider variation is dispatched through registered capabilities, and session execution transitions have one owner while preserving the session identity and event contracts.

Suggested goal-level exit conditions:

- Contract tests prove app/native ID separation, event rewriting, `session_created` capture, and the one-terminal-complete-per-run invariant remain unchanged.
- Single and bulk disposal share one coordinator policy for active runs and resident hosts; tests cover idle, active per-run, resident, and close-failure cases.
- Provider-specific dispatch in targeted shared orchestration is replaced by provider-owned strategies/capabilities, with security ownership checks preserved.
- The focused lifecycle/provider suites and all architecture/import-cycle ratchets pass without increasing their baselines.
- At least one targeted package shows a reproducible reduction in recursive lines or cross-boundary fan-out, without a relocation-only change.

### Suggested task sequence

1. **Session disposal coordinator and lifecycle contract tests.** Characterize current single/bulk delete and archive behavior; introduce the session-level disposal command; route both entry points through it; specify recovery semantics for failed host close. Touches should include the session service/route, execution composition, and focused tests.
2. **Provider artifact and synchronization strategies.** Move DSH ownership/index roots and watcher artifact matching behind provider-owned contracts. Keep authorization decisions explicit and add positive/negative ownership tests.
3. **Provider launch and transcript strategies.** Move Agy profile/launch metadata and provider-specific conversation search parsing behind declared capabilities; migrate Git commit-message provider selection only if it belongs to the same provider composition contract.
4. **Execution composition and capability consistency.** Resolve runtime/host capability through one typed provider descriptor; inject host dependencies at the composition root; mechanically validate descriptor/capability consistency and test provider resolution.
5. **Client session workspace ownership.** Consolidate session-keyed transcript/activity/replay state behind a controller/store while retaining app-level socket ownership and a separate viewport controller. Preserve stable app-ID addressing and session switching behavior.
6. **Architecture contract and documentation closeout.** Reconcile the provider guide, update handoff/realtime diagrams if data ownership changes, register any new import leaves, and record before/after ratchet readings for the targeted packages.

Dependencies: task 1 establishes lifecycle semantics before execution composition changes; tasks 2–4 depend on a stable capability/registration contract and can be split by independent provider behavior; task 5 can proceed separately but must preserve the identity contract; task 6 closes after its upstream behavior changes land. A Quay author should refine task IDs, exact Touches, and executable criterion commands against the then-current tree before filing.

## Current source map

| Concern | Current implementation |
| --- | --- |
| Provider contracts and optional facets | `server/shared/types/interfaces.ts`: `IProvider`, `IProviderHostDriver` |
| Provider composition | `server/modules/providers/provider.registry.ts`: provider registry and debug composition |
| Provider capability matrix | `server/modules/providers/services/provider-capabilities.service.ts`: `PROVIDER_CAPABILITIES` |
| Provider execution dispatch | `server/modules/providers/services/provider-runtime.service.ts`: resident/per-run dispatch |
| Durable session and mapping | `server/modules/providers/services/sessions/sessions.service.ts`; `server/modules/database/repositories/sessions.db.ts` |
| Per-turn run and event replay | `server/modules/websocket/services/dispatch/chat-run-registry.service.ts` |
| Process hosts, bindings, and leases | `server/modules/session-hosts/session-host-manager.service.ts` |
| Frontend app socket and session state | `src/shared/context/WebSocketContext.tsx`; `src/modules/chat-session/store/sessionStore.ts`; `src/modules/chat-session/hooks/chatSessionController.ts` |
| Architecture and state ratchets | `server/shared/tests/architecture-ratchet.test.ts`; `server/shared/tests/server-import-cycle-budget.test.ts` |

This document is an architectural proposal, not evidence that the proposed objects or migration tasks have been implemented. Update it when the ownership contract changes.
