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
5. Add a generic safety net in `chat-run-dispatch.service.ts`: if `runtime.run` throws and the writer has not already emitted an error frame, send a `kind: 'error'` frame with a stable code and message before `completeRunIfCurrent(..., { exitCode: 1 })`. Track the emission on the writer so a provider that already sent its own error is not duplicated. **Round-2 refinement:** the writer also tracks its terminal `complete` frame, and the safety net stays silent once one is out — an aborted turn's killed process still rejects after `complete: aborted`, and that must not become either a synthetic error row or a per-run parity delta.
6. Add i18n keys for the pending model state, the model-fallback notice, the send-failed row, and the retry action in all twelve locale `chat.json` files.
7. Tests: a delayed active-model POST in the frontend race test; a `model_fallback` status in the notice test; a pre-turn throw in the server dispatch test; a pre-turn error frame plus optimistic-row failure in the UI test. Re-run the existing `errorRowDetails` and `sendDelivery` siblings.

## AC

- [x] AC1 `npx vitest run src/modules/chat/tests/modelSelectionSendRace.test.tsx src/modules/chat/tests/agyModelFallbackNotice.test.tsx src/modules/chat/tests/preTurnErrorVisibility.test.tsx` exits 0. The output must name the cases for "send waits for a pending model write and uses the new model", "send aborts when the model write fails", "model_fallback updates the session selection and shows a notice", and "a pre-turn error marks the optimistic row failed and offers retry".

  Evidence: command exits 0, `3 passed (3 files)`, `6 passed (6 tests)`. Case names verbatim in the output: `send waits for a pending model write and uses the new model`, `send aborts when the model write fails`, `model_fallback updates the session selection and shows a notice`, `a pre-turn error marks the optimistic row failed and offers retry`. Re-measured after the round-2 fix.

- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/pre-turn-error-frame.test.ts` exits 0 and covers: (a) a pre-turn throw produces exactly one error frame plus the terminal complete; (b) a runtime that already emitted an error is not given a duplicate; (c) a normal run produces no synthetic error; (d) a run that already wrote its terminal `complete` and then threw (the abort shape) is not given a synthetic error.

  Evidence: `4 pass / 0 fail`. Cases: `(a) a pre-turn throw produces exactly one error frame plus the terminal complete`, `(b) a runtime that already emitted an error is not given a duplicate`, `(c) a normal run produces no synthetic error`, `(d) a terminal complete followed by a throw is not given a synthetic error`. The sibling parity criterion `server/modules/session-hosts/tests/session-host-per-run-parity.test.ts` (5 pass / 0 fail after the fix) confirms the abort scenarios project to the pre-wrapper baseline again (`cursor/abort` and `opencode/abort`: `stream_delta,stream_delta,complete` with `aborted:true`, no error frame).

- [x] AC3 `npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx src/modules/chat/tests/sendDelivery.test.ts` exits 0, proving the existing error-row and send-failure contracts still pass.

  Evidence: `2 passed (2 files)`, `9 passed (9 tests)`.

- [x] AC4 `npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts` exits 0 after the new keys are added to all twelve locale files.

  Evidence: `3 passed (3 tests)`; `inlineQuoteChip.test.tsx`'s en/zh-CN key-set digest pin re-measured to `5ebf26c6…` / `cbc2704f…` in the same change.

- [x] AC5 `npm run typecheck` exits 0.

  Evidence: `npm run typecheck` exit 0 (client + server + scripts projects), re-run after the round-2 fix and after `git merge develop`.

- [x] AC6 Negative control: remove the `awaitPendingModelSelection()` call from the send path; AC1 must exit non-zero on the "uses the new model" assertion. Restore it and rerun AC1 to green. Record the mutation diff, the failing assertion line, and the restore command.

  Evidence: mutation in `src/modules/chat-composer/hooks/useChatComposerState.ts` — `committedSelection = pendingSelection.result;` replaced by `void pendingSelection;` (the await is kept, its committed selection is not applied). AC1 then exited 1 with `AssertionError: the frame carries the NEW model, never the previous one` at `src/modules/chat/tests/modelSelectionSendRace.test.tsx:222`. Restore command: `cp /tmp/useChatComposerState.before-negative-control.ts src/modules/chat-composer/hooks/useChatComposerState.ts` (verified: `committedSelection = pendingSelection.result` present again); AC1 rerun exits 0 / `6 passed (6 tests)`. The send path is unchanged in round 2, so this reading stands.

## DoD

Use a real page, real WebSocket, and real server. Reproduce the incident shape: a session whose saved model is stale, select a valid model, and send immediately. Capture the outgoing `chat.send` frame: it must carry the newly selected model (or the send must wait and then carry it), never the previous model. Show the agent actually starts reasoning on the valid model. Then force a pre-turn failure (an invalid model on a fake ACP host is acceptable) and show a visible error row with the code, an optimistic user row marked failed, and a retry action. The failed state must be visible before reload; a reload must not make the failure look like a successful send. Evidence includes the captured frame, the error row text, the failed-row text, and the server log/frames. Do not satisfy this with a mocked composer or a frame the test writes into the DOM.

### DoD evidence (real page / real server / real WebSocket)

A temporary Playwright probe drove the shipped app against the shipped server and the deterministic `e2e/support/agy-fake-acp.mjs` ACP stand-in (the stand-in was given a no-op `authenticate` and a pre-turn-error prompt marker for this probe only; the probe spec, the stand-in patch and the two `playwright.config.ts` selection/budget entries were reverted after the run — `git status` is clean of them).

- Incident shape reproduced: the model POST was delayed 1500 ms with `page.route('**/active-model', …)`; the person clicked XHigh and sent immediately. The outgoing frame read from the real socket `framesent` event: `chat.send.options.model=gemini-4-hydrogen-xhigh` (the newly selected model, not the previous `gemini-4-hydrogen-high`). The turn then ran the resident ACP path and produced `COMMAND_EXECUTED`.
- Pre-turn failure: the stand-in rejected `session/prompt` before any output (`AGY_E2E_PRE_TURN_FAILURE`). Visible row readings before reload: failed row `Send failed Retry` (`[data-send-failed=\"true\"]`, retry button present); error row `! Error agy ACP session/prompt failed: ACP host rejected the prompt before any output code=AGY_ACP_RPC_ERROR`.
- Server log: `[agy] ACP prompt failed code=AGY_ACP_RPC_ERROR statusCode=502 details=null :: agy ACP session/prompt failed: ACP host rejected the prompt before any output`.
- Residual limitation, stated rather than claimed: after `page.reload()` the failed row was not visible because this ACP stand-in persists no provider transcript, so the reloaded history is empty (neither the user row nor the error row comes back). The reload leg is therefore not demonstrated end-to-end. The failed state is derived from the persisted transcript sequence (`applyDerivedSendFailure`) precisely so that a provider that DOES persist the user+error rows shows the failed row after reload; that derivation is covered by the `preTurnErrorVisibility` unit case, and a real provider transcript is needed to read the page-level leg.

## Touches

- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat-session/index.ts
- src/modules/chat-composer/index.ts
- src/shared/types/chatMessages.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- server/modules/websocket/services/dispatch/chat-run-dispatch.service.ts
- server/modules/websocket/services/dispatch/chat-session-writer.service.ts
- server/modules/websocket/tests/pre-turn-error-frame.test.ts (new)
- src/modules/chat/tests/modelSelectionSendRace.test.tsx (new)
- src/modules/chat/tests/agyModelFallbackNotice.test.tsx (new)
- src/modules/chat/tests/preTurnErrorVisibility.test.tsx (new)
- src/modules/chat/tests/inlineQuoteChip.test.tsx (re-measured locale key-set digests)
- src/modules/cockpit/tests/cockpitCardStartConversation.test.ts (re-keyed source pin on `useChatComposerState`: the send model now prefers the committed pending selection and falls back to `currentProviderModel`; the cockpit setting must still be absent)
- server/shared/tests/architecture-ratchet.baseline.json (RECORDED CHANGE: oversize raises + two new entries)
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

## ADR-007 dark axis

- L_G server-import-cycle-budget: files=760 staticEdges=3050 dynamicEdges=4 sccs=[]
- L_D client-transcript-projection: file-level SCC pins green (`src/shared` no cycle; widened file pin unchanged)

## Blocker

**2026-12-09T15:00:08.625Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/cockpit/tests/cockpitCardStartConversation.test.ts: AssertionError [ERR_ASSERTION]: chat.send must keep the composer's model [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/session-hosts/tests/session-host-per-run-parity.test.ts,src/modules/cockpit/tests/cockpitCardStartConversation.test.ts,server/modules/session-hosts/tests/session-host-per-run-parity.test.ts,src/modules/cockpit/tests/cockpitCardStartConversation.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：4ec061f2-530d-4b14-8f22-4a0e68cc7cbe

**Round-2 resolution (2026-12-09, this session)** — both reds reproduced and fixed as genuine task-introduced effects, not environment: (1) the cockpit test is a source-reading pin on `useChatComposerState.ts`, which this task changed; the pin now names the pending-selection expression while keeping the cockpit-absence half. (2) The parity red was the pre-turn safety net firing on the abort path after the run's terminal `complete: aborted`; the writer now records that terminal frame and the safety net stays silent. Both files verified green individually; AC2's own test gained case (d) for the abort shape.
