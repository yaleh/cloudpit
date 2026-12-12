# codebuddy-shared-approval-broker — real-app DoD evidence

Task: `codebuddy-shared-approval-broker` (reopened `done → ready` on 2026-12-12 because the
`## DoD` real-app arm had no evidence). This directory is that arm.

## What ran

`probe.mjs` boots THIS worktree's built server (`dist` + `dist-server`) on a private
HOME / database / loopback port with `residentRestore` disabled, then drives:

- the REAL `codebuddy` **2.190.0** resident ACP host (operator credential copied into the private
  HOME, never mutated), and
- the REAL `agy` **1.5.29** resident ACP host on the measured gateway profile **`tokyo-alpha`**
  (model `v4.1flash`, pinned through the app's own `active-model` write after the UI opened the
  session; the gateway rejects its catalog default `qwen3.8-omni-flash`),

through the same HTTP + browser surfaces a person uses (standard login form, composer, permission
card, transcript). A `node` wrapper per real binary on the isolated `PATH` records every ACP byte in
both directions (`acp-codebuddy.log`, `acp-agy.log`).

- build sha / worktree HEAD: `657209a1b9403e49aa523b52c05dbc7dd2c7cf9a` (health `buildSha` equals HEAD)
- approval wait: `CLAUDE_TOOL_APPROVAL_TIMEOUT_MS=12000` (the app's own env knob; production default
  is 55000 ms) so the timeout arm is one reading inside the run
- run state root: `tmp/cb-shared-approval-broker/run-1797047112762/` (not committed)

## Legs

| leg | provider | action | reading |
| --- | --- | --- | --- |
| CB-ALLOW | codebuddy (`Default Mode`) | person clicks **Allow once** | Bash row ran (`completed` card status, marker in transcript, 1 `tool_result` frame); digest `client=1`, `pending=0` |
| CB-REJECT | codebuddy (`Default Mode`) | person clicks **Deny** | `Permission denied for tool: Bash` row, card status `error`, denied row settled in 549 ms; the NEXT turn answered; digest `client=2`, `pending=0` |
| CB-UNATTENDED | codebuddy | page closed while the turn was in flight (0 browsers) | digest `unattended=1`, `pending=0`; no parked request; tool card `error`; no Running row |
| CB-TIMEOUT | codebuddy | connected but never answered | `permission_cancelled` frame `reason=timeout` after 12.7 s; digest `timeout=1`, `pending=0`; tool card `error`; golden path still sent the rejected-tool row |
| AGY-ALLOW | agy (`tokyo-alpha` / `v4.1flash`) | person clicks **Allow once** | `run_command` ran; transcript shows `Command output: AGY_SHARED_ALLOW_…` + `Exit code: 0`; turn `complete`; after reload the row is settled (`running=false`, no Running label) |
| AGY-REJECT | agy (`tokyo-alpha` / `v4.1flash`) | person clicks **Deny** | `run_command` rows render **Error** with `permission check failed … user denied permission`; turn `complete`; next turn answered; after reload `running=false`, 4× Error labels, no Running label |

Codebuddy decision channels come from the app's own read face,
`GET /api/providers/codebuddy/approvals?sessionId=…` (`decidedBy` distribution, `pending`).
Final digest for the codebuddy session:

```
pending=0  decided=4
decidedBy: client=2  unattended=1  timeout=1  cancelled=0  view_image_policy=0
```

## ACP wire (both directions, recorded by the PATH wrappers)

| provider | `session/request_permission` in | selected replies out | allow optionId | deny optionId | cancelled replies |
| --- | --- | --- | --- | --- | --- |
| codebuddy | 4 | 4 | 1 | 3 | 0 |
| agy | 2 | 2 | 1 | 1 | 0 |

The codebuddy deny replies select the request-carried `reject` option (3 = reject + unattended +
timeout); the agy deny selects `deny`. Raw frames: `acp-codebuddy.log`, `acp-agy.log`; the
normalized client wire: `ws-frames.jsonl`; the isolated server's log: `server-log.txt`.
`permission_request` / `permission_resolved` frame shapes are the same as before the refactor:
per-leg counts are in `readings.json` (`frames.permissionRequest` / `frames.permissionResolved`).

## Known reading outside this task's mechanism (recorded, not hidden)

On the agy **live** transcript, the one `run_command` call is rendered as duplicate rows because
its ACP lifecycle frames (`pending`, `in_progress`, then the terminal `completed`/`failed` update,
all sharing one `toolCallId`) are folded as separate rows; the non-terminal rows keep their
`in_progress` status and therefore show a `Running` badge. This is visible in
`09-agy-allow-ran.png` (3× Running) and `readings.json` (`legs.agyAllow.statusBadges`), while the
tool's own result is present (`Command output` + `Exit code: 0`). After a reload the transcript is
read from history: one row, `Exit code: 0`, no Running label (`09b-agy-allow-after-reload.png`,
`legs.agyAllow.history`). The agy **reject** rows do not show this because the error result wins
the badge (`10-agy-reject-settled.png`).

The ACP frames prove this is a transcript-fold duplication, not an unanswered approval: one
`toolCallId`, one terminal `completed` update, and one selected `allow` reply. The approval state
machine itself drains (`pending=0`, next turn answers). The live-fold duplicate-row/badge behaviour
belongs to the agy tool-update normalizer + transcript grouping, not to the shared approval broker,
and it is unchanged by this task; it should be filed separately rather than silently claimed here.

## Files

| file | what |
| --- | --- |
| `probe.mjs` | the real-app probe that produced everything here |
| `readings.json` | every leg's readings (page, digest, frame counts, history re-read) |
| `acp-codebuddy.log` / `acp-agy.log` | raw ACP bytes, both directions |
| `ws-frames.jsonl` | normalized client frames (both pages: allow/reject page + reopened page) |
| `server-log.txt` | the isolated server's log |
| `01…11-*.png` | the browser at each leg (including the after-reload readings) |

## Re-run

```bash
# in this worktree (built: npm run build)
PROBE_APPROVAL_TIMEOUT_MS=12000 node docs/evidence/codebuddy-shared-approval-broker/probe.mjs
```

The probe refuses to run against a stale bundle: `health.buildSha` must equal `git rev-parse HEAD`.
