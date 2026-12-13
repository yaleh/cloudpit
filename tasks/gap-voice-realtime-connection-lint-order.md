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

**2026-12-13 第二轮（merge develop 后）**：原两条 voice-realtime warning 已修掉，但 develop 在同日 14:37（`9b3805999` provider settings seam）与 15:56（`e1bca1e28` React-free owners）两次落地后，`npm run lint` 出现两处 **error** 级红（warning 不会让 oxlint 失败，error 才会）：
- `server/modules/settings/tests/codebuddy-models-json.test.ts:56,57` `boundaries(dependencies)`：settings 测试直接深 import providers 模块内部路径，须走 `server/modules/providers/index.ts` barrel；
- `src/modules/chat-session/hooks/sessionStore.ts` 21 条 `react-hooks(rules-of-hooks)`：React-free 工厂里保留了名为 `useCallback`/`useMemo` 的本地恒等 shim，规则按**名字**判定。
本任务的目标是「让 suite 常驻 lint 红归零」，fan-in 的 lint stage 是一整条命令（full `npm run lint`），因此这两处必须在本任务内清掉；两者都是行为零增量的机械修复（shim 改名、测试 import 走 barrel）。

## Plan
1. 在 `voice-realtime-connection-transport.ts` 按 lint 规则调整 import 顺序（相对 import 分组/字母序）。
2. 在 `voice-realtime-transport-errors.ts` 补 import 组之间的空行。
3. 运行 `npx oxlint` 两文件；运行 `server/shared/tests/quay-test-script.test.ts`；如 lint 阶段仍报别的 warning/error，按同一规则修到 0。
4. 跑受影响 voice-realtime 测试与 typecheck；不触碰行为。
5. **第二轮**：`sessionStore.ts` 的两个本地 shim 改名为 `stable`/`memo`（1:1 行数，恒等语义不变）；`codebuddy-models-json.test.ts` 改从 `@/modules/providers/index.js` barrel 取同一实现，barrel 补三条导出；transport.ts 删掉一个多余空行把 oversize 读数压回 998 基线。

## AC
- [x] AC1 **lint 0 warning**：`npx oxlint server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts` 输出为空；贴命令与输出。
  - before: `transport.ts:11:1`, `transport.ts:12:1`, `transport.ts:17:1` `importx(order): There should be at least one empty line between import groups`; `transport.ts:12:1` `importx(order): \`./voice-realtime-transport-errors.js\` import should occur after import of \`../core/voice-realtime-upstream-pool.js\``; `transport-errors.ts:1:1` `There should be at least one empty line between import groups`.
  - after: 同一命令打印为空，`exit=0`（2026-12-13 第二轮复跑：无输出，`rc=0`）。
- [x] AC2 **suite lint 全绿**：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` exit 0；并贴 full `npm run lint` 的退出码与 error 计数。
  - `tests 20 / pass 20 / fail 0 / cancelled 0 / skipped 0`, exit 0 (duration_ms 109662)。
  - full `npm run lint`（`oxlint src/ server/ scripts/ shared/`）：`rc=0`，`warning=687`，`error=0`（grep ` error ` 无命中）。
- [x] AC3 **行为不变**：受影响测试全绿；`npm run typecheck` exit 0；贴读数。
  - 直接 import 两 voice 文件的 5 个测试 + `server/shared/tests/server-import-cycle-budget.test.ts`：`tests 107 / pass 107 / fail 0 / skipped 0`, exit 0。
  - `src/modules/chat-session/tests/sessionStore.test.ts` + `chatSessionController.test.ts`（vitest）：`2 files / 4 tests passed`。
  - `server/modules/settings/tests/codebuddy-models-json.test.ts`：`tests 7 / pass 7 / fail 0`。
  - 环境说明：宿主 shell 的 `VOICE_REALTIME_SETTINGS_PATH`（用户级 1500 ms 配置）会让未钉 silence 窗口的 seam AC2 腿读 87≠52；在 `env -u VOICE_REALTIME_SETTINGS_PATH -u VOICE_REALTIME_TURN_DETECTION_SILENCE_MS -u VOICE_REALTIME_TURN_DETECTION` 下 107/107 全绿。该红是环境泄漏、与本次改动无关。
  - `npm run typecheck`（tsc x3：root + server + scripts）`rc=0`，无输出错误。
- [x] AC4 **anti-drift**：`git diff --name-only develop...HEAD` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-voice-realtime-connection-lint-order --merge-target develop` → `ANTI-DRIFT OK`。
  - 改动面 = `voice-realtime-connection-transport.ts`、`voice-realtime-transport-errors.ts`、`src/modules/chat-session/hooks/sessionStore.ts`、`server/modules/providers/index.ts`、`server/modules/settings/tests/codebuddy-models-json.test.ts`（+ 本任务文件）。
  - scoped 自测：`bash scripts/test.sh --for-task gap-voice-realtime-connection-lint-order`（Touches 现含 `*.test.*`，故走 codebuddy 测试，`pass 7 / fail 0`；`suite-scope-check: PASS`）。
