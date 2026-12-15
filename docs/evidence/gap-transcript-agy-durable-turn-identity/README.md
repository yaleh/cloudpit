# gap-transcript-agy-durable-turn-identity — real restart evidence

A real `agy` 1.5.31 session served by an isolated Cloudpit instance built from
this worktree's `dist`/`dist-server`, through the local gateway service profile
**`tokyo-alpha`** (model `v4.1flash`). The transcript is agy's own
`transcript_full.jsonl`; no fixture is involved.

## Why the session was restarted

The defect is a driver-PROCESS fact: `AgyResidentSession.turnSerial` starts at
zero in every fresh driver process, while the transcript reader counts turns
from the file. A conversation resumed by a new process therefore minted a live
turn identity that named an older turn than the persisted row of the same
reply. Restarting the whole server (not just the `agy acp` child) is the only
way to replace the driver instance; the session row and the transcript survive
it.

| step | observation |
| --- | --- |
| boot 1 | server pid `2189582`, isolated HOME under the run's throwaway state dir |
| turn 1 | prompt `Say exactly: DURABLE_ANCHOR_SAME_REPLY`; complete `exitCode=0`, `success=true`; live block keys `agy-ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f-0-1` |
| restart | the server process was stopped (`isolated-instance stop`), then a new server was started on the same DB/settings/HOME: pid `3144207` |
| turn 2 | the SAME prompt, sent from the restarted server; complete `exitCode=0`, `success=true`; live block keys `agy-ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f-2-1`; a NEW `agy` child pid `3278563` (the resumed conversation was `session/load`ed) |

## The alignment reading

App session `ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f`, provider conversation
`bc4e8048-1d8d-4943-b7ef-b6d40f07156b`.

History read from the shipped API after the restart
(`GET /api/providers/sessions/<app>/messages`):

| row | id | blockKey |
| --- | --- | --- |
| turn 1 reply | `agy-assistant-1` | `agy-ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f-0-1` |
| turn 2 reply | `agy-assistant-4` | `agy-ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f-2-1` |

The live key the restarted driver minted for turn 2 is
`agy-ae6c6c74-5c7d-4928-a182-9dd2e99b3c9f-2-1` — the SAME turn half as the
persisted row of that turn. The fresh process's in-memory serial was 1, so the
pre-fix key would have been `agy-…-1-1`, which names no persisted turn and
cannot be joined. Both replies carry the identical text
(`DURABLE_ANCHOR_SAME_REPLY`) yet keep different turn halves (`-0` and `-2`), so
the two turns are two rows and the same-turn copy is retired by identity.

Transcript steps written by the real CLI: `0 USER_INPUT`,
`1 PLANNER_RESPONSE`, `2 USER_INPUT`, `3 SYSTEM_MESSAGE` (host receipt),
`4 PLANNER_RESPONSE`. The step counter continued across the process restart, as
the live key and the persisted row both show.

## Browser reading

[`resumed-turn-drawn-once.png`](./resumed-turn-drawn-once.png) is the transcript
panel of the real page after the restart (project/conversation chrome cropped
out). The two turns each draw their reply exactly once — two assistant leaves
with the text, no third copy. Measured on the same page: `exactLeaves=2`,
streamed error frames `0`.

The composer shows `v4.1flash (Tokyo Alpha)`; the page header shows the
temporary `workspace` project the isolated instance created.

## Reproduce

1. `npm run build` in the worktree.
2. Start the isolated instance with the operator's profile document copied into
   its throwaway HOME (`.config/cloudpit`), source DB `~/.cloudpit/auth.db`.
3. Create the session through `POST /api/providers/sessions` with
   `provider=agy`, `serviceProfileId=tokyo-alpha`, `model=v4.1flash`,
   `permissionMode=bypassPermissions`, then send each prompt from the page.
4. `scripts/isolated-instance.sh stop`, then start
   `dist-server/server/index.js` manually with the same
   `HOME/DATABASE_PATH/SERVER_SETTINGS_PATH/SERVER_PORT` and the same isolated
   HOME; the second prompt resumes the binding via `session/load`.

No token, gateway key or private project name is committed here; the screenshot
is cropped to the transcript and the JSON readings name only ids, keys, counts
and exit codes.
