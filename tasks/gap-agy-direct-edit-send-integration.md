---
id: gap-agy-direct-edit-send-integration
title: Wire agy direct history edits into chat.edit-send without fork or fallback
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-direct-edit-storage-transaction
---
## Proposal
Wire the approved storage transaction into agy's existing `chat.edit-send` path. This edits agy's local private storage through the separately named write owner/service from T1; do not put writes in the read-only transcript reader. Close the resident host before storage mutation, then load a fresh session after edit. Explicitly set and read back the saved session model and mode after load (agy load defaults to qwen; restore the saved model such as `v4.1flash`). Resolve only the exact typed `USER_INPUT` anchor. Preserve existing first-message detach behavior or justify using the same safe storage path. Do not call `session/fork`, and never fall back to ordinary `chat.send`. Any failure leaves draft and anchor intact with old state recoverable. Editing chat history is not a workspace/file rewind: default behavior must not roll back workspace files. FTS/search consistency is a hard success gate before any success response or prompt. Preserve subagent history before the edited user step and remove only child/reference records in the truncated tail, never all subagents as a blanket fork bypass. Require storage-format/version gating (initial support only measured agy 1.5.30), backup/restore, and close/reopen or cross-process reload. Never use `/tmp` probe scripts as product implementation.

<!-- dedup-ref --> Related prior tasks `agy-dsh-edit-anchor-readiness`, `gap-agy-edit-first-message`, `gap-agy-edit-fork-projection`, `gap-agy-edit-fork-frontend`, and `chat-edit-as-new-fallback` are already done and distinct: they cover feasibility, first-message detachment, ACP fork projection, browser UI, and explicit as-new behavior, not integration of a private-store transaction with agy's `chat.edit-send` ordering and reload. Granularity advice: provider/chat-edit source, tests, and suite-duration files have `peers=[]`; this remains a separate protocol/integration deliverable after the storage primitive.

## Plan
1. Resolve the incoming anchor against persisted history and require an exact typed `USER_INPUT`; reject ambiguous, stale, unsupported-version, or non-idle requests without changing the draft, anchor, binding, or recoverable old state.
2. For an admitted idle request, enforce the sequence close resident host → execute T1's gated storage transaction → load a fresh session → set and read back the saved model and mode → prompt with the replacement. Keep FTS/search validation inside the success boundary; do not send prompt or report success until exact replacement and old-text exclusion are confirmed.
3. Preserve or safely route the existing first-user detach behavior through a verified safe path. Never invoke `session/fork` or automatically route to `chat.send`. Keep subagent prefix rows before the edited user step and remove only tail child/reference records.
4. Add provider and websocket protocol/frame coverage for success, abort/error, unknown version, and repeated edits at the same anchor. Exercise the existing as-new path as a control and add the duration ledger entry only if a new server test is registered.
5. Verify the transaction and integration through isolated fixtures and the real app/adaptor path without production user data; editing history must never imply workspace rollback.

## AC
- [ ] The `chat.edit-send` handler resolves the requested anchor to exactly one persisted typed `USER_INPUT` and admits only an idle session; malformed, non-user, ambiguous, stale, or unsupported-version anchors fail without mutation.
- [ ] Instrumented protocol tests prove the strict order close → storage truncate and index verification → fresh load → set/read back saved model and mode → prompt; for a session saved as `v4.1flash`, the loaded session uses `v4.1flash` rather than agy's qwen default, and `session/fork` count is zero.
- [ ] No `session/send` or prompt occurs before the storage service confirms exact replacement, summary and FTS consistency, and old-text exclusion; after success, app history/search show the replacement exactly once and no old suffix.
- [ ] Abort, storage failure, unknown version/schema, model/mode mismatch, or index-validation failure retain the draft and anchor, leave the previous state recoverable, emit no success/truncation result, and never fall back to `chat.send`; tests inspect protocol frames and persisted state.
- [ ] Subagent-prefix fixture preserves pre-target subagent history and removes only target/tail records; ordinary first-user editing and the existing explicit as-new control both pass, and repeated edits at one anchor have a defined passing outcome without stale history resurrection.
- [ ] A websocket/protocol-frame test proves the request-to-response behavior end to end; `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts server/modules/providers/tests/agy-direct-edit-send.test.ts` exits 0, and focused frontend wire test plus relevant typecheck exits 0.

## DoD
Operate the shipped app/adaptor against isolated agy storage and ACP: edit an anchored user message, observe host close, transaction/index validation, fresh load with the saved model/mode, and replacement prompt; then reload history and search and verify the exact replacement with no old text. Demonstrate retained prefix and tail-only subagent reference removal, the ordinary first-user path, explicit as-new control, and recoverable failure behavior. Attach protocol frames and redacted before/after readings. Do not use production data, claim workspace-file rollback, or accept fixture-only evidence as product completion.

## Touches
- tasks/gap-agy-direct-edit-send-integration.md
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts (new)
- src/modules/chat/tests/agyEditAndResend.test.tsx
- scripts/suite-duration-baseline.tsv