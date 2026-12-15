---
id: gap-chat-unkeyed-assistant-echo-across-tool-row
title: Reconcile unkeyed assistant echoes across tool rows
status: ready
labels:
  - gap
  - defect
  - chat
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
The existing `echoSeparatedByToolRow.test.tsx` failure captures a distinct reconciliation defect: the same assistant block is held in client realtime and later arrives as a persisted/history row, but an intervening tool row defeats adjacency-only exact-text deduplication when the provider path has no `blockKey`. Establish a stable correlation identity for providers/history paths that omit `blockKey`, or implement a narrowly scoped reconciliation rule that recognizes this persisted echo across intervening tool rows without collapsing legitimate distinct assistant blocks or separate turns that repeat the same text. Verify the actual provider and history normalization owners and their identity capabilities before changing them; Codex, Cursor, and OpenCode are reported examples, not an exhaustive support claim. This task does not cover duplicate sequenced subscribe/replay frames.

## Plan
Convert the existing `it.fails` cases in `src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` into passing regression tests. Trace realtime-to-history identity through session row construction and provider normalization, and select the narrowest owner that can carry a stable identity through refresh/reload. Cover intervening tool rows in both ordering variants, a refresh/reload return, and controls proving distinct same-text assistant blocks and distinct same-text turns remain separate. Keep the implementation within the existing architecture and 260-line ratchets; prefer changes to existing test files and do not add a server test file unless the confirmed owner requires one.

## AC
- [x] `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` exits 0 with the existing `it.fails` cases converted to ordinary passing tests for the known unkeyed assistant echo separated by a tool row.
- [x] The same targeted test command exits 0 with regression coverage for tool-row order variants and refresh/reload, and controls demonstrating that distinct same-text assistant blocks and separate same-text turns are not collapsed.
- [x] Provider/history normalization changes are limited to verified paths that omit `blockKey`; the test records the chosen correlation identity and `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` exits 0 without assuming an exhaustive provider list.
- [x] `npm run typecheck` exits 0, and the implementation plus tests remain within the repository's 260-line and architecture ratchets.

## DoD
The landing commit carries one persisted assistant echo across an intervening tool row through the realtime/history refresh or reload path without duplicate display, while retaining legitimate same-text blocks and turns as separate rows. The existing `it.fails` cases are passing tests, any provider normalization edits are justified by verified identity capabilities, and targeted tests, typecheck, and the relevant architecture/LOC ratchets have passing recorded exit codes. Changes are limited to this reconciliation mechanism, with no implementation of sequenced replay deduplication.

## ADR-007

该轴仍暗,理由:本任务只在既有 chat-session 包内新增一条行对账规则（sessionStoreRows 已经 import 该 reconciliation 模块，未新增或删除任何模块依赖边/包分层），L_D/L_G 无新的可比读数。

## Touches
- tasks/gap-chat-unkeyed-assistant-echo-across-tool-row.md
- src/modules/chat-session/store/sessionStoreRows.ts
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/utils/session/history/sessionMessageReconciliation.ts
- src/modules/chat/tests/echoSeparatedByToolRow.test.tsx