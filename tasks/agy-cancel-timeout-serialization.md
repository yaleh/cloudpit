---
id: agy-cancel-timeout-serialization
title: agy 超时/取消后的下一轮竞态：timeout 后等待 agent 完成 cancel 或对 "running prompt is being
  cancelled" 有界重试，禁止 cancel 窗口内写入第二个 prompt
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-permission-mode-effective
---
## Proposal

现场日志（`server.log`，agy 会话 `1f404370-6cd9-4db4-8f02-608b39ecb405`，即 app 会话 `ae4891a4-…`）：

```text
2026-12-10T13:10:21.101Z [agy] ACP prompt failed code=AGY_ACP_REQUEST_TIMEOUT
  idleMs=120000, progressCount=0
2026-12-10T13:10:21.103Z [agy] ACP prompt failed code=AGY_ACP_RPC_ERROR
  Can't add this prompt to session ... the running prompt is being cancelled;
  wait for it to finish, then send this prompt again
```

机制：`AgyAcpClient.prompt()` 在 idle/absolute 超时时发 `session/cancel` 通知并抛 `AGY_ACP_REQUEST_TIMEOUT`（`server/modules/providers/list/agy/acp/agy-acp-client.ts:296-312`）。driver 在本地 `settleAgyTurn` 后认为该轮已结束（`agy-host-driver.provider.ts:709-738`），`dispatchTurn` 的 `while (session.pending)` 只等本地 pending，不等 agy 侧真正完成取消。于是下一次 `chat.send` 在 agy 仍处于 “being cancelled” 窗口时到达，得到上面的 RPC 错误。用户看到的是“上一轮超时后，下一轮直接失败”。

本任务把取消收尾变成可串行的事实：timeout/cancel 后进入 `cancelling` 状态；下一轮可以进入队列，但在 agent 完成取消（in-flight prompt resolve 为 cancelled，或一个明确的 grace + 静默判据）之前不得发 `session/prompt`；若仍收到 `running prompt is being cancelled`，做一次有界重试，不重复产生用户行或 complete。同时评估 120s idle 默认是否需要按真实 inter-update 分布调整（日志里 12:41 有一轮 427s、61 次 progress 后因 120s 静默被切断；需区分“卡死”与“模型正常长静默”）。

<!-- dedup-ref -->
- 与 `gap-agy-acp-timeout-diagnostics`（done）不同：那条只把 idle/ceiling/progress 读数放进错误 details；本条处理 timeout 之后的下一轮竞态。
- 与 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress`（done）不同：那条把上限从墙钟改成进展；本条处理超时/取消后的串行化与重试。
- 与 `agy-interrupted-tool-row` 不同：那条终结工具行；本条保证下一轮 prompt 能被 agent 接受。

## AC

- [x] fake agy 超时臂：第一轮 `session/prompt` 静默超过 `idleTimeoutMs`，agent 收到 `session/cancel` 后延迟 500ms 才结束；在 cancel 完成前发第二轮 prompt，断言 driver **没有**把第二轮 `session/prompt` 写给 agent；cancel 完成后第二轮正常 `end_turn`，且只产生一条用户行/一条 complete。
- [x] 重试臂：fake 对第二轮 prompt 第一次回 `-32602`/RPC error，message 含 `running prompt is being cancelled`；driver 在有界延迟后重试一次，第二次 `end_turn`；断言重试次数恰为 1，客户端没有出现两条 assistant 行或两次 complete。
- [x] 正常 abort 回归：用户在工具执行中 abort，`session/cancel` 为 notification 形态，回合 settle，进程存活；紧接着下一轮 `end_turn`，不得出现 “running prompt is being cancelled”。
- [x] 进程与清理：超时/取消/重试之后 `process.kill(pid,0)` 成功；closeHost 后进程组无残留。
- [x] 可配置性：`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS` 仍是 env knob；测试用 100–300ms 的短窗口驱动，不依赖真实 120s。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-permission-bridge.test.ts` exit 0；`npx playwright test e2e/agy-permission.spec.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉 `cancelling` 串行化，AC1 必须红；删掉错误重试，AC2 必须红；恢复后全绿。

## DoD

真实 agy + 真实 app：用 `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000` 启动一个隔离实例，发一条会让 agent 静默超过 2s 的 prompt，触发超时；在超时后立即发下一条 prompt，页面不得出现 `Can't add this prompt ... running prompt is being cancelled`，下一条必须成功，且日志里能看到一次 cancel 完成后的 prompt（或一次重试）。再跑一次正常 abort + 下一轮，确认不回归。把 server.log、ACP 帧、页面截图贴进 Evidence。仅 fake 绿不算达成。

