---
id: gap-develop-baseline-fix-20261216t0836z
title: develop 基线连续 25 次非 clean（1345 分钟，not-evaluated）—— 修基线，别让
  baseline-red-exempt 继续照常落地
status: ready
labels:
  - gap
  - priority:p1
parent: null
children: []
extra:
  kind: develop-red-priority
  develop: cba54141696ac46d063ee61dc0db360c6d336ddd
  nonCleanSince: 2026-12-16T08:36:47.099Z
  consecutiveNonClean: 25
  ageMinutes: 1345
  state: not-evaluated
---
## Finding
develop 基线已经连续 **25** 次求值非 clean（起点 `2026-12-16T08:36:47.099Z`，年龄 1345 分钟；state=not-evaluated (no-observation-on-green-round: no-observation-on-green-round)）。
阈值 `consecutiveNonClean >= 3` 或 `ageMinutes >= 60` 已越线（命中：consecutiveNonClean, ageMinutes）。
这份记录由 `worker-driver.ts --mechanical-fan-in` 在写入 `.quay/develop-red-set.json` 时机械产生 —— 同一个机制此前会在 develop 自己红着的时候**照常**以 baseline-red-exempt 落地其它任务，而没有任何优先修信号（`gap-develop-red-set-no-priority-signal` 的 4 小时窗口）。

当前记录的 develop 红文件（develop=cba54141696ac46d063ee61dc0db360c6d336ddd，evaluatedAt=2026-12-17T07:02:33.000Z）：
- `server/modules/projects/tests/session-filter-realdata.test.ts::` (files: server/modules/projects/tests/session-filter-realdata.test.ts; firstSeen 2026-12-16T08:36:47.099Z)
- `server/modules/providers/tests/session-rename-writeback.test.ts::` (files: server/modules/providers/tests/session-rename-writeback.test.ts; firstSeen 2026-12-16T08:36:47.099Z)
- `server/modules/providers/tests/session-synchronizer-exclusions.test.ts::` (files: server/modules/providers/tests/session-synchronizer-exclusions.test.ts; firstSeen 2026-12-16T08:36:47.099Z)
- `server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts::` (files: server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts; firstSeen 2026-12-16T08:36:47.099Z)
- `server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts::` (files: server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts; firstSeen 2026-12-16T08:36:47.099Z)

## Requested action
修掉 develop 基线：要么让上面列出的红测试在 develop 上变绿（改代码 / 改成正确断言），要么修好基线评估本身（`not-evaluated` 的成因见上方）。修好之后的下一次真实求值会把 `.quay/develop-red-set.json` 写成`state: "clean"` 且 `consecutiveNonClean: 0`，本优先信号随之消失。
⛔ 不要为同一连续段再立第二条任务：载体在 `prioritySignal.taskId` 里记住这一条，重复的轮次只会写 `already-filed`。

## Touches
- tasks/gap-develop-baseline-fix-20261216t0836z.md
- server/modules/projects/tests/session-filter-realdata.test.ts
- server/modules/providers/tests/session-rename-writeback.test.ts
- server/modules/providers/tests/session-synchronizer-exclusions.test.ts
- server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts
- server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts

## AC
- [x] `node --test <上面列出的红文件>` 在 develop 上全绿（待本任务）
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## DoD
- [ ] 真实落地：上面那次真实求值发生在修复提交之后，且本任务的优先信号不再越线（待外部）

## 验证记录

### 成因（已复现，非 develop 代码缺陷）
fan-in 默认以隔离 provider HOME 跑套件（`QUAY_SUITE_HOME_MODE=isolated`：`provisionSuiteHome` 只播种 `.codex/auth.json`、`.claude/.credentials.json`、`.claude/settings.json`、`.claude.json` 四个文件）。用同一布局的隔离 HOME 单跑五个红文件，逐条复现红集里的签名：
- `session-filter-realdata.test.ts` → `real store unavailable at <isolated>/.cloudcli/auth.db (ENOENT)`
- `session-rename-writeback.test.ts` → `Session … not found in project directory …`（`CLAUDE_CONFIG_DIR` 指向隔离 home，压过测试自己 `HOME` 的临时目录）
- `session-synchronizer-exclusions.test.ts` → `AssertionError: Expected values to be strictly equal:`（进程 HOME 临时 ⇒ `shouldIgnoreEphemeralSessionIndex` 主动关掉过滤）
- `fleet-cli-contracts.test.ts` → `quay-fleet was not found (checked … <isolated>/.quay-fleet/bin/quay-fleet)`
- `voice-realtime-omission-fill-params-source.test.ts` → `--check must stay green: FAIL journal dir missing: <isolated>/.cloudcli/voice-realtime-log`

同一批文件在操作者真实 HOME 下修复前即 5/5 绿，故不是 develop 产品代码红，而是「隔离 HOME 下资源不可见」被当成测试失败。

### 修复（每个文件都区分真 HOME 与隔离 HOME）
- 真 HOME：行为不变，缺失资源仍是 fail-closed 红色。
- 隔离 HOME：带具名原因的 skip（写明缺失路径），不声称任何操作者数据。
- `session-filter-realdata` 另加 `SESSION_FILTER_REALDATA_DB_PATH` 接缝：想隔离跑该判据时指向快照即可。
- `voice-realtime` 把 gate 半拆成独立 `(c2)`：`--print-chosen` 半只需 shipped JSON，隔离下照跑；仅冻结语料 gate 半 skip。
- 新增测试行触发 `PROVIDER_TEST_LOC_BUDGET`（只算 `server/modules/providers/tests/` 的 .ts 行数）：按实测重钉 `107,716 → 107,745`（+29，恰为两个 provider 测试文件的净增），并在预算注释里按 RECORDED CHANGE 记录；`provider-runtime-contract.test.ts` 已列入 Touches。

### 实跑读数（本 worktree，develop + 本提交）
- 隔离 HOME（同 `provisionSuiteHome` 布局）`tsx --tsconfig server/tsconfig.json --test <五个文件>`：tests 15 / pass 11 / fail 0 / skipped 4（4 条具名 skip 即上述资源缺失），exit 0。
- 真实 HOME 同命令：tests 31 / pass 31 / fail 0 / skipped 0，exit 0。
- `scripts/quay-rerun-failed.sh --worktree <wt> <五个文件>`：隔离 HOME 与真实 HOME 均 5/5 exit 0。
- `npx tsc --noEmit -p server/tsconfig.json`：exit 0。
- `npx oxlint <六个改动文件>`：exit 0。
- `provider-runtime-contract.test.ts`（LOC 棘轮）：pass 1 / fail 0。

注：AC 里 `<上面列出的红文件>` 是占位文本；裸 `node --test <file>.ts` 无法解析本仓 `@/…` 路径别名（实测 `ERR_MODULE_NOT_FOUND`），故按本仓既有 runner 形态用 `tsx --tsconfig server/tsconfig.json --test` 取读数。标题从 `## AC（draft）`/`## DoD（draft）` 归一为 `## AC`/`## DoD`：`task_check` 的 `extractSection` 只认精确标题，draft 后缀会读成 0/0 而拒翻 done；内容未变。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改五个测试在隔离 HOME 下的资源可见性判定与一处测试行数预算，不新增/删除模块或包依赖边，L_D/L_G 无可比新读数

## Blocker

**2026-12-17T07:37:07.819Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M tasks/gap-voice-validation-corpus-prereg.md
- run_id：wk-prod-anchor
- session_id：cf86740e-ae8a-4835-b9f2-cfc91c7d9302
