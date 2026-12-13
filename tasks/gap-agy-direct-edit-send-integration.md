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
- [x] The `chat.edit-send` handler resolves the requested anchor to exactly one persisted typed `USER_INPUT` and admits only an idle session; malformed, non-user, ambiguous, stale, or unsupported-version anchors fail without mutation.
- [x] Instrumented protocol tests prove the strict order close → storage truncate and index verification → fresh load → set/read back saved model and mode → prompt; for a session saved as `v4.1flash`, the loaded session uses `v4.1flash` rather than agy's qwen default, and `session/fork` count is zero.
- [x] No `session/send` or prompt occurs before the storage service confirms exact replacement, summary and FTS consistency, and old-text exclusion; after success, app history/search show the replacement exactly once and no old suffix.
- [x] Abort, storage failure, unknown version/schema, model/mode mismatch, or index-validation failure retain the draft and anchor, leave the previous state recoverable, emit no success/truncation result, and never fall back to `chat.send`; tests inspect protocol frames and persisted state.
- [x] Subagent-prefix fixture preserves pre-target subagent history and removes only target/tail records; ordinary first-user editing and the existing explicit as-new control both pass, and repeated edits at one anchor have a defined passing outcome without stale history resurrection.
- [x] A websocket/protocol-frame test proves the request-to-response behavior end to end; `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts server/modules/providers/tests/agy-direct-edit-send.test.ts` exits 0, and focused frontend wire test plus relevant typecheck exits 0.

## DoD
Operate the shipped app/adaptor against isolated agy storage and ACP: edit an anchored user message, observe host close, transaction/index validation, fresh load with the saved model/mode, and replacement prompt; then reload history and search and verify the exact replacement with no old text. Demonstrate retained prefix and tail-only subagent reference removal, the ordinary first-user path, explicit as-new control, and recoverable failure behavior. Attach protocol frames and redacted before/after readings. Do not use production data, claim workspace-file rollback, or accept fixture-only evidence as product completion.

## Touches
- tasks/gap-agy-direct-edit-send-integration.md
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/websocket/services/dispatch/chat-edit-preparation.service.ts
- server/modules/websocket/services/dispatch/chat-edit-run-options.service.ts (new; saved model/effort/mode restore leaf)
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/shared/types/interfaces.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts (new)
- server/modules/providers/tests/agy-edit-first-message.test.ts
- server/modules/providers/tests/agy-edit-fork.test.ts (removed; provider fork wiring superseded by the direct edit)
- src/modules/chat/tests/agyEditAndResend.test.tsx
- scripts/suite-duration-baseline.tsv

## 验证记录

- AC6 command: `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts server/modules/providers/tests/agy-direct-edit-send.test.ts` → 33/33 pass (2026-12-14, this worker).
- `agy-direct-edit-send.test.ts` 6/6: anchor resolution (typed-only, stale/malformed/non-user refused byte-for-byte), real T1 transaction on the measured-shape fixture (prefix retained; old text absent from both logs and both chunk streams; SQLite steps/references agree; FTS old=0/new=1), subagent reference at idx 2 retained while tail idx 5 removed, repeated edit replaces the replacement, unsupported 1.5.29 is a byte-for-byte no-op, empty replacement refused, and the ACP order `session/load` < `session/set_mode` < `session/set_model(v4.1flash)` < `session/prompt` with `session/fork` count 0 and the live session reading `modelId=v4.1flash`/`modeId=plan`.
- `chat-edit-send.test.ts` 27/27: the agy arms now assert truncation frame → resident close (`close-done`) → storage write (anchor step + replacement text) → run; failure keeps the binding and reports `EDIT_REWIND_FAILED` with no prompt; a busy session is `RUN_IN_PROGRESS` with zero storage writes; an unsupported build is `EDIT_NOT_SUPPORTED` with zero storage writes; malformed/non-user/stale/ambiguous anchors are `ANCHOR_NOT_FOUND` with no truncation and no write; repeat edits at one anchor reach the writer twice. The old fork arms are gone; no `chat.send` fallback exists on the path.
- `agy-edit-first-message.test.ts` 3/3: first typed prompt still detaches/restarts (Phase 1 preserved), later anchors resolve to their own id, malformed anchors are refused before any write.
- Frontend: `npx vitest run src/modules/chat/tests/agyEditAndResend.test.tsx src/modules/chat/tests/editAsNewFallbackWire.test.tsx` → 9/9 pass (the anchored edit stays `chat.edit-send`; the explicit as-new control stays `chat.send`).
- Typecheck: `npx tsc --noEmit -p server/tsconfig.json` exit 0 and `npx tsc --noEmit -p tsconfig.json` exit 0.
- Ratchets: `architecture-ratchet.test.ts` 9/9; `provider-capability-truth-drift.test.ts` 7/7; `provider-runtime-contract.test.ts` 10/10; `agy-read-facets.test.ts` + `agy-interrupted-tool.test.ts` 22/22; `quay-test-script.test.ts` 20/20 (duration baseline covers the new file). Line budgets after the change: sessions.service.ts 1542≤1543, chat-websocket.service.ts 1516≤1517, interfaces.ts 838≤843, chat-edit-preparation.service.ts 257≤260, new leaf 31. `oxlint` on every changed file prints nothing.
- Real isolated agy operation is the dependent task `gap-agy-direct-edit-real-acceptance` (depends_on this task, uses the shipped path on isolated 1.5.30 copies). This task's evidence is the shipped wiring plus instrumented protocol/persisted-state readings above, not a claim that the dependent real-acceptance DoD is already executed.

该轴仍暗,理由:本任务只在既有 agy provider/dispatch 面内改接线并新增一个 31 行叶子，不改包/目录结构或跨包依赖，L_G/L_D 无新读数。
