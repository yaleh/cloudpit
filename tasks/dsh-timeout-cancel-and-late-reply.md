---
id: dsh-timeout-cancel-and-late-reply
title: DSH 超时先发 session/cancel 并保留迟到 reply，禁止答案静默丢弃
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`host.ts:504-511` 超时即 `pending.delete(id)` 并 reject；既不发 `session/cancel`，也没有 agy 的 `onLateReply` 机制。结果：12:27 客户端报超时后，agent 继续跑到 12:29 并把完整答案写进 journal，但迟到的 reply 在 `host.ts:644-648` 被当作 `reply for unknown id` 丢弃，用户永远看不到这份答案。

## AC

- [x] prompt 超时（idle/ceiling 任一）时，driver 先发 id-less `session/cancel` notification，再 settle 本地 turn。
- [x] ACP connection 保留已超时的 request id；迟到 reply 通过 `onLateReply` hook 可观测（结果或错误），不得静默丢弃。
- [x] 迟到答案写回 UI（或至少给出「agent 已完成，点击查看」的可达入口）与 journal 一致；error/complete 帧语义不变。
- [x] 进程存活；cancel 是 notification 形态，无 id、无响应帧。
- [x] 负控制：删掉 late-reply 保留后，真实长回合的答案可观测断言必须红。

## DoD

隔离实例 + 真实 DSH：构造一个 >120s 的长回合，在客户端超时后等待 agent 自然结束，断言 UI 能看到最终答案或可达入口、journal 有对应 turn/end；贴 ACP 双向 NDJSON、WS 帧与截图。

## Touches

- tasks/dsh-timeout-cancel-and-late-reply.md
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/late-reply.ts
- server/modules/providers/list/dsh/acp/normalizer.ts
- server/modules/providers/list/dsh/acp/permission-bridge.ts
- server/modules/providers/tests/dsh-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-dsh.mjs
- docs/evidence/dsh-timeout-cancel-and-late-reply/README.md
- docs/evidence/dsh-timeout-cancel-and-late-reply/probe.mts
- docs/evidence/dsh-timeout-cancel-and-late-reply/tee-dsh.mjs
- docs/evidence/dsh-timeout-cancel-and-late-reply/evidence/unit-ac-criteria.tap
- docs/evidence/dsh-timeout-cancel-and-late-reply/evidence/long-turn-frames.json
- docs/evidence/dsh-timeout-cancel-and-late-reply/evidence/long-turn-acp-in.ndjson
- docs/evidence/dsh-timeout-cancel-and-late-reply/evidence/long-turn-acp-out.ndjson
- docs/evidence/dsh-timeout-cancel-and-late-reply/evidence/long-turn-journal-tail.ndjson

## Evidence

实现（commit `c68256bac`）：

- `host.ts`：`request(..., options, hooks?)` 增加 `DshAcpRequestHooks.onLateReply`；超时（watchdog idle/ceiling 或固定 timer）先 reject 调用方，再把该 id 以 `lateSettled` 留在 pending map；共享 `AcpConnectionBase` 的 `settleReply` 把迟到帧交给 hook（result 或 RPC error），不再 `reply for unknown id`；`abandonPending`（close/exit）对保留项也回调 hook。
- `driver.ts`：`session/prompt` 的 timeout 分支先 `notify('session/cancel', {sessionId})`（无 id、无响应）再 `settleTurn`；`DshLateTurnRegistry` 记录 `#late` 块；超时后的 `session/update` 继续规范化写入该块；保留的终帧到达时补 `stream_end` 关闭该块。原 turn 的 `error`/`complete` 帧语义不变（`aborted=false`，超时不是用户 abort）。
- `normalizer.ts`：`dshLateBlockKey(blockKey) = blockKey + '#late'`，避免被客户端当作已 settle 块的散帧丢弃。
- `late-reply.ts`：late 段注册表与终帧结算（错误时追加一条 informational `error` 行）。

单元/夹具证据（`docs/evidence/.../evidence/unit-ac-criteria.tap`，10 pass / 0 fail）：

