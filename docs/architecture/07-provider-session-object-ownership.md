# Provider and session object ownership

## Decision

Treat coding-agent variation and session lifecycle as explicit object boundaries. Each provider-specific behavior, session-level transition, run, and process host has one owner with a narrow contract and one mutation path. Shared services coordinate those owners; they do not reproduce provider policy or maintain shadow lifecycle state.

This is not a requirement to turn every function into a class. Stateless transformations remain functions. Long-lived state, lifecycle policy, and replaceable agent behavior belong to objects with explicit responsibilities. A class or a closure-backed controller is an implementation choice; neither excuses unowned variation or state.

The proposed object relationships are in [07-provider-session-object-ownership.puml](./07-provider-session-object-ownership.puml).

## Current implementation (shipped by GOAL-063)

### Provider variation

`IProvider` groups the required facets (runtime, models, auth, MCP, skills, sessions and session
synchronization) plus optional facets (host driver, settings surface, session artifact strategy).
`AbstractProvider` composes the common facets and `providerRegistry` constructs the seven shipped
providers — claude, codex, cursor, opencode, codebuddy, dsh and agy. `providerRuntimeService`
resolves the runtime and chooses resident-driver or per-run dispatch by reading the typed
descriptor (`providerRegistry.resolveProviderDescriptor`), whose capability row must agree with
the mounted facets (pinned by `provider-descriptor-consistency.test.ts`).

Provider-specific policy that used to sit in shared orchestration now lives in registered
provider-owned strategies, and the shared callers only validate, authorize and aggregate:

| Behaviour | Provider-owned declaration | Shared caller |
| --- | --- | --- |
| Transcript roots, owner scope, artifact matching, per-file indexing | `sessionSynchronizer.artifacts` on the provider (dsh and opencode declare one) | `provider-artifact-strategy.ts`, read by `session-synchronizer.service.ts` and `sessions-watcher.service.ts` |
| Session launch/profile metadata (provider, model, service profile) | `PROVIDER_LAUNCH_METADATA` strategy — only agy declares one (`bindSessionMetadata`, `recordedServiceProfileId`) | `provider.routes.ts` (`POST /sessions`) and `resolveProviderLaunchMetadata` / `recordedServiceProfileId` |
| Native transcript parsing for conversation search | `PROVIDER_CONVERSATION_SEARCH` strategy — claude, codex and agy register a parser | `resolveProviderConversationSearch` / `isSearchableProvider` in `session-conversations-search.service.ts` |

Absence is a behaviour, not an error: a provider with no launch-metadata strategy records and
restores nothing, and a provider with no parser is explicitly unsearchable rather than parsed by a
neighbour. DSH authorization and ownership checks were deliberately **not** generalized — the
remaining provider-name branches in shared code are the explicit DSH owner policy
(`session.provider !== 'dsh'`, `provider === 'dsh'`), and they must stay explicit.

Known remaining leaks, documented rather than hidden:

- `server/modules/git/git.routes.ts` still selects its commit-message backend with
  `provider === 'claude' | 'cursor'`. It was deferred as a separate integration boundary; moving it
  needs its own capability family.
- `server/modules/mcp-gateway/tools/read/mcp-session-search.ts` still allow-lists the `provider`
  query argument with a claude/codex branch.

### Session and execution lifecycle

The durable application session is created by `sessionsService.createAppSession` and stored in one
database row. Its stable app session ID is the address used by URLs, frontend stores, and chat
frames. The provider-native session ID is learned later and stored as a mapping on that row by
`sessionBindingService` / `sessionsDb.assignProviderSessionId`. The gateway rewrites outbound frame
IDs to the app ID and swallows `session_created`; this identity contract is unchanged and pinned by
`server/shared/tests/provider-session-ownership-architecture.test.ts`.

Execution remains intentionally split, with one policy owner for **disposal**. Start, interrupt and
mode change still have separate callers; unifying them is the first remaining gap (AC-515):

- `chatRunRegistry` owns per-turn run status, event sequencing, replay, and socket audience.
- `sessionHostManager` owns process hosts, session bindings, leases, and host-to-driver state.
- `providerRuntimeService` chooses resident versus per-run execution from the stored lifecycle mode
  and provider capabilities.
