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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-rebuild.test.ts` exits 0 and proves deterministic adapters, duplicate-ingest idempotency, successful-only cursor advancement, full/incremental equivalence, and source-loss preservation with explicit unavailable provenance.
- [ ] `node scripts/verify-engineering-case-no-transcript-copy.mjs --check` exits 0 and proves case storage contains only structured projection/source references, no complete provider transcript payload, and no verified case can be produced from unknown/readErrors input.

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