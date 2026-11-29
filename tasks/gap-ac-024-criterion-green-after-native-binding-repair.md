---
id: gap-ac-024-criterion-green-after-native-binding-repair
title: AC-024 判据红系共享 better-sqlite3 原生绑定缺失（环境回归，非保证退化）：官方 gate 复核转绿 + 承重复核 + 成因溯源
status: needs-human
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-024
---
## Proposal

### 现象：判据红在原生绑定，不在编译语义

2026-11-26 13:15:48 CST 主检出执行了 `npm ci --ignore-scripts`，跳过 better-sqlite3 原生 addon 构建。随后 13:16:56 CST 的 goal-sweep 与 13:17:09 CST 的 goal-cli 复核对 AC-024 判据给出 `verdict=fail`，读数逐字为 `tests 2 / pass 0 / fail 2`；两个文件都在 `:1:1` 以 `'test failed'` **整文件**失败——这是导入链在文件求值阶段就崩，不是断言失败。13:18:45 CST 绑定二进制被放回（`node_modules/better-sqlite3/build/Release/better_sqlite3.node` 的 mtime），此后同一条判据命令在本轮实测两次均为 `tests 12 / pass 12 / fail 0`（约 3.2s）。

失败事件的 `treeSha=961243566c32d0a1feb1464b0ec2dd18b683334e` 正是 `343893b76` 的树；其后只有一个 `tasks:` 提交（`6f6bb07de`），不碰任何源码。⇒ **同一份判据代码在绑定在位时绿、缺件时红**：红的是共享依赖面，不是 AC-024 的保证。

### 为什么上一轮 done 没有守住

AC-024 的上一轮修复 `gap-ac-024-criterion-repoint-and-compile-allowlist-coverage`（done，`37f1fcf02`）仍在树里：12 条用例含两条 `fake variant` 负对照（省略 unset 移除的编译、lax `LaunchSpecGuards` 下的最终环境契约），判据指向两个活着的 providers 测试文件。它在断言层面没有任何退化；本轮红与代码无关，是环境缺件。

<!-- dedup-ref -->
同分钟被扫到的 AC-023 判据在 GateEvent 里记录的是逐字的绑定错误（`Could not locate the bindings file`）；在飞任务 `gap-better-sqlite3-binding-lost-after-ignore-scripts-install`（todo，`goal_ac: AC-023`）已登记该机制，并明确点名 model-launch-spec 为同批受害者，负责可复现修复与 preflight 点名。本任务与其**分开**：验收对象不同（AC-024 判据的官方复核与承重证据 vs. 环境修复工具与 preflight 接线），Touches 无交集（该任务改 `scripts/*` 与 docs，本任务只碰两个判据测试与自身）。

### 方案（最小切片，不改语义）

1. **官方复核**：在合并后的树上执行 `quay goal gate AC-024 --root /data/home/yale/work/claudecodeui`，记录 exit 与 verdict，要求 ledger 尾翻成 pass。这不是「改判据让它变绿」——判据文本与断言一字不动。
2. **承重复核**：确认两条 `fake variant` 负对照仍在 12 条通过用例里（逐条记录用例名），并确认 `LaunchSpecGuards` 仍有真实测试消费者——防止「全绿但负对照被删」的假绿。
3. **成因溯源（唯一的代码改动）**：在两个判据测试文件头各加一段注释，写明该失败签名——*两个文件同时以 `file:1:1 'test failed'` 整文件失败 ⇒ 先查 `better-sqlite3` 原生绑定，而不是编译语义*——并给出探针 `node -e "require('better-sqlite3')"` 与环境任务落地的修复入口名。注释不改变任何断言、import 或执行路径。
4. **回归**：`passthrough-parity.test.ts`（AC-001 黄金基准）与 `model-config-write-path.test.ts`（AC-023 写入路径）仍绿；`npm run typecheck`、`npm run lint` 退出 0。

