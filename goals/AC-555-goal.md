---
id: AC-555
status: draft
kind: criterion
goal: GOAL-073
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/engineering-case-rebuild.test.ts
expect: The rebuild test exits 0 and proves deterministic source adapters,
  idempotent duplicate ingest, successful-only cursor advancement,
  full/incremental equivalence, and source-loss behavior that preserves known
  structured facts while marking current provenance missing, stale, or unknown
  rather than inventing content.
origin: GOAL-073 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
---
