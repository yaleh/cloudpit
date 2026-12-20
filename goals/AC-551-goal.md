---
id: AC-551
status: achieved
kind: criterion
goal: GOAL-072
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/transcript-source-availability.test.ts
expect: The source-availability test exits 0 and distinguishes available,
  loading, partial, stale, missing, unavailable, and unknown transcript reads; a
  missing or unreadable provider source never renders or returns as an empty
  transcript; provider capability absence is explicit.
origin: GOAL-072 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:06:13.921Z
statusLog:
  - at: 2026-12-20T16:06:13.921Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T16:41:27.048Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:06:13.921Z
---