**边界（不做）**：不改 AC-024 的 criterion 文本或断言；不改 `launch-spec.service.ts` / `model-launch-spec.service.ts` / 白名单集合；不重复环境任务的 `scripts/*` 修复（那是它自己的验收面）。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-launch-spec.test.ts server/modules/providers/tests/model-spawn-env.test.ts` 退出码 0，读数 `tests 12 / pass 12 / fail 0`（在合并后的分支上实测并记录）。
- [x] `quay goal gate AC-024 --root /data/home/yale/work/claudecodeui` 退出 0、verdict `pass`；记录 reason 与 GateEvent 时间戳，ledger 尾为 pass。
- [x] 上述 12 条通过用例的输出逐字包含两条负对照用例名：`fake variant: a compile that omits the unset removal is caught by the contract` 与 `fake variant: under a lax LaunchSpecGuards the final-env contract above goes red, so the seam is load-bearing`。
- [x] 两个测试文件头均含成因注释：`grep -c "better-sqlite3"` 每文件 ≥ 1，注释含 `ENV-MISSING native=better-sqlite3` 或修复入口名；且 `git diff` 中两个文件没有任何 `test(` 块或断言被改动。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/passthrough-parity.test.ts server/modules/providers/tests/model-config-write-path.test.ts` 退出码 0。
- [ ] `npm run typecheck` 与 `npm run lint` 退出码 0（本轮 lint exit 0；typecheck exit 2，红在 shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64) 的 @falcon/sensevoice/node-production 未声明/未安装，归 gap-ac332；本任务 delta 零新增 tsc 诊断）（待外部）

## DoD

真实落地判据：不是「判据今天碰巧绿了」。要求 (a) AC-024 的官方 gate 在同一条命令上复核为 pass，ledger 尾从 fail 翻成 pass；(b) 判据的承重性由两条仍在运行的 `fake variant` 负对照证明，而不是由「文件全绿」自证；(c) 本轮环境红的签名（两文件同时 `:1:1 'test failed'`）在判据文件头有可操作的溯源指引，下一次同签名红能在一步内归因到原生绑定、而不是被误记成编译保证退化；(d) AC-001 / AC-023 回归、typecheck、lint 全绿。

L_D 该轴仍暗，理由：本段是判据复核与环境归因，不新增领域能力。
L_G 该轴仍暗，理由：同上。

## Touches

- server/modules/providers/tests/model-launch-spec.test.ts
- server/modules/providers/tests/model-spawn-env.test.ts
- tasks/gap-ac-024-criterion-green-after-native-binding-repair.md

## 完成记录

2026-11-29 第一轮执行（worktree `gap-ac-024-criterion-green-after-native-binding-repair`，分支 `task/gap-ac-024-criterion-green-after-native-binding-repair`，基线 develop `3254f059f`）：

