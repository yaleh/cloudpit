---
id: gap-engineering-case-incremental-rebuild
title: 实现 engineering case 增量 ingest、重建等价与 source loss 语义
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-engineering-case-contract
goal_ac: AC-555
---
## Proposal

在 case contract 与 owner placement 落地后，实现 deterministic source adapters、case store 和增量 cursor。输入复用 observation/session digest、knowledge_facts、Quay task/goal/evidence 与 GOAL-061 replayable snapshot，不复制 transcript。重复 ingest 必须幂等；cursor 只能在 source 成功且 case transaction 完成后前进；full rebuild 与 clean incremental rebuild 等价；source 删除或读错保留已知结构化事实并标记 missing/stale/unknown，不能生成 verified 新结论。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-rebuild.test.ts` exits 0 and proves deterministic adapters, duplicate-ingest idempotency, successful-only cursor advancement, full/incremental equivalence, and source-loss preservation with explicit unavailable provenance.
- [x] `node scripts/verify-engineering-case-no-transcript-copy.mjs --check` exits 0 and proves case storage contains only structured projection/source references, no complete provider transcript payload, and no verified case can be produced from unknown/readErrors input.

## DoD

A real fixture source is ingested through the selected production owner, read back after a clean rebuild and an incremental rebuild, and remains queryable with a truthful missing/stale state after source removal; cursor and case rows are durable and independently inspectable.

## Touches

- server/modules/observation/core/observation-store.ts
- server/modules/observation/core/index.ts
- server/modules/observation/engineering-cases.ts (new)
- server/modules/observation/engineering-case-store.ts (new)
- server/modules/observation/engineering-case-adapters.ts (new)
- server/modules/observation/tests/engineering-case-rebuild.test.ts (new)
- scripts/verify-engineering-case-no-transcript-copy.mjs (new)
- tasks/gap-engineering-case-incremental-rebuild.md

## Evidence

- AC1: 9/9 pass. Deterministic adapters (same snapshot -> same draft; key insertion order and observation time do not move the fingerprint; revision/source do). Duplicate ingest appends one row and preserves the original `ingestedAt`. Cursors advance only for clean reads: an unreadable source records an `unknown` case but keeps no cursor, so the next incremental pass re-reads it; a clean source is skipped. Full rebuild == clean incremental rebuild (fixed clock), and a changed source re-ingests only itself. Source removal preserves the exact structured summary/sourceRefs/evidenceRefs and marks the case `stale` with a reason; unreadable input yields `unknown`, never `verified`. A fresh index instance reads the same durable rows/cursors, and each persisted row is exactly the 13-field case projection.
- AC2: `verdict=PASS`. 20 projected summary fields, 0 transcript-shaped (negative control rejects `transcript`/`messages`); the observation adapter's projection excludes the assistant `conclusion`; adapters import no `node:fs` and no `.jsonl`; the dynamic probe shows unknown/readError -> `unknown`, a clean evidenced source -> exactly one `verified` case, a transcript summary refused, and stored row keys == the persisted whitelist.
- Static gates on the worktree: `tsc --noEmit` server DONE (0), scripts DONE (0); oxlint 0; `verify-engineering-case-placement.mjs --check` `verdict=PASS` (moduleDirectories 125 measured / 125 registered / 0 unregistered); `architecture-ratchet.test.ts` 10/10; `server-import-cycle-budget.test.ts` 16/16; `cloudpit-goal-exit-gate.test.ts` + `architecture-ratchet-pin-freshness.test.ts` 7/7; duration-baseline AC7 1/1; contract test 4/4.

## Dark axis (ADR-007)

- L_G server-import-cycle-budget: cycles=0 sccs=0 nodeCount=141 staticEdges=4255 files=1045
