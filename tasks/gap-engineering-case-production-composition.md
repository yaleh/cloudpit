---
id: gap-engineering-case-production-composition
title: 把 engineering case index 接入生产组合：实例、增量 ingest 与 reconcile
status: done
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

GOAL-073 只交付了 case index 的 contract、durable store、增量 ingest 与 benchmark；生产组合根从未创建 `createEngineeringCaseIndex()` 实例，也没有任何生产者把 session digest / knowledge facts / Quay evidence 喂进来（`rg 'createEngineeringCaseIndex' server --glob '!**/tests/**'` 只命中 barrel 与自身），因此真实服务里索引永远为空。本任务把索引接入生产组合：启动时在数据根下创建单实例（`engineering-cases/`），从既有 observation/session-digest、knowledge-facts 读面做增量 ingest，周期性 reconcile 已消失的 source，并限制单次 ingest 的工作量；不复制 transcript，不新增第二个事实存储，不改 GOAL-073 的 contract/query 语义。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-composition.test.ts` exits 0 and proves one process-wide index instance is created at boot, a real observed object and a real knowledge fact are ingested incrementally, repeated passes skip unchanged sources, a removed source is reconciled to stale/unknown without deleting the case, and no transcript payload is stored.
- [x] `node scripts/verify-engineering-case-composition.mjs --check` exits 0 and proves the composition root creates exactly one index, the ingest path is bounded and failure-contained (a throwing source leaves an unknown case and a log line, never crashes boot), retention/reconcile runs on schedule, and a clean rebuild over the same sources equals the incremental state.

## DoD

A real process boot over a temporary data root ingests at least one observed object and one knowledge fact through the production composition, reads them back through the index's public surface, and shows reconcile/retention behavior across a simulated source removal; the wiring adds no transcript copy and no second store.

该轴仍暗,理由:本任务只在既有 observation 包内新增一个叶子模块并接入启动组合，未改包边界、依赖方向或公开导出面，无 L_D/L_G 子包读数可记。

## Touches

- server/main.ts
- server/modules/observation/index.ts
- server/modules/observation/engineering-cases.ts
- server/modules/observation/engineering-case-composition.ts (new)
- server/modules/observation/tests/engineering-case-composition.test.ts (new)
- scripts/verify-engineering-case-composition.mjs (new)
- tasks/gap-engineering-case-production-composition.md
