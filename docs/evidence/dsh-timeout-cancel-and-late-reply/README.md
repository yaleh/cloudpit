# dsh-timeout-cancel-and-late-reply — evidence

- task: `dsh-timeout-cancel-and-late-reply`
- generated: 2026-12-12 (real-DSH probe + unit criteria)
- pinned package: `@deepseek-ai/dsh@0.2.2-rc.5`
- model endpoint: the user-1 profile (`litellm`, `v4.1flash`); the credential is
  read through `createDshSettingsSource({userId:1})` and is never written into
  this directory — the launch home lives under the repo's gitignored `tmp/`.

## Real-DSH long turn (production driver path)

Command (from the worktree root):

```bash
npx tsx --tsconfig server/tsconfig.json \
  docs/evidence/dsh-timeout-cancel-and-late-reply/probe.mts
```

`probe.mts` builds `DshHostDriver` (the same driver `provider-runtime.service`
uses), starts a resident host for `dsh-user:1`, binds one session and runs the
prompt `Use the bash tool to run exactly this command ...: sleep 150; echo
late-pong`. `requestTimeoutMs = 120000` is the production default.

Readings (`evidence/long-turn-frames.json`, `evidence/long-turn-acp-*.ndjson`,
`evidence/long-turn-journal-tail.ndjson`):

| reading | value |
| --- | --- |
| session created | `01ce4767-…` (real ACP session id) |
| bash tool call starts | +3.3 s |
| local timeout | +121 483 ms (`DSH_ACP_REQUEST_TIMEOUT`, `session/prompt timed out after 120000ms`) |
| `session/cancel` on the wire | present, **no `id`**, `params.sessionId` = the ACP session |
| turn-level frames at timeout | `stream_end` (original block) → `error` → `complete` (`exitCode=1`, `aborted=false`) |
| retained late reply | the agent's terminal `{"id":3,"result":{"stopReason":"cancelled"}}` |
| post-timeout content forwarded | `tool_result` (aborted bash call) at +121 505 ms, then `stream_end` for `…-1-1#late` at +121 507 ms |
| process after the late reply | alive (`processAliveAfterLateReply=true`) |
| journal | `turn/end` seq 22, `reason.kind=aborted` |

The turn held the client window for 120 s (bash job ran 118 s before the
timeout cancel aborted it). The answer the agent produced after the window —
here the aborted tool result — reaches the writer in the distinct `#late`
block instead of being dropped as `reply for unknown id`; the retained terminal
reply then settles that block.

## Unit criteria (deterministic fake)

`evidence/unit-ac-criteria.tap` is the TAP output of:

```bash
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/dsh-permission-bridge.test.ts
```

The two arms that carry this task:

- `a prompt timeout cancels on the wire first and streams the late answer into a
  late block` — id-less cancel precedes the local complete; the fake keeps
  working past the window and its assistant text arrives as `stream_delta` on
  `dsh-app-late-1-1#late`, settled by a late `stream_end`; exactly one
  `complete`; the next prompt reuses the same pid.
- `the ACP connection retains a timed-out prompt id for its late reply (and
  drops it without a hook)` — positive arm: `onLateReply` receives
  `{stopReason:'end_turn'}` and no `reply for unknown id` is reported. Negative
  arm: the same request without the hook is reported unknown, i.e. deleting the
  retention reds the positive assertion.

## Not executed (disclosed, not claimed)

The DoD's isolated-app browser arm (real page + screenshot, >120 s prompt) was
**not** run: the real agent honours `session/cancel` (its post-timeout frames in
the probe are the aborted tool/thought rows, not a finished prose answer), so a
browser screenshot of a naturally-completed late answer cannot be produced with
the real model; the deterministic fake arm above is the reproducible proof of
the prose path, and the real arm above proves the retained-id/observability
path. No screenshot or WS capture is claimed here.
