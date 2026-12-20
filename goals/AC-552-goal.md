---
id: AC-552
status: achieved
kind: criterion
goal: GOAL-072
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/transcript-source-failure-matrix.test.ts
expect: The source-failure matrix exits 0 for deleted, temporarily unreadable,
  modified-during-page, malformed-line, remapped-provider-session, restart, and
  source-reappeared cases; readable rows remain bounded and attributable, stale
  responses are discarded, and explicit retry can recover without duplicating
  rows.
origin: GOAL-072 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:08:00.077Z
statusLog:
  - at: 2026-12-20T16:08:00.077Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T17:35:12.747Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:08:00.077Z
---