- `session-disposal.coordinator.ts` owns the **single** disposal policy. Both
  `sessionsService.deleteOrArchiveSessionById` and `bulkMaintainSessions` call it, so single and bulk
  archive/delete differ only in how they select sessions and report the outcome. The order is fixed:
  interruption (an owed run refuses) → host unbind/close → transcript removal → row mutation →
  `session.closed`. A rejecting host close leaves the durable row and its identity in place and
  reports `host-close-failed` / `SESSION_HOST_CLOSE_FAILED`, so a live execution cannot be stranded
  behind a deleted row.

### Client state

The browser keeps `WebSocketContext` app-scoped; the socket is never re-opened per session. A
React-free `SessionWorkspace` — `src/modules/chat-session/store/sessionWorkspaceStore.ts`, with
frame ingestion in `sessionWorkspaceFrames.ts` and per-session stream buckets in
`sessionWorkspaceStreams.ts` — owns the session-keyed facts: the transcript projection (through
`sessionStore`), the replay cursor and sequenced-frame identity, live per-session/per-block stream
buffers, activity transitions, selection, and the pending-delivery write path.
`useSessionStore` hands the workspace out and `useChatRealtimeHandlers` attaches the app's one
subscription to it and keeps only UI effects (permission prompts, sounds, title indicator,
model/permission notices, the token-budget frame, the post-turn refresh). Scrolling, viewport
measurement and gesture state stay in the separate viewport owner
(`src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts`); the workspace exposes no
scroll method.

Because stream buffers are keyed by session (and by block when the provider supplies one), two
sessions streaming at once no longer publish into one another's row — the limitation the
pre-workspace `ChatInterface`-scoped buffer had.

## Object boundaries (design)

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
4. Provider differences are declared as typed capabilities/strategies at registration. Shared orchestration adds no provider-ID dispatch outside provider implementation code; the one sanctioned exception is DSH ownership/authorization, which stays an explicit security check.
5. Every long-lived mutable state has one owner, explicit lifecycle/command methods, and one write path. Stateless parsing/mapping functions stay functions.
6. Cross-module imports use module barrels; the package graph remains acyclic. New packages are registered in the import-cycle manifest in the same change.
7. Structural acceptance demonstrates reduced recursive size or fan-out at the target boundary, not only a lower direct file count. Existing ratchets are not widened to pass a refactor.

## Quay implementation record

This sequence was executed as GOAL-063 (activated 2026-12-15). Each step's criterion is the
behavioural test that shipped with it; the goal-level closeout is AC-514.

1. **Session disposal coordinator and lifecycle contract tests.** `gap-session-disposal-coordinator`
   — `session-disposal.coordinator.ts` plus `session-disposal-coordinator.test.ts`.
2. **Provider artifact and synchronization strategies.** `gap-provider-session-artifact-owner` —
   `provider-artifact-strategy.ts` plus `provider-session-artifact-owner.test.ts`; DSH owner scope
   kept as explicit authorization.
3. **Provider launch and transcript strategies.** `gap-provider-launch-search-owner` —
   `PROVIDER_LAUNCH_METADATA` / `PROVIDER_CONVERSATION_SEARCH` plus
   `provider-launch-search-owner.test.ts`.
4. **Execution composition and capability consistency.** `gap-provider-capability-composition` —
   typed descriptor + injected host composition, pinned by `provider-descriptor-consistency.test.ts`
   and `provider-runtime-contract.test.ts`.
5. **Client session workspace ownership.** `gap-client-session-workspace-owner` — `SessionWorkspace`
   (`sessionWorkspaceStore.ts` / `sessionWorkspaceFrames.ts` / `sessionWorkspaceStreams.ts`) plus
   `sessionWorkspaceController.test.ts`.
6. **Architecture contract and documentation closeout.** This document, the provider guide, the
   realtime/handoff docs and the PlantUML diagram, with
   `provider-session-ownership-architecture.test.ts` as the structural reading.

Dependencies held as planned: disposal semantics landed before execution composition changes, and
the closeout landed after its upstream behaviour changes. Still open and deliberately out of this
goal's scope, as above: Git commit-message provider selection and the MCP search provider
allow-list.

