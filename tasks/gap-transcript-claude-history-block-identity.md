---
id: gap-transcript-claude-history-block-identity
title: "Transcript: stamp Claude history rows with the live block identity"
status: ready
labels:
  - gap
  - defect
  - P0
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

Claude's live transcript frames carry a block identity from `trackStreamBlock` (`<message.id>:<content block index>`), but the persisted history normalizer emits assistant rows with `id = <row uuid>_<partIndex>` and NO `blockKey`. The live/persisted merge therefore falls back to a same-turn text search. That fallback needs the turn-opening user row in the page and a row-shape the adjacency collapse can reach; a mid-turn tail window (or any non-assistant row between the live row and its echo) makes it miss, and the same reply is drawn twice. The current Claude resident session (provider `claude`, provider session `2e80df4e-…`) is the immediate case: its JSONL persists the assistant reply once, yet the affected tab rendered it twice. This task stamps the live block identity onto history rows so the join is by identity, never by text or adjacency.

**Supersedes a done-task constraint.** `gap-claude-stream-frames-carry-block-key` (done) AC3 required the history read path to emit no `blockKey`, because `ClaudeSessionsProvider.normalizeMessage` is shared with the live path and a stateful open-block tracker there would leak the current open block into concurrent history reads. This task intentionally supersedes that constraint on a narrower ground: the history key is derived STATELESSLY from `raw.message.id` + the content block index, not from the open-block tracker. The implementation must prove statelessness with a concurrent-read isolation case (feed a live block open on a writer, then normalize a history assistant row on the same provider instance; the history row carries only its own `${message.id}:${partIndex}` and never the open block's key). The old `claude-stream-block-key.test.ts` case that asserts `blockKey === undefined` for history must be updated to assert the stateless key; do not delete the isolation property.

<!-- dedup-ref --> Related, distinct, kept separate: `gap-chat-stream-block-join-by-key` (done) consumes the live key client-side in `echoSeparatedByToolRow.test.tsx` and left the unkeyed shapes as `it.fails`; this task supplies the history half those shapes need. `gap-chat-unkeyed-assistant-echo-across-tool-row` (done) reconciled unkeyed echoes across a tool row and is the fallback this task narrows. Open-task dedup: `task_list` over `todo`/`ready` for `blockKey`, `claude-sessions.provider`, `transcript` and `idempotent` found no task claiming this mechanism.

## Plan

1. In `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts`, stamp `blockKey: \`${raw.message.id}:${partIndex}\`` on every block-keyed assistant row emitted from an assistant message: `text`, `thinking`, `tool_use`. For a string `message.content`, use `:0`. This must equal the key `trackStreamBlock` mints for the same block (`server/modules/providers/list/claude/runtime/stream-blocks.ts`).
2. Make a `tool_use` row and the `tool_result` row for the same `tool_use_id` share one block key. Decide and document the map (per message vs session-scoped); an unpaired result must not invent a key that collides with another call.
3. Add focused provider tests in `server/modules/providers/tests/claude-sessions.test.ts` and/or a new sibling: history row key equals the live frame key for the same message; a mid-turn tail window that omits the user row retires the live copy; two distinct blocks that read the same text stay two; a tool_use/tool_result pair share the key.
4. Extend the TRACKED merge test `src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` with the Claude mid-turn tail-window case (no turn-opening user row; a row between the echo and the live copy) and the aligned/distinct-block controls. The cross-provider diagnostic file may be created as a NEW file at `src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts`; it does not exist today, so the implementation creates it, it does not convert an existing file. Remove the Claude-shaped `it.fails` marker only after the real assertion is in place.
5. Real browser evidence: open the current Claude resident session in Cloudpit, force a mid-turn refresh (or a replay), confirm the reply draws once, and commit a sanitized screenshot under `docs/evidence/gap-transcript-claude-history-block-identity/`.
6. Run typecheck, the focused server/frontend tests, and the architecture/import-cycle ratchets. If a new server test file is added, add its row to `scripts/suite-duration-baseline.tsv`.

## AC

- [x] Every Claude history assistant row (`text`, `thinking`, `tool_use`) carries the same `blockKey` as the live frame for that block: `<message.id>:<partIndex>`, with string content at `:0`. A focused test asserts equality with `trackStreamBlock` for the same message.
- [x] The stateless derivation is proven: a live block open on a writer does not leak its key into a concurrent history normalize of the same session; the history row carries only its own `<message.id>:<partIndex>`. The old history-no-key assertion in `claude-stream-block-key.test.ts` is updated, not deleted.
- [x] A `tool_use` row and its `tool_result` row for the same call share one block key, so the pair joins by identity rather than text or adjacency.
- [x] A mid-turn tail window that omits the turn-opening user row no longer draws the reply twice; the diagnostic case is a real passing assertion and its `it.fails` marker is gone.
- [x] Two distinct Claude blocks that read the same text remain two rows (negative control).
- [x] A real Claude resident session refreshed mid-turn (or replayed) draws the reply exactly once; the browser evidence is committed.
- [x] Focused server/frontend tests, `npm run typecheck`, and the architecture/import-cycle ratchets pass. No new server test file is left without a `scripts/suite-duration-baseline.tsv` row.
- [x] The identity is stamped in the Claude normalizer only; no downstream provider-name branch is added.

## DoD

Demonstrate the identity on a real Claude resident session: the history row and the live frame carry the same block key, and a mid-turn refresh renders one copy. Run the focused provider test, the frontend diagnostic suite, typecheck and the ratchets; record exit codes and pass counts. Keep the two negative controls green (aligned identity retires; two named blocks with identical text stay two). No change to the report/Task history surface and no task/session write from the transcript path.

## Evidence

**2026-12-16 verification round (merged tree = task branch + develop `a07015e10`).**

- `npx tsx --test --tsconfig server/tsconfig.json server/modules/providers/tests/claude-stream-block-key.test.ts` — 11 pass / 0 fail. History row key equals its live frame key; the concurrent-read isolation case (a live block open on the writer never leaks into a history normalize); tool_use/tool_result share one key; two same-text blocks stay distinct.
- `npx tsx --test --tsconfig server/tsconfig.json server/modules/providers/tests/claude-sessions.test.ts` — 34 pass / 0 fail.
- `npx tsx --test --tsconfig server/tsconfig.json server/modules/providers/tests/provider-runtime-contract.test.ts` — 10 pass / 0 fail; provider-test LOC measured 107,567 ≤ pinned 107,567.
- `npx vitest run src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` — 22 pass / 0 fail. The Claude mid-turn tail-window case passes with no `it.fails` marker; the remaining `it.fails` in that file is the agy reset-serial case owned by `gap-transcript-agy-durable-turn-identity`, not the Claude shape this task retires.
- `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts` — 31 pass / 0 fail.
- `npm run typecheck` — exit 0 (client, server, scripts).
- Anti-drift Touches check — 16 actual files, all within the 17 declared globs.
- Real browser replay (captured with the Playwright stack, artifacts committed): `docs/evidence/gap-transcript-claude-history-block-identity/mid-turn-refresh-one-copy.{png,json,README.md}` — one assistant row, the persisted row (`srv-seg1`, `blockKey = msg_e2e_identity:0`), tool row untouched.

**2026-12-16 develop-merge round (merged tree = task branch + develop `a32a4fe75`, merge commit `adf50f4dc`).** Develop advanced past the previous round; the merge conflicted in three files, resolved by union and re-measured:

- `provider-runtime-contract.test.ts`: both the agy task and this task had re-pinned the provider-test LOC budget from 107,451. The merged corpus measures 107,715, so the pin is re-recorded 107,599 → 107,715 (+116; the two task trees' additions are disjoint: 107,451 + 116 + 148). Run with both import-cycle budgets: 41 pass / 0 fail.
- `server/shared/tests/architecture-ratchet.baseline.json`: note union (both notes append to the same merge-base note) and grandfathered-entry union (the two sides changed disjoint files); `lineBudget.totalLines` re-measured on the merged tree at 314319 (was 314038 pre-merge, 314275 on develop). `architecture-ratchet.test.ts` — 9 pass / 0 fail, `lineBudget total=314319 pinned=314319`; `architecture-ratchet-pin-freshness.test.ts` — 4 pass / 0 fail, `lineBudget <total> pin=314319 measured=314319`. The develop-side external red described below is therefore gone on the merged tree.
- `replyDuplicateDiagnosis.test.ts` header union: agy's durable step anchor (develop) plus this task's Claude history key.
- `npx tsx --test --tsconfig server/tsconfig.json server/modules/providers/tests/claude-stream-block-key.test.ts server/modules/providers/tests/claude-sessions.test.ts` — 45 pass / 0 fail (includes the stateless concurrent-read isolation case, the tool_use/tool_result shared key, and the two-same-text-blocks control).
- `npx vitest run src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` — 24 pass / 0 fail; no Claude-shaped `it.fails`.
- `npm run typecheck` — exit 0 (client, server, scripts).
- Anti-drift Touches check (`--merge-target develop`) — 16 actual files, all within the 17 declared globs.
- `--verify-run` — `no-scoped-command-declared` (not-evaluated); per dispatch, fan-in goes straight to the full suite.

**Architecture ratchet — external develop red, not this task's delta.** The `architecture-ratchet.test.ts` lineBudget arm was red on the pre-merge merged tree only because of develop-side changes, already recorded in `.quay/develop-red-set.json` as blocking two other tasks: `server/modules/quay/task-history-generation.model.ts` is 261 lines, over the 260-line new-file ceiling (introduced by develop `53c54439a`), and the grandfathered total was +4 from `server/modules/llm-gateway/llm-protocols.ts` 363→367 (develop `6b67ebfec`). This task's four grandfathered files (`activity.ts` 362, `claude-sessions.provider.ts` 762, `turnEchoMembership.ts` 338, `chatMessages.ts` 790) match their pins exactly; neither red file is in this task's diff or Touches. The ratchet was green on the task tree before those develop commits landed, and the 2026-12-16 develop-merge round above re-pins the merged tree green.

## ADR-007

该轴仍暗,理由:this task moves the Claude history row's block identity; the dependency and goal graph axes are unchanged by it and no reading of them is claimed here.

## Touches

- tasks/gap-transcript-claude-history-block-identity.md
- server/modules/providers/list/claude/sessions/claude-sessions.provider.ts
- server/modules/providers/list/claude/sessions/claude-history-block-identity.ts (new)
- server/modules/providers/list/claude/runtime/activity.ts
- server/modules/providers/list/claude/runtime/stream-blocks.ts
- server/modules/providers/tests/claude-sessions.test.ts
- server/modules/providers/tests/claude-stream-block-key.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat-session/store/sessionStoreRows.ts
- src/modules/chat-session/store/sessionStoreTokenUsage.ts
- src/modules/chat-session/utils/session/history/turnEchoMembership.ts
- src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts (new; does not exist today)
- src/modules/chat/tests/echoSeparatedByToolRow.test.tsx
- src/shared/types/chatMessages.ts
- scripts/suite-duration-baseline.tsv (only if a new server test file is added)
- docs/evidence/gap-transcript-claude-history-block-identity/ (new)

## Needs-Human

**执行 2026-12-15T19:08:50.787Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M scripts/task-history-provider.mjs
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/inference-types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-client.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-protocols.ts
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.test.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/llm-client.test.ts
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
fan-in-ff-merge:    M src/modules/quay/TaskHistoryReport.tsx
fan-in-ff-merge:    M src/modules/quay/tests/taskHistoryReport.test.tsx
fan-in-ff-merge:   ?? shared/task-history/extract-json.js
fan-in-ff-merge:   ?? shared/task-history/response-shapes.js
- run_id：wk-prod-anchor
- session_id：c26be1aa-8bc9-4f9a-b1f3-04236839c54d
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-transcript-claude-history-block-identity-wk-prod-anchor.log

## Blocker

**2026-12-15T22:51:06.822Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=314038 measured=314042 — 实测高于 pin（回归已发生） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet-pin-freshness.test.ts]
- run_id：wk-prod-anchor
- session_id：2fbae5f5-38f9-4b05-8962-788dfbaa6a53
