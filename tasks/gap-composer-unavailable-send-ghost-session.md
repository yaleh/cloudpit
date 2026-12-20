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

- [ ] In a new conversation with `isConnected === false` before the initial send, the composer retains the exact draft, does not mark a session processing, emits no `chat.send`, and does not create or navigate to a normal conversation row. A focused component test asserts all five readings and exits 0.
- [ ] A real browser test against an isolated server starts from New Session, blocks/closes the app WebSocket before submit, then reads the actual `POST /api/providers/sessions` count and session listing: the definitely-unsent attempt leaves no ordinary unbound conversation containing the failure text, the composer still contains the draft, and no provider session/transcript is fabricated.
- [ ] A connected first send remains a positive control: exactly one session allocation, one `chat.send`, and one correlated `chat.send.accepted`; the created conversation remains visible. A retry of a previously undelivered row still renders exactly one user row.
- [ ] If connectivity is lost after the send frame may have been handed to an OPEN socket and only the acceptance deadline expires, the client does not automatically delete the session or replay the frame. Preserve the existing `deliveryId` ambiguity handling and user-controlled retry behavior.
- [ ] Focused tests, the real-browser criterion, `npm run typecheck`, and `git diff --check` exit 0; the changed files are within this task's Touches.

## DoD

Drive both a known pre-send disconnection and a successful first send through a real browser and isolated server. The known-unsent branch leaves the user's draft available and no misleading ghost conversation; the positive control creates and accepts exactly one conversation. A separate ambiguous-ack branch remains conservative: no automatic replay or deletion when the server may have accepted the send. Evidence reads the actual session listing/database binding as well as the composer and WebSocket frames; a client-only DOM hide is not sufficient.

## Touches

- tasks/gap-composer-unavailable-send-ghost-session.md
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat/tests/sendDelivery.test.ts
- e2e/chat-new-session-send-unavailable.spec.ts (new)
- playwright.config.ts (only if the new spec needs a declared budget)