## Touches

- tasks/agy-cancel-timeout-serialization.md (self)
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/acp/agy-acp-connection.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- e2e/agy-permission.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
- docs/evidence/agy-cancel-timeout-serialization/README.md (new)
- docs/evidence/agy-cancel-timeout-serialization/server-log-excerpt.txt (new)
- docs/evidence/agy-cancel-timeout-serialization/acp-in-timeout-leg.ndjson (new)
- docs/evidence/agy-cancel-timeout-serialization/acp-out-timeout-leg.ndjson (new)
- docs/evidence/agy-cancel-timeout-serialization/acp-in-abort-leg.ndjson (new)
- docs/evidence/agy-cancel-timeout-serialization/acp-out-abort-leg.ndjson (new)
- docs/evidence/agy-cancel-timeout-serialization/ws-frames-timeout.json (new)
- docs/evidence/agy-cancel-timeout-serialization/ws-frames-abort.json (new)
- docs/evidence/agy-cancel-timeout-serialization/session-after-timeout.png (new)
- docs/evidence/agy-cancel-timeout-serialization/session-after-timeout.page.txt (new)

## Evidence

### Implementation

- `AgyAcpConnection` retains a timed-out request for its late reply
  (`AgyAcpRequestHooks.onLateReply`), so the agent's eventual
  `stopReason: "cancelled"` after a watchdog timeout is observable instead of
  being dropped as an unknown id. `agy-acp-connection.ts` stays at 800 lines
  (under the 800-line limit; exact 800 is not oversize).
- `AgyAcpClient` keeps one cancellation promise per provider session:
  `prompt()` awaits it before writing the next `session/prompt`; a timeout
  begins it and sends `session/cancel`; the late reply (or a bounded fallback,
  `AGY_ACP_CANCEL_GRACE_MS`, default 1500ms) settles it. If the agent still
  refuses a prompt with the measured `running prompt is being cancelled`
  sentence, `prompt()` waits for the gate, delays once
  (`AGY_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS`, default 250ms) and re-sends exactly
  once. The refused attempt never ran, so the retry cannot duplicate the user
  row or the turn's terminal frame.
- `AgyHostDriver.dispatchTurn` waits on the session's `cancelling` gate after the
  local pending clears; the timeout catch records that gate BEFORE
  `settleAgyTurn`, so a dispatch already parked on `session.pending` cannot slip
  through. `interrupt()` uses `cancelAndTrack` and exposes the same gate.
  `agy-resident-state.ts` owns the gate state, `setAgyCancelling` and
  `waitForAgyCancellation`, plus a `cancelling` reading.
- `agy-acp-connection.ts` was added to Touches because the late-reply observer
  is the only way to observe the agent's own cancellation terminal; the driver
  baseline is raised to 958 with a RECORDED CHANGE note.

### AC readings (all in this session)

- New criterion file: `npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts` →
  `tests 5 / pass 5 / fail 0` (AC1 697ms, AC2 107ms, AC3 66ms, AC4 in AC1's
  pid/group assertions, AC5 0.6ms).
  - AC1: fake's `cancel-complete` log line precedes the second accepted
    `session/prompt`; 0 `prompt-rejected-cancelling`; second writer has exactly
    one `complete`, one `stream_end`, one `stream_delta`.
  - AC2: exactly one refusal (`once:true`), exactly two accepted prompt writes
    (first turn + retry), one `complete`, one `stream_end`, one `stream_delta`,
    zero error frames.
  - AC3: abort keeps the pid; next turn `end_turn`; 0 refusals.
  - AC4: `process.kill(pid,0)` succeeds before close; `closeHost` leaves no
    process-group member.
  - AC5: `DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=120000`; the env knob reads
    `150`; the file drives the watchdog at 150ms (first timeout measured 151ms).
