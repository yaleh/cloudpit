---
id: AC-556
status: draft
kind: criterion
goal: GOAL-073
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/engineering-case-query.test.ts
expect: The query test exits 0 and proves read-only exact/prefix/substring and
  structured filters over verified solutions, failed experiments, and
  engineering decisions; every result returns source refs and evidence refs;
  source errors cannot yield a verified result; the fixed retrieval fixture
  reports recall, source correctness, stale-result rate, and incremental cost.
origin: GOAL-073 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
---
