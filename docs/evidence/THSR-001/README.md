# THSR-001 evidence — provider snapshot and deterministic baseline

Stage 1 of the task-history comparison report: a read-only native-store adapter, a frozen
manifest with stable hashes, and a deterministic mechanical baseline with offline replay. No
model call, no semantic output, no task-state writer, no Cockpit UI is part of this evidence.

## Artifacts

| file | what |
|---|---|
| `manifest.json` | frozen snapshot of the 10-task comparison set + its `depends_on` closure |
| `baseline.json` | mechanical baseline derived from `manifest.json` alone |

Inputs: `scripts/__fixtures__/task-history/frozen-10/` (byte-faithful copies of ten real tasks
plus their real status-transition records).

## Command 1 — frozen 10-task comparison set

```sh
node scripts/task-history-snapshot.mjs run \
  --config scripts/__fixtures__/task-history/frozen-10/config.json \
  --now 2026-12-14T00:00:00Z \
  --out-dir docs/evidence/THSR-001
```

Output (verbatim):

```json
{
  "manifestPath": "docs/evidence/THSR-001/manifest.json",
  "baselinePath": "docs/evidence/THSR-001/baseline.json",
  "snapshotHash": "sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0",
  "taskCount": 11,
  "statusCounts": {
    "done": 9,
    "needs-human": 1
  },
  "dependencyEdges": [
    {
      "from": "codebuddy-agent-teams-default-off",
      "to": "codebuddy-agent-teams-observation-unattended"
    },
    {
      "from": "codebuddy-agent-teams-observation-unattended",
      "to": "codebuddy-agent-teams-process-wake-unattended"
    }
  ]
}
```

- `rootTaskCount` = 10 (the comparison set, selected from the window — never an id list).
- `taskCount` = 11 (the 10 roots + `codebuddy-agent-teams-default-off`, added transitively by
  the explicit `depends_on` closure).
- **9 done / 1 needs-human** is the root-task baseline (`countScope: "root-tasks"`).
- The Agent Teams explicit dependency edge
  `codebuddy-agent-teams-observation-unattended → codebuddy-agent-teams-process-wake-unattended`
  is present.

## Command 2 — repeated read of unchanged content

```sh
node scripts/task-history-snapshot.mjs snapshot \
  --config scripts/__fixtures__/task-history/frozen-10/config.json \
  --now 2026-12-15T12:34:56Z --out /tmp/thsr-second.json
```

Reading:

```
hash1 sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0
hash2 sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0
queryTime1 2026-12-14T00:00:00Z
queryTime2 2026-12-15T12:34:56Z
hashEqual true
tasksEqual true
```

The query time differs; the snapshot hash and the normalized task inputs do not.

## Command 3 — offline replay (no store read)

```sh
node scripts/task-history-snapshot.mjs baseline \
  --manifest docs/evidence/THSR-001/manifest.json \
  --out /tmp/thsr-replay-baseline.json
cmp docs/evidence/THSR-001/baseline.json /tmp/thsr-replay-baseline.json
```

Reading: `REPLAY BYTE-IDENTICAL` (cmp exit 0). `buildBaseline` touches no filesystem; the test
suite additionally renames the store away before replaying.

## Command 4 — live-store discovery spot check (read-only)

```sh
node scripts/task-history-snapshot.mjs snapshot \
  --since 2026-12-12T04:00:00Z --until 2026-12-12T14:00:00Z \
  --tasks-dir tasks \
  --events /data/home/yale/work/claudecodeui/.quay/task-status-events.jsonl \
  --now 2026-12-14T00:00:00Z --out /tmp/thsr-live.json
```

Reading: `roots 23 / closureAdded 0 / tasks 23 / readErrors 0 / truncated false`,
`snapshotHash sha256:a9d15e56814eeac7ecc28cf1dea405530d042fc895a414ee5dae0b3df305623c`.
This is the same window-driven discovery path against the dense live store; the frozen fixture is
used for the reproducible comparison set because any calendar window covering the ten tasks also
contains unrelated transitions.

## Read-only proof (task source byte-for-byte)

`sha256sum scripts/__fixtures__/task-history/frozen-10/tasks/*.md` was captured before and after
Command 1; `diff` reported no change (`FIXTURE BYTES UNCHANGED`). `git status --porcelain tasks`
was likewise unchanged (`REAL TASKS UNCHANGED`). The automated arm is
`scripts/task-history-snapshot.test.mjs`'s `hashTree` before/after assertion.

## Focused tests

```sh
node --test scripts/task-history-snapshot.test.mjs
```

Result: **7 pass / 0 fail** — frozen 10-task set (discovery, closure, 9/1 baseline, stable hash,
offline replay, read-only), window discovery + transitive closure, missing history timestamps,
truncation, malformed/read-failed input, missing transition log, parser/canonical-JSON/config.

```sh
npx tsc --noEmit -p scripts/tsconfig.json   # exit 0
npx oxlint scripts/task-history-snapshot.mjs scripts/task-history-snapshot.test.mjs  # exit 0
```