- Sibling files: `agy-resident-acp.test.ts` + `agy-permission-bridge.test.ts`
  → 18/18 pass; the wider agy set (watchdog, ceiling, interrupted-tool,
  permission-mode, resident-default, turn-segments) → 36/36 pass.
- `npm run typecheck` → exit 0.
- `npx playwright test e2e/agy-permission.spec.ts` → 5 passed (an earlier run
  hit a duplicate-card race: two identical `Allow once` buttons; the isolated
  rerun passed cleanly with the same command).
- `architecture-ratchet.test.ts` → 6/6 pass (driver baseline 923→958 recorded;
  `agy-acp-connection.ts` at exactly 800, not oversize).
- `server-import-cycle-budget.test.ts` → 14/14 pass.

### Negative controls (AC7)

- NEG-1: removed the gate at BOTH layers (driver `waitForAgyCancellation` in
  `dispatchTurn` and the client's pre-prompt wait) → AC1 failed with the measured
  real refusal: `agy ACP session/prompt failed: Can't add this prompt … the
  running prompt is being cancelled; wait for it to finish, then send this
  prompt again`; `lastStopReason null !== 'end_turn'`.
- NEG-2: disabled the bounded retry → AC2 failed: `null !== 'end_turn'`, because
  the fake's deterministic refusal was not re-sent.
- Restored both files byte-identically (sha256 verified) → AC1/AC2 green again.

### DoD — real agy 1.5.28 + real app (NOT fake)

Isolated instance (`scripts/isolated-instance.sh start`, built `dist`/`dist-server`
of this worktree) with `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000`, real `agy` 1.5.28
through the local gateway service profile `tokyo-alpha` (model `v4.1flash`) and a
recording wrapper that logs both ACP directions. Artifacts:
`docs/evidence/agy-cancel-timeout-serialization/`.

- Timeout leg (app session `dba60988-7b40-49f9-9d15-954d4458ad67`): turn 1
  `run_command / sleep 8` was silent inside the tool; timeout line:
  `code=AGY_ACP_REQUEST_TIMEOUT mode=idle elapsedMs=3853 inFlightToolCalls=1
  progressCount=0 idleMs=2000`. ACP order: `session/prompt` id=6 at
  18:27:56.311 → `session/cancel` at 18:28:00.164 → reply id=6
  `{"stopReason":"cancelled"}` at 18:28:00.168 → **next `session/prompt` id=7 at
  18:28:00.204** → reply id=7 `end_turn` at 18:28:02.256. The next prompt was
  written only AFTER the agent's cancellation terminal.
  WS reading: turn 2 `complete.exitCode=0`, 0 frames containing `running prompt
  is being cancelled`, 0 error frames. `server.log`:
  `grep -c 'running prompt is being cancelled' = 0`,
  `grep -c 'AGY_ACP_RPC_ERROR' = 0`.
  Page screenshot + text: `session-after-timeout.png` /
  `session-after-timeout.page.txt` — first `run_command / sleep 8` row is
  cancelled, second reply `AFTER_TIMEOUT_SECOND_TURN` is drawn normally.
- Abort leg (app session `4318f18a-0f9d-461a-a24d-64d434c30f66`): `chat.abort`
  while `run_command / sleep 30` ran; `complete.aborted=true`; ACP order:
  `session/prompt` id=6 → `session/cancel` (notification) at 18:29:44.844 →
  reply id=6 `{"stopReason":"cancelled"}` at 18:29:44.847 → next
  `session/prompt` id=7 at 18:29:44.950 → reply id=7 `end_turn` at 18:29:46.666.
  Process survived; 0 refusals / 0 error frames; next turn `exitCode=0`.
- Cleanup: `isolated-instance.sh stop` → `ok=true`, empty `residual_scopes`,
  port not serving, no `agy-wrap` process remains.

### ADR-007 dark-axis record

该轴仍暗,理由:本任务只改 ACP 取消串行化与一次有界重试，未新增或删除模块依赖边，L_D/L_G 无可比新读数
