---
id: gap-composer-unavailable-send-ghost-session
title: Do not leave a ghost new conversation when the composer knows the initial
  send cannot reach WebSocket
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

A concrete failed-send example (`3e773cb0-6132-4fed-b67c-cb999b35b3b5`, created 2026-12-20 07:46:13 UTC) left a visible Claude session whose `provider_session_id` and `jsonl_path` were both null, whose `updated_at` never advanced, and whose transcript name was `Send failed · server`. The current first-send path still calls `createChatSession()` and `onSessionEstablished()` before it checks `isConnected === false` in `src/modules/chat-composer/hooks/useChatComposerState.ts`; in that known-not-open case it returns without sending `chat.send`, but the newly allocated row remains in the session list. The shared-instance cookie WebSocket startup defect has since been fixed and deployed, so this task is for the still-present generic failure path and must be validated against the current build, not treated as proof that the old shared JWT bug remains.

<!-- dedup-ref --> Related but distinct completed work: `gap-activity-send-unreachable-draft-retry` preserves the draft and marks an unavailable send failed; `gap-activity-send-retry-duplicates-user-row` fixes one-to-one transcript reconciliation on retry; `gap-chat-send-accepted-ack-correlation` distinguishes server acceptance from unrelated frames. `gap-live-voice-new-session-entry-allocates-session` intentionally allocates a session when a user enters Live Voice; this task concerns a typed composer send that is definitively unable to leave the browser. None owns the unbound composer-created row observed here. Keep uncertain ack-timeout behavior separate from the definitely-unsent, non-OPEN socket case.

## AC

- [x] In a new conversation with `isConnected === false` before the initial send, the composer retains the exact draft, does not mark a session processing, emits no `chat.send`, and does not create or navigate to a normal conversation row. A focused component test asserts all five readings and exits 0.
- [x] A real browser test against an isolated server starts from New Session, blocks/closes the app WebSocket before submit, then reads the actual `POST /api/providers/sessions` count and session listing: the definitely-unsent attempt leaves no ordinary unbound conversation containing the failure text, the composer still contains the draft, and no provider session/transcript is fabricated.
- [x] A connected first send remains a positive control: exactly one session allocation, one `chat.send`, and one correlated `chat.send.accepted`; the created conversation remains visible. A retry of a previously undelivered row still renders exactly one user row.
- [x] If connectivity is lost after the send frame may have been handed to an OPEN socket and only the acceptance deadline expires, the client does not automatically delete the session or replay the frame. Preserve the existing `deliveryId` ambiguity handling and user-controlled retry behavior.
- [x] Focused tests, the real-browser criterion, `npm run typecheck`, and `git diff --check` exit 0; the changed files are within this task's Touches.

## DoD

Drive both a known pre-send disconnection and a successful first send through a real browser and isolated server. The known-unsent branch leaves the user's draft available and no misleading ghost conversation; the positive control creates and accepts exactly one conversation. A separate ambiguous-ack branch remains conservative: no automatic replay or deletion when the server may have accepted the send. Evidence reads the actual session listing/database binding as well as the composer and WebSocket frames; a client-only DOM hide is not sufficient.

## Touches

- tasks/gap-composer-unavailable-send-ghost-session.md
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat/tests/sendDelivery.test.ts
- e2e/chat-new-session-send-unavailable.spec.ts (new)
- playwright.config.ts (only if the new spec needs a declared budget)

## Evidence

### The change

`useChatComposerState.handleSubmit` now declares the `isConnected === false` branch BEFORE the attachment upload and the brand-new-session allocation (`createChatSession` → `POST /api/providers/sessions` → `onSessionEstablished` navigation). Previously the guard sat after `onSessionEstablished`, so a known pre-send disconnection still minted a server session row and navigated to it, leaving an unbound ghost conversation. Placing the guard earlier also means no attachment upload and no optimistic transcript row is performed for a frame that cannot leave. Net lines in the hook are unchanged (the grandfathered line-budget pin is 1493 and stays 1493).

### Falsifiers (each run against the pre-fix placement, then restored)

- Component: with the guard bypassed, `sendDelivery.test.ts` reds on `sessionWrites` (`POST /api/providers/sessions` body carries the draft as `initialMessage`) — the ghost row the task describes. 2 failed / 13 passed.
- Real browser: with the guard bypassed, the negative arm reds on `a send that cannot leave the browser must not POST a conversation allocation`, printing the observed `http://127.0.0.1:<port>/api/providers/sessions`.

### Readings

- L_D phase-declare: docLines=0 codeLines=590 ratio=0.000 verdict=PASS
- L_G server-import-cycle-budget: files=1017 staticEdges=4162 dynamicEdges=10 sccs=[] (directory-level cycles=0), 16/16 pass, unresolvedInternal=18/19
- Focused component: `npx vitest run src/modules/chat/tests/sendDelivery.test.ts` → 15 passed (15), exit 0. New case: `a closed socket on the first message of a new conversation allocates no session and opens nothing` asserts no `POST /api/providers/sessions`, no `onSessionEstablished`, no `addMessage`, no `onSessionProcessing`, no `sendMessage`, `sendFailed === true`, and the exact draft retained.
- Real browser: `npx playwright test e2e/chat-new-session-send-unavailable.spec.ts` → `2 passed (27.6s)` (boot + both servers + browser launch included), exit 0. Arm (a) `unavailable.allocations=0 unavailable.conversations=26 draftKept=true`; arm (b) `connected.allocations=1` with one correlated `chat.send.accepted`; arm (c) `ambiguous.allocations=1 ambiguous.sessionKept=true retry.rows=1`.
- `npm run typecheck` → exit 0 (root + server + scripts tsconfigs), re-run after the final comment trim.
- `git diff --check` → exit 0.
- architecture-ratchet: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 10/10 pass; `useChatComposerState.ts` stays at its pinned 1493 lines.
- anti-drift-touches-check → `ANTI-DRIFT OK: 4 actual file(s), all within declared Touches (5 glob(s))`, exit 0 (re-run after merging develop).
- registry-bare-filename-scan `--check` → exit 1 with `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`. This is the scanner's own delta canary, not a bare-pin finding: this checkout has no `plugin/scripts/quay-deliver.ts` carrier, so the canary can never be found. The mechanical fan-in records `dead-set-check: not-applicable` for a non-quay-shaped tree; no carrier is fabricated.

### Notes

- Arm (c) opens a session created over REST so the ambiguous send is about an EXISTING row: the expired acceptance deadline neither deletes the session nor retransmits the frame, and only the user's retry produces a second `chat.send` (one accepted, exactly one user row). In a brand-new conversation the composer navigates onto the freshly allocated scope, which is the allocation reading arm (b) covers.
- The real-browser arm's transport seam is the app's own `window.WebSocket`: the negative arm replaces it with a socket that never opens (a refused real connection reads `OPEN` in the window before its close lands, and the app's 3 s reconnect re-opens that window, so a submit could race it). Nothing above the transport is stubbed.
- `playwright.config.ts` gained a `SPEC_BUDGET_MS` entry (240_000) for the new file; the shipped 5 s acceptance deadline is read as-is rather than shortened through `VITE_SEND_DELIVERY_TIMEOUT_MS`.
