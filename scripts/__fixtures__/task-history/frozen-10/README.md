# Frozen 10-task comparison set (THSR-001)

This directory is the **frozen** input set for the task-history comparison report's first stage.
It is a byte-faithful extraction of ten real tasks from this repository's Quay store, so the
mechanical baseline can be replayed offline and audited without depending on the live store
(every task file here is an exact copy, and `events.jsonl` is the exact set of
`.quay/task-status-events.jsonl` transition records belonging to those ten tasks).

| task | status |
|---|---|
| `gap-older-history-bar-unification` | done |
| `codebuddy-models-json-ui` | done |
| `architecture-refresh-staging-project-root` | done |
| `gap-unified-session-address-surface` | done |
| `codebuddy-agent-teams-observation-unattended` | done |
| `codebuddy-agent-teams-process-wake-unattended` | needs-human |
| `agy-permission-bypass-session-grant` | done |
| `dsh-timeout-cancel-and-late-reply` | done |
| `dsh-profile-endpoint-verify` | done |
| `dsh-progress-aware-prompt-ceiling` | done |

Baseline expectation: **9 done + 1 needs-human**, and the explicit dependency edge
`codebuddy-agent-teams-observation-unattended → codebuddy-agent-teams-process-wake-unattended`
(the latter's frontmatter carries `depends_on`).

The directory also contains `tasks/codebuddy-agent-teams-default-off.md`: it is NOT one of the ten
roots, but `codebuddy-agent-teams-observation-unattended` declares it in `depends_on`, so the
closure needs its file to resolve. Its transition records are intentionally absent from
`events.jsonl` (the slice covers only the ten roots), which is exactly the
`missingHistoryTimestamps` / `timeSource: "none"` reading the baseline reports for it.

## Why the fixture is a task-slice, not a calendar slice

The live store is far denser than this comparison set: any calendar window that contains these
ten tasks also contains dozens of unrelated transitions. The fixture therefore freezes the ten
tasks' OWN records; the command still receives only a **window** and discovers the roots from
`events.jsonl` — it is never handed a task-id list. This is the same discovery path the live store
uses (`--since/--until` over the real event log); only the input set is frozen.

`config.json` is a `task-history-report-config/v1` document. Relative `tasksDir`/`eventsFile`
paths resolve against the config file's own directory.
