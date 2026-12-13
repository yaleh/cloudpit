---
id: gap-archguard-duplication-and-file-size-ratchet
title: P2 重复与文件大小棘轮：把 server duplicateGroups=4 / src=0 纳入现有五维架构棘轮，只降不升
status: superseded
labels:
  - gap
  - P2
parent: null
children: []
extra:
  schema: execution
---
## Proposal

The repo already has `server/shared/tests/architecture-ratchet.test.ts` covering five structural dimensions: `oversizeFiles` (>800 lines), `moduleMutableState`, `hookStateHeavy`, `providerNameBranches`, and `smallHelperCopies`. It deliberately **prints** archguard duplicate `totalGroups` but asserts nothing because `.archguard/` is not available in a task worktree.

Archguard fresh server scope currently reports **4 duplicate groups**, all in provider adapters; src reports 0. The ratchet must gain a duplicate-group dimension (and keep the existing file-size dimension) so that a refactor cannot trade duplicate removal for a new copy, and so the four known groups cannot silently grow.

**Non-goals**: do not change the 800-line or other existing thresholds; do not make the ratchet depend on a mutable `.archguard/` cache as source of truth; do not remove the existing five dimensions; no production code refactor in this task (P0 task owns the duplicate deletion).

## Plan

1. Extend the ratchet reading with a duplicate-group count per scope, sourced from a committed, deterministic snapshot (not a live mutable cache).
2. Add baseline fields for `duplicateGroups` (server=4, src=0, shared=0) with a note explaining the source and date.
3. Make `compare()` red when the measured duplicate count rises above baseline; allow it to fall and print a “baseline can be lowered” hint.
4. Add false-form tests: baseline 4 + measured 5 → red; measured 0 → green with lowering hint; missing snapshot → explicit skip/error, not silent 0.
5. Keep `oversizeFiles` behavior and existing five dimensions unchanged; run the ratchet test.
6. Record anti-drift and baseline regeneration command.

## AC

- [ ] AC1 **重复维度接入棘轮**：ratchet baseline 增加 `duplicateGroups`（server=4、src=0、shared=0），并在测试注释/任务中写明 archguard 来源、生成日期与 scope；贴 baseline JSON 与读取代码。
- [ ] AC2 **只降不升**：measured duplicate groups > baseline → 测试红，并打印 scope/组数；measured < baseline → 绿并打印“可下调基线”；贴正臂与假红（false-form）读数。
- [ ] AC3 **文件大小维度保留**：`oversizeFiles` 仍以 800 行为基线外阈值；现有 `architecture-ratchet.test.ts` 的五个既有维度全部保持绿；贴 tests/pass/fail。
- [ ] AC4 **快照可复现**：重复计数来自 committed deterministic snapshot/命令，不依赖可变 `.archguard/` 缓存；缺失快照时明确失败/跳过，不得静默当作 0；贴生成命令与两次运行结果。
- [ ] AC5 **无新增环**：本次只改测试/基线；src/server/shared package/file cycle 检测 `cycles=[]`、`maxScc=1`；贴读数。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-archguard-duplication-and-file-size-ratchet --merge-target develop` → `ANTI-DRIFT OK`；未改既有阈值。

## DoD

真实把重复组纳入架构棘轮：

(a) baseline 的 `duplicateGroups` 与来源说明；
(b) 比较逻辑、正臂/负臂/false-form 读数；
(c) 既有五维 ratchet 的 tests/pass/fail；
(d) 快照生成命令、两次运行与缺失快照失败路径；
(e) cycle 检测 `cycles=[]` / `maxScc=1`；
(f) anti-drift 与阈值未改；
(g) 若无法稳定读取重复组，记录原因与 follow-up，不得把缺失当作 0。

## Touches

- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/fixtures/architecture-ratchet-duplicates.json (new)
- tasks/gap-archguard-duplication-and-file-size-ratchet.md

## Superseded
2026-12-13：为解除 P0 `gap-architecture-ratchet-instrument-repair` 被未开工 P2 阻塞的问题，本任务的 `duplicateGroups` 维度已折叠进 `gap-architecture-ratchet-instrument-repair` 同批落地。本任务不再执行；其 AC 不勾选，基线字段与快照要求由 instrument repair 的 AC7 承接。

口径更新：折叠后的 duplicateGroups 以 instrument repair AC7 为准；默认 6/50 口径当前为 server=0、src=0、shared=0（旧文中的 server=4 是拆分前读数）。