- AC1 判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-launch-spec.test.ts server/modules/providers/tests/model-spawn-env.test.ts` → EXIT=0，`tests 12 / pass 12 / fail 0`（~4.5s）。
- AC2 官方复核：`quay goal gate AC-024 --root /data/home/yale/work/claudecodeui` → EXIT=0、verdict `pass`、reason `acceptance passed (exit 0)`；GateEvent timestamp `2026-11-29T11:01:54.818Z`（id `7b01f74d-bc0d-427c-b048-1afc4427b8d4`）；`.quay/gate-events.jsonl` 中 AC-024 尾事件即该 pass。
- AC3 承重：12 条通过输出逐字含 `fake variant: a compile that omits the unset removal is caught by the contract` 与 `fake variant: under a lax LaunchSpecGuards the final-env contract above goes red, so the seam is load-bearing`；`LaunchSpecGuards` 仍被 `model-launch-spec.service.ts` 的 `DEFAULT_GUARDS` 生产消费（`guards: LaunchSpecGuards = DEFAULT_GUARDS`）。
- AC4 溯源注释：两文件头各有 `ENV-MISSING native=better-sqlite3` 注记（`grep -c better-sqlite3` 各 5）；`git diff` 两文件各 +13 行，全部为注释，无 `test(` 块或断言改动。
- AC5 回归：`passthrough-parity.test.ts` + `model-config-write-path.test.ts` → EXIT=0，`tests 9 / pass 9 / fail 0`。
- AC6：`npm run lint` EXIT=0。`npm run typecheck` EXIT=2，红点恰为 develop 既存的 `shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production'`（属在飞 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`）。

2026-11-29 第二轮复验（同一 worktree，已 merge develop `99b1ba8d9`；本次改判为 needs-human）：

- 本任务的前提成立：`node -e "require('better-sqlite3')"` → OK；`node_modules/better-sqlite3/build/Release/better_sqlite3.node` 在位。AC-024 的红确已随该绑定修复消失。
- AC1 复跑：`tests 12 / pass 12 / fail 0`，EXIT=0（3 条 fake variant 全在输出）。
- AC5 复跑：`tests 9 / pass 9 / fail 0`，EXIT=0。
- AC4：`grep -c better-sqlite3` 两文件各 5；`git diff develop..HEAD` 仍只有两文件各 +13 行注释。
- AC2：AC-024 在 `.quay/gate-events.jsonl` 的最新事件仍为 `verdict=pass`（id `7b01f74d-bc0d-427c-b048-1afc4427b8d4` @ `2026-11-29T11:01:54.818Z`）。
- AC6：lint EXIT=0（仅 warning）；`npx tsc -p server/tsconfig.json` EXIT=2，仅 `@falcon/sensevoice/node-production` 两条 TS2307。

## Blocker

**2026-11-29 — parked needs-human：suite 红为 develop 全局环境红，且不在本任务 Touches；执行侧不可满足**

上两轮（含本轮）exited-not-landed 的真因不是本任务 delta 的退化，而是 develop 自身的两条环境红。本轮复验读数：

1. **阻断 A — `webrtcvad` 原生 addon 缺件（当前无任务认领）**：`node -e "require('webrtcvad')"` → `Could not locate the bindings file`；`node_modules/webrtcvad/build/` 不存在（包目录在，原生二进制不在；`optional-deps-preflight` 只查包目录故仍 PASS）。后果：`server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts` 本轮单跑 `tests 10 / pass 6 / fail 4`，4 条均因 `optional dependency webrtcvad could not be loaded`；`voice-realtime-uplink-vad-arm-point.test.ts` 同因红（`available` vs `bypassed`）。两文件与 develop 逐字节相同（`git diff --stat develop..HEAD -- <f>` 为空）。`gap-better-sqlite3-binding-lost-after-ignore-scripts-install`（在飞）只覆盖 better-sqlite3 与 `scripts/*`，不覆盖 webrtcvad。

2. **阻断 B — typecheck 红（归 ready 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`）**：`npx tsc -p server/tsconfig.json` EXIT=2，`shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64): TS2307 Cannot find module '@falcon/sensevoice/node-production'`；`require.resolve('@falcon/sensevoice/node-production')` → MODULE_NOT_FOUND。该 import 自 develop `124914255` 起就在树里，且 `@falcon/sensevoice` 未在 package.json 声明、未安装。

3. **baseline A/B 的 `changed` 是已知空签名工件（确定性，重退无用）**：全量 suite 日志里 `__PERFILE__` 的断言不在向后 8 行窗口内 ⇒ 空签名 `file\0`；基线单文件复跑里断言紧邻标记行 ⇒ 非空签名。`compareFailureSignatures` 因此把两个 voice 文件判 `changed`。`provider-models.service.test.ts`（Codex 账号目录前进，curated 8 vs 线上 10）文本不含 AssertionError，两边都取空签名 ⇒ 恰好 exempt。参见 `~/.claude/shared-lessons/baseline-a-b-changed-assertion-can-be-an-empty-marker-artifact.md`。

4. **typecheck 签名恒为 `added`（结构性）**：fan-in 的 baseline 等价只重跑「失败测试文件 ∪ 已记录 develop 红文件」的测试命令，不跑 typecheck；故只要 develop 上 typecheck 红，任何任务的 task 侧都多出 `typecheck` 签名 ⇒ HARD RED。⇒ 在 gap-ac332 落地前，任何任务都无法用 suite 门落地。

**收口路径（均在本任务 Touches 之外）**：
- (1) 修复共享 `node_modules` 的 `webrtcvad` 原生 addon（例如 `npm rebuild webrtcvad`；安装正确方式是 `npm install`/`npm ci`，不要 `--ignore-scripts`）。当前**无 ready/todo 任务认领**，建议由「共享依赖面」任务承担并加 preflight 的原生可加载检查。
- (2) `gap-ac332` 落地 `@falcon/sensevoice` 的类型声明/惰性导入，使 `npm run typecheck` exit 0。
- (3) 两者落地后：重跑 `quay goal gate AC-024`（ledger 尾当前为 pass）并把本任务重新 promote；届时 AC6 可勾，suite 预期全绿。⛔ 不得为换签名/绕红而重退本任务；本任务 delta（两文件各 +13 行注释）与 develop 无代码差异。

**历史**：上一轮 exited-not-landed 记录为 `step=suite: ... voice-realtime-uplink-vad.test.ts ... [baseline A/B: HARD RED (changed-assertion) ... added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]`（run_id `wk-prod-anchor`，session `6e79c589-82b8-43dc-b9b6-da4a1f51c312`）。
