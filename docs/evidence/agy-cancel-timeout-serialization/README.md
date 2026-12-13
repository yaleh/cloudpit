# agy-cancel-timeout-serialization — real-app DoD evidence

Two runs against a real, isolated Cloudpit instance (`scripts/isolated-instance.sh`,
the built `dist`/`dist-server` of this worktree) driving the real `agy` 1.5.28
through the local gateway service profile **`tokyo-alpha`** (model `v4.1flash`),
with `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000` and `AGY_ACP_PROMPT_CEILING_MS=600000`.
The fake arms in `server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts`
are necessary but NOT this evidence; these are the real-CLI readings.

## Leg 1 — timeout, then the next prompt immediately

App session `dba60988-7b40-49f9-9d15-954d4458ad67`, provider session
`ad32ab9a-b98d-4def-afed-b9796c83576f`.

* Turn 1: `Run exactly this shell command and wait for it to finish: sleep 8`
  (`permissionMode: acceptEdits`). The agent started `run_command`, then went
  silent inside it; the 2000 ms idle watchdog fired:
  `AGY_ACP_REQUEST_TIMEOUT`, `mode=idle`, `elapsedMs=3853`,
  `inFlightToolCalls=1`, `progressCount=0`.
* Turn 2 was sent as soon as the timeout's `complete` frame arrived:
  `Say exactly: AFTER_TIMEOUT_SECOND_TURN`.

ACP frame ordering (`acp-in-timeout-leg.ndjson` / `acp-out-timeout-leg.ndjson`):

| time (Z) | frame |
| --- | --- |
| 18:27:56.311 | `session/prompt` id=6 (turn 1) |
| 18:28:00.164 | `session/cancel` notification (watchdog timeout) |
| 18:28:00.168 | reply id=6 `{"stopReason":"cancelled"}` — the agent finished cancelling |
| 18:28:00.204 | `session/prompt` id=7 (turn 2) — written **after** the cancelled reply |
| 18:28:02.256 | reply id=7 `{"stopReason":"end_turn"}` |

WebSocket readings (`ws-frames-timeout.json`):

* turn 1 `complete`: `exitCode=1`, error frame `code=AGY_ACP_REQUEST_TIMEOUT`
  (`details.mode=idle`, `details.idleMs=2000`, `details.inFlightToolCalls=1`);
* turn 2 `complete`: `exitCode=0`, **0** frames containing
  `running prompt is being cancelled`, **0** error frames.

The page (`session-after-timeout.png`, text in `session-after-timeout.page.txt`)
shows the first `run_command / sleep 8` row settled as cancelled and the second
reply `AFTER_TIMEOUT_SECOND_TURN` drawn normally.

## Leg 2 — normal abort, then the next prompt

App session `4318f18a-0f9d-461a-a24d-64d434c30f66`, provider session
`cd519dd5-5d9e-4f38-a68b-09b182871758`.

A `chat.abort` was sent as soon as the `tool_use` row appeared, while
`run_command / sleep 30` was executing. ACP ordering
(`acp-in-abort-leg.ndjson` / `acp-out-abort-leg.ndjson`):

| time (Z) | frame |
| --- | --- |
| 18:29:42.860 | `session/prompt` id=6 |
| 18:29:44.844 | `session/cancel` notification (user abort) |
| 18:29:44.847 | reply id=6 `{"stopReason":"cancelled"}` — process survived |
| 18:29:44.950 | `session/prompt` id=7 (next turn, sent immediately) |
| 18:29:46.666 | reply id=7 `{"stopReason":"end_turn"}` |

WebSocket readings (`ws-frames-abort.json`): aborted `complete.aborted=true`;
the next turn's `complete.exitCode=0`; **0** `running prompt is being cancelled`
frames and **0** error frames after the abort.

## Server log

`server-log-excerpt.txt` carries the isolated `server.log` lines and the counts:
one `AGY_ACP_REQUEST_TIMEOUT` (leg 1), zero
`running prompt is being cancelled`, zero `AGY_ACP_RPC_ERROR`.

## Cleanup

`scripts/isolated-instance.sh stop` reports `ok=true`, empty
`residual_scopes`, and the port no longer serving. No `agy-wrap` process remains.
