---
id: gap-client-session-workspace-owner
title: Give client session facts one workspace owner
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-session-disposal-coordinator
  - gap-chat-subscribe-replay-frame-idempotency
  - gap-chat-unkeyed-assistant-echo-across-tool-row
goal_ac: AC-513
---
## Proposal
Client transcript projection, processing/activity, replay cursor, pending delivery, current selection, and live stream buffers are distributed across the session store, contexts, hooks, and ChatInterface. Consolidate session-keyed client facts behind a SessionWorkspaceController/store while preserving the application-wide WebSocket and keeping transcript viewport/scroll state in its own view owner.

<!-- dedup-ref --> Separate from gap-chat-subscribe-replay-frame-idempotency and gap-chat-unkeyed-assistant-echo-across-tool-row: those ready tasks fix sequenced replay duplication and exact assistant-echo reconciliation; this task consolidates the owning client session state model and viewport boundary with distinct acceptance invariants.

## Plan
Introduce a session-keyed external controller/store with commands for normalized frame ingestion, transcript/history projection, activity and replay/delivery state. Keep WebSocketContext app-scoped and route by the stable app session ID. Adapt existing hooks/components as thin bindings to the owner. Keep scroll anchors, viewport measurements, and gestures in TranscriptViewportController, observing but not mutating transcript lifecycle. Preserve selection and session-switching behavior; do not duplicate server-authoritative busy state.

## AC
- [x] `npx vitest run src/modules/chat-session/tests/sessionWorkspaceController.test.ts` exits 0 for two independent sessions, frame ordering/replay cursor, activity transitions, history/realtime projection, and session switching.
- [x] The same test proves WebSocket connection ownership remains app-scoped and viewport/scroll commands do not mutate the session transcript snapshot.
- [x] `npm run typecheck` exits 0 and the existing session store/controller/realtime tests remain green.

## DoD
The session workspace owner is exercised by real ChatInterface frame/history paths; session facts are keyed by app session ID and written through one owner. App-level socket ownership, stable identity, and the separate viewport owner are preserved. Related ready tasks are completed first so their focused replay/reconciliation changes are incorporated, and all focused client tests pass.

## Evidence
- New owner: `src/modules/chat-session/store/sessionWorkspaceStore.ts` (selection, activity transitions, replay cursor, sequenced-frame identity, delivery write path, transcript snapshot), `sessionWorkspaceFrames.ts` (ordered frame ingestion over injected ports), `sessionWorkspaceStreams.ts` (per-session/per-block live stream buffers). `useSessionStore` now hands out the workspace; `useChatRealtimeHandlers` attaches the app socket once (idempotent per `subscribe` identity) and keeps only UI effects.
- `npx vitest run src/modules/chat-session/tests/sessionWorkspaceController.test.ts` → 5/5 passed, exit 0: two independent sessions, frame ordering/replay cursor, activity transitions, history/realtime projection, session switching, app-scoped connection, viewport-immutability.
- `npx vitest run src/modules/chat-session/tests/ <36 files importing useChatRealtimeHandlers>` → 200/200 passed, exit 0. `npx vitest run <35 files importing useSessionStore>` → 270/270 passed, exit 0.
- `npm run typecheck` → exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9/9, exit 0 (useChatRealtimeHandlers 796→313 lines; three new files 189/220/115 lines, all ≤260).
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/shared-domain-boundary.test.ts` → 22/22, exit 0 (the activity-frame store is injected to keep the store→hooks directory edge out).
- Related tasks gap-chat-subscribe-replay-frame-idempotency and gap-chat-unkeyed-assistant-echo-across-tool-row are done and their changes are in develop (the moved sequenced-frame and echo logic is preserved by the 200/200 run).

## ADR-007
该轴仍暗,理由:本任务只在 chat-session 内把既有会话事实收拢到一个新 owner（新增三个叶子文件、删除 hook 内的缓冲/去重逻辑），未改变包的依赖方向或 provider 边；architecture-ratchet 与 frontend-import-cycle-budget 均全绿，L_D/L_G 无新的可比读数。

## Touches
- tasks/gap-client-session-workspace-owner.md
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/shared/context/SessionProtectionContext.tsx
- src/modules/chat-session/tests/sessionWorkspaceController.test.ts
- src/modules/chat-session/store/sessionWorkspaceStore.ts
- src/modules/chat-session/store/sessionWorkspaceFrames.ts
- src/modules/chat-session/store/sessionWorkspaceStreams.ts