- [x] AC5 **develop 侧两处 lint error 归零**：`npx oxlint src/modules/chat-session/hooks/sessionStore.ts server/modules/providers/index.ts server/modules/settings/tests/codebuddy-models-json.test.ts` 无 error（sessionStore 仅剩 develop 既有的 1 条 `no-unused-vars` warning，`rc=0`）；`architecture-ratchet.test.ts` `tests 6 / pass 6`（transport 998=基线，不再 999）。
  - sessionStore：两个本地恒等 shim 更名 `stable`/`memo`，21 个调用点 1:1 改调，文件行数保持 2341（oversize 基线不动）。
  - codebuddy 测试：改从 `@/modules/providers/index.js` 取 `createCodebuddyModelsSource` / `createCodebuddyModelsSurface` / `CodebuddyModelsSource`；barrel 新增这三条导出（附与 agy/dsh 同款理由注释）。

## DoD
贴出：(a) 两文件 lint 前后输出；(b) quay-test-script 的 tests/pass/fail 与 full `npm run lint` 的退出码；(c) voice-realtime / chat-session / codebuddy 测试与 typecheck；(d) 完整 suite 轮的 fail 从 1→0（由 worker-driver fan-in 执行，本 worker 不跑 suite）；(e) anti-drift。

- (a) 见 AC1：before 4 条 `importx(order)` warning，after 空输出 rc=0。
- (b) 见 AC2：20 tests / 20 pass / 0 fail, exit 0；full lint `rc=0`, `error=0`。
- (c) 见 AC3：107/107、4/4、7/7；typecheck rc=0。
- (d) 完整 suite 轮由 worker-driver fan-in 执行；lint stage 的 `npm run lint` 已在本树 `rc=0`，ratchet 的 998→999 上调已压回 998。
- (e) 见 AC4：ANTI-DRIFT OK。

## Touches
- server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts
- server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts
- src/modules/chat-session/hooks/sessionStore.ts
- server/modules/providers/index.ts
- server/modules/settings/tests/codebuddy-models-json.test.ts
- tasks/gap-voice-realtime-connection-lint-order.md

## ADR-007 dark axis
该轴仍暗,理由:本任务只做 import 分组/空行、本地恒等 shim 改名与测试 import 改走既有 providers barrel——模块依赖方向不变（barrel 是 boundaries lint 已规定的跨模块入口，codebuddy 切片原本就经 codebuddy.provider.ts 可达），import 图不新增方向性边，不产生架构读数。

## Blocker

**2026-12-13T08:42:20.312Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts 998→999 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：087af014-2f6e-47d0-87ac-9066f2dcb77f
- 第二轮处置：merge develop 后 998→999 的相对基线已变化（develop 该文件 997 行），删一个多余空行后实测 lineCount=998，与基线相等；lint 的两个 error 源（develop 14:37/15:56 两次落地）已按 AC5 清掉。
