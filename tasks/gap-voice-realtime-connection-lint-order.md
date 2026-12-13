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
- [x] AC1 **lint 0 warning**：`npx oxlint server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts` 输出为空；贴命令与输出。
  - before: `transport.ts:11:1`, `transport.ts:12:1`, `transport.ts:17:1` `importx(order): There should be at least one empty line between import groups`; `transport.ts:12:1` `importx(order): \`./voice-realtime-transport-errors.js\` import should occur after import of \`../core/voice-realtime-upstream-pool.js\``; `transport-errors.ts:1:1` `There should be at least one empty line between import groups`.
  - after: same command prints nothing, `oxlint exit=0`（命令与输出即上方空输出）。
- [x] AC2 **suite lint 全绿**：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` exit 0；贴 tests/pass/fail。
  - `tests 20 / pass 20 / fail 0 / cancelled 0 / skipped 0`, exit 0 (duration_ms 109568)。
- [x] AC3 **行为不变**：受影响 voice-realtime 测试全绿；`npm run typecheck` exit 0；贴读数。
  - 直接 import 两文件的 5 个测试文件（segmented-protocol / silence-tail-deprecated / unforwarded-disposition / uplink-vad-arm-point / uplink-vad-seam）：`tests 91 / pass 91 / fail 0 / skipped 0`, exit 0。
  - 环境说明：宿主 shell 的 `VOICE_REALTIME_SETTINGS_PATH`（用户级 1500 ms 配置）会让未钉 silence 窗口的 seam AC2 腿读 87≠52；在 `env -u VOICE_REALTIME_SETTINGS_PATH -u VOICE_REALTIME_TURN_DETECTION_SILENCE_MS -u VOICE_REALTIME_TURN_DETECTION` 下该整文件 34/34 全绿。同一条腿在 stash 掉本任务改动的 pristine develop 内容上读数完全相同（87≠52），即该红是环境泄漏、与本次 import 调整无关；本改动零行为增量。
  - `npm run typecheck`（tsc x3：root + server + scripts）exit 0，无输出错误。
- [x] AC4 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-voice-realtime-connection-lint-order --merge-target develop` → `ANTI-DRIFT OK`。
  - `git diff --name-only develop...HEAD` = 仅 `server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts`、`server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts`。
  - `ANTI-DRIFT OK: task gap-voice-realtime-connection-lint-order — 2 actual file(s), all within declared Touches (3 glob(s))`, exit 0。

## DoD
贴出：(a) 两文件 lint 前后输出；(b) quay-test-script 的 tests/pass/fail；(c) voice-realtime 测试与 typecheck；(d) 完整 suite 轮的 fail 从 1→0（若环境可跑）；(e) anti-drift。

- (a) 见 AC1：before 4 条 `importx(order)` warning，after 空输出 exit 0。
- (b) 见 AC2：20 tests / 20 pass / 0 fail, exit 0。
- (c) 见 AC3：91 tests / 91 pass / 0 fail；typecheck exit 0。
- (d) 完整 suite 轮由 worker-driver fan-in 执行（本 worker 会话不跑 suite）；AC2 已证明原先唯一的 lint 红消失。
- (e) 见 AC4：ANTI-DRIFT OK。

## Touches
- server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts
- server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts
- tasks/gap-voice-realtime-connection-lint-order.md

## ADR-007 dark axis
该轴仍暗,理由:本任务只调整 import 分组与组间空行，import 图、模块边界与依赖方向均未变化，不产生架构读数。

## Blocker

**2026-12-13T08:42:20.312Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts 998→999 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：087af014-2f6e-47d0-87ac-9066f2dcb77f
