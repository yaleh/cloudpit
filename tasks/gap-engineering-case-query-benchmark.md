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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-query.test.ts` exits 0 and proves read-only filters, provenance/evidence readback, source-error fail-closed verification, and stable ordering.
- [x] `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.json --json` exits 0 and emits recall@k, source correctness, stale-result rate, duplicate rate, and incremental ingest cost for all three scenarios.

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

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-query.test.ts` exits 0, 8/8 pass. Proven through the owner module's public barrel: exact (`Transcript source access regression`), prefix (`Transcript browsing`), substring (`durable command receipt`) text readings; conjunction filters over kind/status/task/goal/commit/sourceRevision/sourceKind/source across all three case kinds (verified_solution, failed_experiment, engineering_decision); every hit echoes the stored sourceRefs/evidenceRefs plus per-source CURRENT availability; fail-closed verification (read-error source -> state unknown -> unverified; a reconciled source -> stale -> unverified; a still-verified case with no read-success cursor -> unverified); read-only (rows, cases.jsonl and cursor.json byte-identical after every query); stable ordering byte-equal over reversed input; invalid mode/kind/status/limit refused.
- AC2: `node scripts/benchmark-engineering-case-retrieval.mjs --fixture server/modules/observation/tests/fixtures/engineering-cases.json --json` exits 0. The committed sanitized fixture (12 structured sources, 11 queries, 3 scenarios) is ingested through the production index and queried through `index.query`; overall recall@k=1.000 (each query's expected sources found in top-k), sourceCorrectness=1.000, staleResultRate=0.0625 (the read-error source is returned as unknown and never verified), duplicateRate=0, verifiedFromUnavailableSources=0, stableOrdering=true; incremental ingest after one source changes re-reads 2/12 (the changed source plus the still-unreadable one) and skips 10/12 in every scenario. The report is committed to `docs/evidence/engineering-case-retrieval.json` and carries the fixture SHA-256 plus every source fingerprint; two runs are byte-identical and it holds no timestamp, temp path or wall-clock.
- Static gates on the merged worktree: `tsc --noEmit` root, server and scripts configs all exit 0; oxlint on the new/modified files exits 0; `verify-engineering-case-placement.mjs --check` verdict=PASS (moduleDirectories 125 measured / 125 registered / 0 unregistered); architecture-ratchet + pin-freshness + server-import-cycle-budget + cloudpit-goal-exit-gate 33/33; engineering-case-contract 4/4 and engineering-case-rebuild 9/9 unchanged; quay-test-script 25/25 (duration-baseline AC7 covered). `registry-bare-filename-scan --check` exits 1 because the quay carrier `plugin/scripts/quay-deliver.ts` and its canary `supervisor-bus-identity.sh` are absent on this non-quay tree; reproduced on develop before this task = environmental not-applicable, no carrier added.

## Dark axis (ADR-007)

- L_G server-import-cycle-budget: cycles=0 sccs=0 files=1047 staticEdges=4264 dynamicEdges=10 nodeCount=141
- 语义/重复组轴: the query surface reuses the existing case contract/store/adapters and adds no new module directory; archguard duplicate snapshot stays at its committed reading.
