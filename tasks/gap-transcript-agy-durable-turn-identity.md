---
id: gap-transcript-agy-durable-turn-identity
title: "Transcript: derive agy turn identity from a durable anchor, not the
  driver serial"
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

agy's live block key is `agy-<appSessionId>-<driver turnSerial>-<segmentSerial>`, while the transcript reader stamps `agy-<sessionId>-<transcript turn ordinal>-<segmentSerial>`. The two agree only while both count the same turns. A conversation resumed into a FRESH driver process numbers its new turns from 1 again, while the reader keeps counting from the top of the file; the live row's turn identity then names an older turn, the persisted row carries a different identity, and the same reply is drawn twice. `agy-transcript-reader.ts` already documents this alignment gap. This task replaces the in-memory serial with a durable turn anchor that both sides can reproduce across process restarts.

<!-- dedup-ref --> Related, distinct, kept separate: `gap-agy-acp-turn-row-granularity-mismatch` (done) fixed ACP turn-row granularity, not whether the turn identity survives a driver restart. `gap-transcript-claude-history-block-identity` (filed alongside this one) stamps Claude's history rows and shares only the client-side diagnostic surface, not the agy key. `agy-transcript-reader.ts` records the alignment gap in its own source comment. Open-task dedup: `task_list` over `todo`/`ready` for `turnSerial`, `agy-transcript-reader`, `blockKey` and `transcript` found no task claiming this mechanism.

## Plan

1. Identify the durable anchor available in both the live ACP updates and the persisted transcript rows: the step index of the turn-opening user prompt (`agy-user-<stepIndex>`), the row UUID, or another persisted marker. Record the chosen anchor and why it survives a driver restart.
2. Change `turnKey` in `server/modules/providers/list/agy/host/agy-host-update-router.ts` to use that anchor; keep the segment serial and the thought-key namespace unchanged.
3. Change `turnIdentityOf` in `server/modules/providers/list/agy/sessions/agy-transcript-reader.ts` to the same anchor. Handle a transcript that predates the anchor (fallback + explicit reason), and a resumed session whose earlier turns were written by a previous process.
4. Extend `server/modules/providers/tests/agy-turn-segments.test.ts` (and/or a new sibling) with: a simulated driver restart where live turn 1 and history turn 9 carry the same reply → one row; two different turns that read the same text → two rows; segment boundaries unchanged; thought keys still disjoint.
5. Extend the TRACKED merge test `src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` with the agy reset-serial case (live turn 1 vs history turn 9, same reply) and the distinct-turn control. The cross-provider diagnostic file may be created as a NEW file at `src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts`; it does not exist today. Do not claim to convert an existing diagnostic file.
6. Real browser evidence: resume an agy session across a driver restart, confirm one copy, and commit a sanitized screenshot under `docs/evidence/gap-transcript-agy-durable-turn-identity/`.
7. Run typecheck, focused provider tests, and the architecture/import-cycle ratchets. Add a `scripts/suite-duration-baseline.tsv` row if a new server test file is added.

## AC

- [ ] The turn half of the agy `blockKey` is derived from ONE durable anchor that exists in both the live ACP updates and the persisted transcript rows; the task records the anchor and its restart provenance.
- [ ] A fresh driver process serving a resumed session produces a live key that matches the persisted row of the same turn; the reset-serial diagnostic becomes a real passing assertion.
- [ ] Two different turns that say the same text remain two rows (negative control).
- [ ] Segment boundaries and the thought-key namespace are unchanged; the existing `agy-turn-segments` contract stays green.
- [ ] A real agy session resumed across a driver restart draws the reply once; the browser evidence is committed.
- [ ] Typecheck, focused provider tests and the ratchets pass; no new server test file lacks a duration-baseline row.

## DoD

Demonstrate the restart alignment on a real agy session: the live key and the persisted row name the same turn after the driver process is replaced, and the affected reply draws once. Run the focused provider test, the frontend diagnostic suite, typecheck and the ratchets; record exit codes and pass counts. Keep the negative control (two turns with identical text) green. No change to the report/Task history surface and no task/session write from the transcript path.

## Touches

- tasks/gap-transcript-agy-durable-turn-identity.md
- server/modules/providers/list/agy/host/agy-host-update-router.ts
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/tests/agy-turn-segments.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-transcript-projection.test.ts
- src/modules/chat/tests/echoSeparatedByToolRow.test.tsx
- src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts (new; does not exist today)
- scripts/suite-duration-baseline.tsv (only if a new server test file is added)
- docs/evidence/gap-transcript-agy-durable-turn-identity/ (new)
