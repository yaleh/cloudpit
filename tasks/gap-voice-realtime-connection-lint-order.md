---
id: gap-voice-realtime-connection-lint-order
title: P1 修掉 suite 常驻 lint 红：voice-realtime connection transport 的 import
  顺序/分组，让 quay-test-script 回到全绿
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：最近多轮 `verification-round.jsonl` 均为 1,066 pass / 1 fail，失败固定为 `server/shared/tests/quay-test-script.test.ts` 捕获的 lint warning——`voice-realtime-connection-transport.ts:12` import 顺序、`voice-realtime-transport-errors.ts:1` import 分组空行；来源是 voice-realtime connection 拆分后的 import 排列。无 open 任务认领这条修复；不是新机制，是 shared blocker。

范围：只修 import 顺序/空行，不改行为、不改导出、不改 split 结构。

## Plan
1. 在 `voice-realtime-connection-transport.ts` 按 lint 规则调整 import 顺序（相对 import 分组/字母序）。
2. 在 `voice-realtime-transport-errors.ts` 补 import 组之间的空行。
3. 运行 `npx oxlint` 两文件；运行 `server/shared/tests/quay-test-script.test.ts`；如 lint 阶段仍报别的 warning，按同一规则修到 0。
4. 跑受影响 voice-realtime 测试与 typecheck；不触碰行为。

## AC
- [ ] AC1 **lint 0 warning**：`npx oxlint server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts` 输出为空；贴命令与输出。
- [ ] AC2 **suite lint 全绿**：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` exit 0；贴 tests/pass/fail。
- [ ] AC3 **行为不变**：受影响 voice-realtime 测试全绿；`npm run typecheck` exit 0；贴读数。
- [ ] AC4 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-voice-realtime-connection-lint-order --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 两文件 lint 前后输出；(b) quay-test-script 的 tests/pass/fail；(c) voice-realtime 测试与 typecheck；(d) 完整 suite 轮的 fail 从 1→0（若环境可跑）；(e) anti-drift。

## Touches
- server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts
- server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts
- tasks/gap-voice-realtime-connection-lint-order.md