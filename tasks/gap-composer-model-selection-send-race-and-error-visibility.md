---
id: gap-composer-model-selection-send-race-and-error-visibility
title: Make composer sends wait for model selection and surface pre-turn failures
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

The incident exposed two client-side gaps that survive the server fix. First, selecting a model is an asynchronous `POST /active-model`, but the composer's send path reads the committed `sessionModel` immediately; a send issued while that write is in flight carries the previous model. The observed failure on 2026-12-09 was at 13:39:31 while the model write landed at 13:39:32, so the turn used `gemini-4-hydrogen-high` even though the person had just picked `v4.1flash`. Second, a failure before `beginAgyTurn` only reaches `chat-run-dispatch`'s catch, which logs and completes the run with `exitCode: 1`; no `kind: 'error'` frame is written, the optimistic user row stays until reload, and then disappears. This task adds a pending-selection gate to the send path, handles the server's `status: model_fallback` and `kind: 'error'` frames in the transcript, marks the optimistic user row failed/retryable, and adds a provider-agnostic pre-turn error safety net in the dispatch.

<!-- dedup-ref --> Mechanism dedup (2026-12-09): `gap-chat-error-row-drops-machine-readable-failure` (done) already carries `errorCode`/`errorDetails` from an error frame into the row; this task does not redesign the error row, it makes pre-turn failures emit a frame and gives the optimistic row a failed state. `gap-activity-send-unreachable-draft-retry` (done) covers a send while the WebSocket is unreachable; this task covers a send the server accepts but the provider runtime rejects before a prompt. `task-granularity-advice` returned `peers: []`, `mentions: []`.

## Plan

1. In `useChatProviderState`, track the in-flight model mutation as a promise/ref and expose `modelSelectionPending` and `awaitPendingModelSelection()`. Clear the pending state on success and failure. Keep the session selection update only after a successful write; on failure, expose the error.
2. In `useChatComposerState.buildSendOptions` / `handleSubmit`, await a pending model selection before building `chat.send.options`. If the selection fails, abort the send and show a notice instead of sending the old model. Do the same for queued/durable sends so they keep the model they were composed under.
3. In `useChatRealtimeHandlers`'s `case 'status'`, handle `status === 'model_fallback'`: update the current session's selection to the resolved model and profile, and show a persistent, dismissible notice. Do not change the per-provider default for new chats. Add typed `requestedModel`/`resolvedModel`/`serviceProfileId` fields to the normalized status message.
4. In `useChatMessages` / `MessageComponent` / `ChatMessagesPane`, keep the existing error-code/details rendering, and add a failed state to the optimistic user row. When an error frame arrives or the run completes with a non-zero exit and no assistant row, mark the row failed with a retry action; retrying reuses the same client message id and does not create a duplicate user row.
5. Add a generic safety net in `chat-run-dispatch.service.ts`: if `runtime.run` throws and the writer has not already emitted an error frame, send a `kind: 'error'` frame with a stable code and message before `completeRunIfCurrent(..., { exitCode: 1 })`. Track the emission on the writer so a provider that already sent its own error is not duplicated.
6. Add i18n keys for the pending model state, the model-fallback notice, the send-failed row, and the retry action in all twelve locale `chat.json` files.
7. Tests: a delayed active-model POST in the frontend race test; a `model_fallback` status in the notice test; a pre-turn throw in the server dispatch test; a pre-turn error frame plus optimistic-row failure in the UI test. Re-run the existing `errorRowDetails` and `sendDelivery` siblings.

## AC

- [ ] AC1 `npx vitest run src/modules/chat/tests/modelSelectionSendRace.test.tsx src/modules/chat/tests/agyModelFallbackNotice.test.tsx src/modules/chat/tests/preTurnErrorVisibility.test.tsx` exits 0. The output must name the cases for "send waits for a pending model write and uses the new model", "send aborts when the model write fails", "model_fallback updates the session selection and shows a notice", and "a pre-turn error marks the optimistic row failed and offers retry".
- [ ] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/pre-turn-error-frame.test.ts` exits 0 and covers: a pre-turn throw produces exactly one error frame plus the terminal complete; a runtime that already emitted an error is not given a duplicate; a normal run produces no synthetic error.
- [ ] AC3 `npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx src/modules/chat/tests/sendDelivery.test.ts` exits 0, proving the existing error-row and send-failure contracts still pass.
- [ ] AC4 `npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts` exits 0 after the new keys are added to all twelve locale files.
- [ ] AC5 `npm run typecheck` exits 0.
- [ ] AC6 Negative control: remove the `awaitPendingModelSelection()` call from the send path; AC1 must exit non-zero on the "uses the new model" assertion. Restore it and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

## DoD

Use a real page, real WebSocket, and real server. Reproduce the incident shape: a session whose saved model is stale, select a valid model, and send immediately. Capture the outgoing `chat.send` frame: it must carry the newly selected model (or the send must wait and then carry it), never the previous model. Show the agent actually starts reasoning on the valid model. Then force a pre-turn failure (an invalid model on a fake ACP host is acceptable) and show a visible error row with the code, an optimistic user row marked failed, and a retry action. The failed state must be visible before reload; a reload must not make the failure look like a successful send. Evidence includes the captured frame, the error row text, the failed-row text, and the server log/frames. Do not satisfy this with a mocked composer or a frame the test writes into the DOM.

## Touches

- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/shared/types/chatMessages.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- server/modules/websocket/services/dispatch/chat-run-dispatch.service.ts
- server/modules/websocket/services/dispatch/chat-session-writer.service.ts
- server/modules/websocket/tests/pre-turn-error-frame.test.ts (new)
- src/modules/chat/tests/modelSelectionSendRace.test.tsx (new)
- src/modules/chat/tests/agyModelFallbackNotice.test.tsx (new)
- src/modules/chat/tests/preTurnErrorVisibility.test.tsx (new)
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/id/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- tasks/gap-composer-model-selection-send-race-and-error-visibility.md (self-touch)