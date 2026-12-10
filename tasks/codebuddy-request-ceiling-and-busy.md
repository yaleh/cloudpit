---
id: codebuddy-request-ceiling-and-busy
title: codebuddy 请求上限按进展、busy 输入显式化
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-resident-apply-selection
---
## Proposal

现状：CodeBuddy ACP transport 对每个 JSON-RPC 请求使用同一个 10 分钟 wall-clock 超时（`server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts:30,316-326`），`session/prompt` 也吃这个上限。一个正常但很长的回合（多次工具调用、持续有 `session/update`）会在第 10 分钟被 app 判成超时，而 CodeBuddy 进程仍在继续跑；反过来，一个真正静默/挂死的回合也要等满 10 分钟才被处理。agy 已有 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress` 的教训：上限应按“有没有进展”计量，而不是总墙钟。

另一个已实测的边界：同一会话第二个 prompt 在第一个未结束时得到 `CODEBUDDY_ACP_BUSY`（`codebuddy-host-driver.ts` 的 busy 分支），capability 也写着 `inputWhileBusy:false`。当前前端把它当普通发送失败还是显式 busy，需要固定成可读、可重试的状态；不要静默丢消息。

本任务把 `session/prompt` 改为 driver 层的 progress-aware watchdog：每收到该会话的 `session/update` 就续期；无任何更新超过 idle ceiling 才判死（cancel + 错误/complete），进程保留；控制类请求的短超时不变。busy 走显式 reading/UI 状态，不排队时不假装成功。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m2-resident-acp`（done）不同：M2 建 busy 拒绝与 cancel；本条把 busy 变成 UI 可读状态，并把 prompt 上限改为按进展。
- 与 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress`（done）同机制但不同 provider；agy 的 2h ceiling 读数不能直接照抄，codebuddy 用 idle ceiling + env override。
- 与 `codebuddy-resident-apply-selection` 无逻辑依赖，但两者都改 host driver，故用 depends_on 串行化。

## AC

- [x] progress 臂：fake ACP 对 `session/prompt` 每 200ms 发一条 `session/update`（如 `agent_message_chunk`），持续超过配置的 total ceiling（测试用 600ms）；断言回合不被判超时、最终 `end_turn`，进程存活。
- [x] idle 臂：fake 接受 prompt 后完全静默，idle ceiling 设为 300ms；断言 driver 在 ~300ms 内发 `session/cancel` 通知并以 `CODEBUDDY_TURN_IDLE_TIMEOUT` 写可见 error/complete，`process.kill(pid,0)` 仍成功，下一轮可继续。
- [x] 控制请求臂：`session/set_mode`/`session/set_model` 仍使用短请求超时，不继承 prompt 的 idle watchdog；一个迟到的控制响应仍按原超时失败，不得被当作“有进展”续命。
- [x] busy 臂：第一轮未结束时发第二个 prompt，断言返回 `CODEBUDDY_ACP_BUSY`（409），fake 侧收到的 `session/prompt` 帧数仍为 1；前端显示 busy/重试提示（不是普通失败、不把消息标记为已发送成功），消息内容保留可重发。
- [x] abort 臂：在 progress 回合中 abort，断言 `session/cancel` 为 notification 形态、回合 settle、进程存活；紧接着下一轮 `end_turn`。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-request-ceiling.test.ts server/modules/providers/tests/codebuddy-resident-acp.test.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：把 progress 续期删掉、恢复固定总超时，AC1 必须红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0 + 真实 app：用一个可配置的 idle ceiling（例如 `CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS=2000`）做两类实测：

1. 让回合持续有 `session/update` 超过旧 10 分钟等价窗口（测试可缩放；至少证明“有进展不被杀”）；
2. 让回合静默超过 idle ceiling，页面出现可见超时错误/complete，CodeBuddy 进程仍存活，下一轮正常。

再发一条 busy 输入，页面显示 busy 且消息可重发，fake/真实日志里没有第二个 prompt。把日志、WS 帧、页面截图贴进 Evidence。仅 fake 绿不算达成。

## Evidence

真实 `codebuddy 2.190.0` + 合并 develop 后的本 worktree 构建（isolated HOME/DB/port，采集时 `health.buildSha=3fba0b43614be6d3add7e58ae0f00eeb7ad518f6` = 采集时 HEAD）。退出前的 catch-up merge 只带入兄弟任务 `codebuddy-live-token-budget-and-usage` 的代码（`codebuddy-acp-normalize.ts` 的 token-usage 归一化与 fake fixture 的对应臂）；本任务的 transport / host-driver / ChatInterface / useChatComposerState 文件在 `3fba0b43..HEAD` 的 diff 为空。`CODEBUDDY_ACP_TURN_IDLE_TIMEOUT_MS=45000`。全部读数与截图在 `docs/evidence/codebuddy-request-ceiling-and-busy/`（`readings.json`, `ws-frames.jsonl`, `server-log.txt`, `real-codebuddy-transcript.jsonl`, `probe.mjs`, 4 张 PNG）。

1. **progress 不被杀**：一个 1600 词流式长文 + 6 个连续 Bash 调用（每个 `sleep 1`）的回合 `wallMs=105225`（> 45000ms idle ceiling），期间相邻 WS 帧最大间隔 `maxFrameGapMs=2358`（< ceiling），`updateFrames=724`，`errorRows=0`，最终 `PROGRESS_aa7ec212` 可见 → `01-progress-outlives-ceiling.png`。回合因持续的 `session/update` 续期而活过 ceiling。
2. **idle 可见错误 + 进程存活 + 下一轮正常**：`sleep 150` 回合静默超过 ceiling，`elapsedMs=49684`；WS 帧 `kind:"error"`, `code:"CODEBUDDY_TURN_IDLE_TIMEOUT"`, content `codebuddy ACP session/prompt made no progress for 45000ms (idle ceiling)`，紧随 `kind:"complete"`, `exitCode:1`；页面显示该错误与其 code → `03-idle-error-visible.png`；host pid `15120` `processAlive=true`；下一轮 `NEXT_OK_aa7ec212` 在同一 pid 上正常结束（`completeSuccessFrames=1`, `errorFramesAdded=0`, 拼接的 `stream_delta` 含该词）→ `04-next-turn-after-idle.png`。`server-log.txt` 记录 `[codebuddy] prompt failed session=...: codebuddy ACP session/prompt made no progress for 45000ms (idle ceiling)`。
3. **busy 输入**：第一轮未结束时发 `BUSY_SECOND_aa7ec212`，页面不把它标成已发送，而是显示 `QUEUED · Will send when this finishes` 的可编辑/可删除卡片（消息内容保留）→ `02-busy-queued-not-sent.png`；真实 CodeBuddy 会话日志 `real-codebuddy-transcript.jsonl` 中 `BUSY_SECOND` 出现 **0** 次，证明第二个 prompt 从未到达模型。

负控制（AC7）：把 progress 续期条件临时关掉（`if (false && idleTimeoutMs !== undefined && progressSessionId !== null)`）后 AC1 红（`AssertionError: a progressing turn must reach its own end_turn — null !== 'end_turn'`，其余 4 条仍绿）；恢复后 5/5 绿。

## ADR-007 dark axis

L_G server-import-cycle-budget: cycles=0, unresolvedInternalBudget=19, staticFileEdges=1301

## Touches

- tasks/codebuddy-request-ceiling-and-busy.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/tests/codebuddy-request-ceiling.test.ts (new)
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/websocket/services/dispatch/chat-run-dispatch.service.ts
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/shared/hooks/useProviderCapabilities.ts
- src/shared/types/projectsSessions.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/residentComposerEnableAffordance.test.tsx
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- docs/evidence/codebuddy-request-ceiling-and-busy/readings.json
- docs/evidence/codebuddy-request-ceiling-and-busy/ws-frames.jsonl
- docs/evidence/codebuddy-request-ceiling-and-busy/server-log.txt
- docs/evidence/codebuddy-request-ceiling-and-busy/real-codebuddy-transcript.jsonl
- docs/evidence/codebuddy-request-ceiling-and-busy/probe.mjs
- docs/evidence/codebuddy-request-ceiling-and-busy/01-progress-outlives-ceiling.png
- docs/evidence/codebuddy-request-ceiling-and-busy/02-busy-queued-not-sent.png
- docs/evidence/codebuddy-request-ceiling-and-busy/03-idle-error-visible.png
- docs/evidence/codebuddy-request-ceiling-and-busy/04-next-turn-after-idle.png