## Structural readings (GOAL-063)

The goal's exit condition is a reproducible structural reduction, not a file move, and no existing
ratchet may be widened. The readings below are re-measured by
`server/shared/tests/provider-session-ownership-architecture.test.ts`; the "before" side is read
from the committed GOAL-063 activation revision (`git log --grep` → `git archive`, never a
working-tree checkout), and the ratchet side is the committed
`architecture-ratchet.baseline.json` compared with the same comparator the ratchet uses.

| Reading | Before | After | Instrument |
| --- | --- | --- | --- |
| `src/modules/chat-session/hooks` recursive lines (the boundary AC-513 rewrote) | 6615 | 6160 | `git archive <activation-rev>` vs the worktree, `lineCount`-summed |
| `src/modules/chat-session/store` recursive lines (the owner the facts entered) | 2808 | 3355 | same — the facts were moved into a named owner, not deleted |
| provider-name branches in the five shared-orchestration files GOAL-063 rewrote | 13 (committed pin) | 2 (both DSH ownership checks) | `providerNameBranches` over the real tree vs the committed baseline |
| provider-name branches in files outside the committed baseline | — | 0 | `compare(readings, baseline).violations` |
| directory / file import SCCs | 0 / the committed file-SCC baseline | 0 / unchanged | `server-import-cycle-budget.test.ts` |

The hooks reading is a recursive-size reduction at the targeted boundary while its responsibility
landed in a declared owner; the provider-dispatch reading is a fan-out reduction in shared callers.
Neither required a baseline raise.

## Remaining ownership gaps (GOAL-064)

The boundaries above answer "who owns provider variation and disposal". A read-only review of the
merged tree (2026-12-15, after the closeout fan-in) found seven ownership gaps that sit outside
GOAL-063's six criteria but decide how many places a new provider or a new session transition must
touch. They are recorded as GOAL-064 with executable criteria AC-515..AC-521; the table names the
current evidence, the chosen owner and the trade-off.

| Criterion | Current evidence | Chosen owner | Trade-off / why not the alternative |
| --- | --- | --- | --- |
| AC-515 | Only `dispose` is unified. `start` (`provider-runtime.service.ts` `run` + `sessionHostManager.trackPerRunTurn`), `interrupt` (`chat-control.service.ts` `abort`) and `changeMode` (`sessions.service.ts` `switchSessionLifecycleMode`) each re-implement ordering and failure semantics. | A stateless `SessionExecution` coordinator over injected commands; Run and ProcessHost stay owners. | A coordinator adds one indirection; merging Run/Host state is forbidden because it would duplicate the state those owners are defined by. |
| AC-516 | Provider registration is three surfaces: artifacts are a facet, while launch metadata (`resident-launch-options.service.ts` `PROVIDER_LAUNCH_METADATA`) and conversation search (`session-conversations-search.service.ts` `PROVIDER_CONVERSATION_SEARCH`) are frozen shared tables. `buildProviderDescriptor` reads the static `PROVIDER_CAPABILITIES` row, so it is a read model, not the single source. | Mount `launchMetadata?` and `conversationSearch?` as `IProvider` facets; keep the union table as a compile-time completeness check assembled from provider rows. | Touches `IProvider` and the import graph; the alternative (keep the tables) fixes "a new provider edits three places" as the design. |
| AC-517 | `getProviderCapabilities` is typed total but returns `undefined` for runtime-registered ids; `switchSessionLifecycleMode` dereferences `.lifecycleModes`, so a `debug` row raises a TypeError instead of `LIFECYCLE_MODE_NOT_SUPPORTED`. | Make the read partial (or refuse with a coded error) and route lifecycle reads through `resolveLifecycleModes`. | Tightening the type makes existing dereferences fail to compile — that is the red-first signal, not a reason to keep the lie. |
| AC-518 | `ProviderSessionArtifactScope` uses optional `ownerUserId`, so process and owner scopes are interchangeable; the DB layer still selects owner SQL by `provider === 'dsh'`. | A discriminated union (`owner` / `process`) plus an explicit owner-scope declaration; the DB layer takes a boolean while the SQL text stays visible. | Touches five strategy implementations; the alternative (optional field) makes the next owner-scoped provider copy the branch. |
| AC-519 | `listProviderArtifactWatchRoots` catches every strategy error and returns the roots collected so far, so a throwing strategy reads as "no roots" and a DSH owner root can vanish silently. | Separate "registry not installed" from "strategy failed"; propagate or record the failure, never encode it as `[]`. | The watcher's boot path may need to tolerate partial failure; the result type must then say so instead of hiding it. |
| AC-520 | `chatSessionController.ts` still has 8 `hooks.useState` + 14 `hooks.useRef`; the ratchet counts only identifier callees, so the property-access form reads 0 and the file is absent from `hookStateHeavy`. `SessionProtectionContext.tsx` hand-writes a listener set. | Finish the workspace migration, then teach `countThroughSyntaxTree` the property-access form; keep the baseline non-empty. | Tightening the instrument before the migration would turn the cluster into a baseline-external violation and force a forbidden widening. |
| AC-521 | Pins sit above measurement: provider-name branches 13→2, `lineBudget` 314842→314710, `session-host-manager` 1750→1747. | Re-pin to the measured values and add a freshness criterion with a +1 negative control. | A pin above measurement is legal but leaves headroom for a regression; the freshness test is what keeps the reduction honest. |

