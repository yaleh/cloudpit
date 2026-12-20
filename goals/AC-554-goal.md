---
id: AC-554
status: draft
kind: criterion
goal: GOAL-073
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/engineering-case-contract.test.ts
expect: The case contract test exits 0 and proves stable case identity,
  verified/candidate/superseded/stale/unknown states, source revision and
  fingerprint provenance, evidence requirements, and that case storage does not
  mirror complete provider transcript content.
origin: GOAL-073 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
---
