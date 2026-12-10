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

- [ ] fake agy 超时臂：第一轮 `session/prompt` 静默超过 `idleTimeoutMs`，agent 收到 `session/cancel` 后延迟 500ms 才结束；在 cancel 完成前发第二轮 prompt，断言 driver **没有**把第二轮 `session/prompt` 写给 agent；cancel 完成后第二轮正常 `end_turn`，且只产生一条用户行/一条 complete。
- [ ] 重试臂：fake 对第二轮 prompt 第一次回 `-32602`/RPC error，message 含 `running prompt is being cancelled`；driver 在有界延迟后重试一次，第二次 `end_turn`；断言重试次数恰为 1，客户端没有出现两条 assistant 行或两次 complete。
- [ ] 正常 abort 回归：用户在工具执行中 abort，`session/cancel` 为 notification 形态，回合 settle，进程存活；紧接着下一轮 `end_turn`，不得出现 “running prompt is being cancelled”。
- [ ] 进程与清理：超时/取消/重试之后 `process.kill(pid,0)` 成功；closeHost 后进程组无残留。
- [ ] 可配置性：`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS` 仍是 env knob；测试用 100–300ms 的短窗口驱动，不依赖真实 120s。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-permission-bridge.test.ts` exit 0；`npx playwright test e2e/agy-permission.spec.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：删掉 `cancelling` 串行化，AC1 必须红；删掉错误重试，AC2 必须红；恢复后全绿。

## DoD

真实 agy + 真实 app：用 `AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000` 启动一个隔离实例，发一条会让 agent 静默超过 2s 的 prompt，触发超时；在超时后立即发下一条 prompt，页面不得出现 `Can't add this prompt ... running prompt is being cancelled`，下一条必须成功，且日志里能看到一次 cancel 完成后的 prompt（或一次重试）。再跑一次正常 abort + 下一轮，确认不回归。把 server.log、ACP 帧、页面截图贴进 Evidence。仅 fake 绿不算达成。

## Touches

- tasks/agy-cancel-timeout-serialization.md (self)
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- e2e/agy-permission.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
