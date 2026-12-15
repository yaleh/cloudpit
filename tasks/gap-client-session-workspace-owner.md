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
- [ ] `npx vitest run src/modules/chat-session/tests/sessionWorkspaceController.test.ts` exits 0 for two independent sessions, frame ordering/replay cursor, activity transitions, history/realtime projection, and session switching.
- [ ] The same test proves WebSocket connection ownership remains app-scoped and viewport/scroll commands do not mutate the session transcript snapshot.
- [ ] `npm run typecheck` exits 0 and the existing session store/controller/realtime tests remain green.

## DoD
The session workspace owner is exercised by real ChatInterface frame/history paths; session facts are keyed by app session ID and written through one owner. App-level socket ownership, stable identity, and the separate viewport owner are preserved. Related ready tasks are completed first so their focused replay/reconciliation changes are incorporated, and all focused client tests pass.

## Touches
- tasks/gap-client-session-workspace-owner.md
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/shared/context/SessionProtectionContext.tsx
- src/modules/chat-session/tests/sessionWorkspaceController.test.ts