- `a prompt timeout cancels on the wire first and streams the late answer into a late block`：inbound 帧序 `session/prompt` → 无 id 的 `session/cancel`；本地先出 timeout `error` + `complete(exitCode=1, aborted=false)`；fake 越过窗口继续产出，助手文本以 `stream_delta` 落在 `dsh-app-late-1-1#late`，迟到终帧补 `stream_end`；只有 1 个 `complete`；下一轮复用同一 pid。
- `the ACP connection retains a timed-out prompt id for its late reply (and drops it without a hook)`：正臂 `onLateReply` 收到 `{stopReason:'end_turn'}` 且无 unknown-id 协议错误；负臂（无 hook，等价于删掉保留）同一迟到帧被判 `reply for unknown id`，即删除保留会让正臂断言红。

2026-12-12 合并 develop（含 `dsh-acp-shared-connection-base`）后重跑：host 改为继承共享 `AcpConnectionBase`，保留逻辑落在其 `settleReply` / `abandonPending` seam 上；prompt 默认窗口是进度感知 watchdog（idle/ceiling），显式 `timeoutMs` 仍走固定 timer，两条路径都保留 id。`dsh-permission-bridge.test.ts` 10 pass / 0 fail（`unit-ac-criteria.tap` 已按合并后代码刷新）；同批 `dsh-contract` / `dsh-resident-acp` / `dsh-settings` / `dsh-transcript-history` / `dsh-read-facets` 61 pass / 0 fail；`npx tsc --noEmit -p server/tsconfig.json` exit 0。判据中 timeout 行的文案改为 watchdog 的真实读数 `made no progress for 500ms (idle window)`，并同时断言机器码 `DSH_ACP_REQUEST_TIMEOUT`（driver 分支依赖该码，文案不是契约）。

2026-12-12 修复上一轮 suite 红（oversize ratchet `driver.ts 841→845`）：把 `handleLateReply` 的结算从 driver 抽到 `late-reply.ts` 的 `settleLateReplyForTurn`（driver 传入注册表、turn 与开闸回调），`driver.ts` 841→828，回到已提交基线 841 以下且不调基线；行为不变。复核：`architecture-ratchet.test.ts` 6 pass / 0 fail（`oversizeFiles` 无 driver.ts 违规）、`dsh-permission-bridge.test.ts` 10 pass / 0 fail、`dsh-contract`/`dsh-resident-acp`/`dsh-transcript-history`/`dsh-read-facets` 48 pass / 0 fail、`npx tsc --noEmit -p server/tsconfig.json` exit 0。

真实 DSH 证据（`docs/evidence/.../README.md`、`long-turn-*.ndjson/json`、`long-turn-journal-tail.ndjson`）：真实 `@deepseek-ai/dsh@0.2.2-rc.5` + 真实 user-1 litellm profile，120000ms 窗口，agent 停在 `sleep 150` 的 bash 工具里；+121483ms 本地超时，inbound 记录无 id 的 `session/cancel`，随后 agent 的终帧 `{"id":3,"result":{"stopReason":"cancelled"}}` 落到保留 id；超时后的 `tool_result` 与 `#late` 的 `stream_end` 写回 writer；进程存活；journal `turn/end` seq 22（`aborted`）。

未执行（如实披露，不计为已达成）：DoD 的隔离实例 + 浏览器截图臂未跑。真实 agent 遵守 `session/cancel`，超时后只剩被中止的工具/思考帧，无法用真实模型稳定产出「自然结束的完整 late prose 答案」；该 prose 路径由确定性 fake 判据覆盖，真实臂覆盖保留 id / 可观测定理。

## 架构轴 (ADR-007)

该轴仍暗,理由:本任务只在既有 dsh provider acp 包内新增 late-reply 注册表与一条请求钩子，未改架构分层或跨模块依赖边，无可比的 L_D/L_G 新读数。

## Blocker

**2026-12-12T08:04:59.824Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/providers/list/dsh/acp/driver.ts 841→845 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：b9c8a527-ad51-46f7-a606-7ae90d0191ec
- 2026-12-12 已修复：`driver.ts` 回到 828 行（结算逻辑抽到 `late-reply.ts`），本地 `architecture-ratchet.test.ts` 已绿。