The gaps split cleanly into three kinds. AC-515 and AC-516 are **composition** gaps: the objects
exist but their construction is spread across callers. AC-517..AC-519 are **contract** gaps: a type
says more than the implementation knows. AC-520 and AC-521 are **instrument** gaps: the mechanical
ratchets cannot see the syntactic form the code actually uses, so they under-report the state
cluster and over-report the headroom. None of them is a reason to turn stateless functions into
classes, and none authorizes weakening DSH ownership or widening a ratchet.

## Current source map

| Concern | Current implementation |
| --- | --- |
| Provider contracts and optional facets | `server/shared/types/interfaces.ts`: `IProvider`, `IProviderHostDriver`, `IProviderSessionArtifactStrategy` |
| Provider composition | `server/modules/providers/provider.registry.ts`: registry, typed descriptors |
| Provider capability matrix | `server/modules/providers/services/provider-capabilities.service.ts`: `PROVIDER_CAPABILITIES`, `buildProviderDescriptor` |
| Provider execution dispatch | `server/modules/providers/services/provider-runtime.service.ts`: resident/per-run dispatch |
| Session launch/profile capability | `server/modules/providers/services/resident-launch-options.service.ts`: `PROVIDER_LAUNCH_METADATA` (agy) |
| Conversation search capability | `server/modules/providers/services/sessions/session-conversations-search.service.ts`: `PROVIDER_CONVERSATION_SEARCH` (claude/codex/agy) |
| Session artifact strategy door | `server/modules/providers/services/sessions/provider-artifact-strategy.ts` |
| Durable session and mapping | `server/modules/providers/services/sessions/sessions.service.ts`; `server/modules/database/repositories/sessions/sessions.db.ts`; `session-binding.db.ts` |
| Session-level disposal policy | `server/modules/providers/services/sessions/session-disposal.coordinator.ts` |
| Per-turn run and event replay | `server/modules/websocket/services/dispatch/chat-run-registry.service.ts`; writer in `chat-session-writer.service.ts` |
| Process hosts, bindings, and leases | `server/modules/session-hosts/session-host-manager.service.ts` |
| Client app socket and session workspace | `src/shared/context/WebSocketContext.tsx`; `src/modules/chat-session/store/sessionWorkspaceStore.ts` (+ `sessionWorkspaceFrames.ts`, `sessionWorkspaceStreams.ts`); `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts` |
| Client viewport owner | `src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts` |
| Architecture and state ratchets | `server/shared/tests/architecture-ratchet.test.ts`; `server/shared/tests/server-import-cycle-budget.test.ts` |
| Ownership architecture contract | `server/shared/tests/provider-session-ownership-architecture.test.ts` |

The proposed object boundaries above were implemented across GOAL-063's six tasks with behavioural
criteria for each; this document now describes shipped behaviour. GOAL-064 records the remaining
composition, contract and instrument gaps (AC-515..AC-521) and their chosen owners. Update this
document, the provider guide and the PlantUML diagram together when an ownership contract changes.
