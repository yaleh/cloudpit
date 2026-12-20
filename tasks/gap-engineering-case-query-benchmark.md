---
id: gap-engineering-case-query-benchmark
title: 提供 engineering case 结构化查询与可追溯 benchmark
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-engineering-case-contract
  - gap-engineering-case-incremental-rebuild
goal_ac: AC-556
---
## Proposal

在 case store 和增量 ingest 落地后，提供只读 exact/prefix/substring 及 task、goal、commit、kind、status、source revision 的结构化查询。结果必须带 sourceRefs/evidenceRefs 和 current source availability，unknown/readErrors 不能产生 verified 结果。固定 sanitized fixture 评估三类场景：历史 verified solution、Goal 到 session/commit/test evidence 的反查、failed experiment 防重复；先记录 recall/source correctness/stale-result rate/incremental cost，不首版引入 embedding 或大 UI。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-query.test.ts` exits 0 and proves read-only filters, provenance/evidence readback, source-error fail-closed verification, and stable ordering.
- [ ] `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.json --json` exits 0 and emits recall@k, source correctness, stale-result rate, duplicate rate, and incremental ingest cost for all three scenarios.

## DoD

A real sanitized fixture is ingested through the production case index and queried through its public read surface; the benchmark report is reproducible from committed fixture/source hashes, every result links back to evidence, and no result relies on a copied transcript or unversioned model embedding.

## Touches

- server/modules/observation/engineering-cases.ts (new)
- server/modules/observation/engineering-case-store.ts (new)
- server/modules/observation/engineering-case-query.ts (new)
- server/modules/observation/index.ts
- server/modules/observation/tests/engineering-case-query.test.ts (new)
- server/modules/observation/tests/fixtures/engineering-cases.json (new)
- scripts/benchmark-engineering-case-retrieval.mjs (new)
- docs/evidence/engineering-case-retrieval.json (new)
- tasks/gap-engineering-case-query-benchmark.md