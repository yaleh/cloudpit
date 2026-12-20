---
id: AC-553
status: achieved
kind: criterion
goal: GOAL-072
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/transcript-source-access-regression.test.ts
expect: The access regression exits 0 over the real session history/read
  composition and preserves GOAL-069 semantic-anchor, older-page status, retry,
  reload/reactivation, and stale-response behavior while adding explicit source
  availability and readErrors without copying provider transcript content.
origin: GOAL-072 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:10:10.690Z
statusLog:
  - at: 2026-12-20T16:10:10.690Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T18:28:26.398Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:10:10.690Z
---
