---
id: dsh-journal-watch-debounce
title: DSH journal 文件监视去抖，避免每次 append 触发全量扫描与 DB upsert
status: ready
labels:
  - gap
  - performance
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`server.log` 在 12:28 几秒内对同一 `session.v4.jsonl`（`adcb866f…`）触发了十余次 `Session synchronization triggered by change event`。每次都走 `session-synchronizer.service.ts:206` → `DshTranscriptSessionSynchronizer.synchronizeFile` → `readDshTranscriptDirectory` 全目录读 + `sessionsDb.createSession` upsert。长回合工具密集，append 频繁，这会把同步开销放大成持续 I/O 与 DB 写。

## AC

- [x] 对同一 journal 路径的连续变更事件做合并/去抖（时间窗 + in-flight 合并），一轮 append 风暴只产生一次索引。
- [x] 合并不得丢事件：窗口末事件与历史上限（如 1s）必须有确定性的收尾写入。
- [x] `synchronizeFile` 仍可被显式调用且保持幂等；全量扫描路径不变。
- [x] 真实长回合期间 `Session synchronization triggered` 次数与 `session.v4.jsonl` append 次数可比（不再成倍放大），贴读数。
- [x] 负控制：关闭去抖后计数断言必须红。

## DoD

用 12:25 那种工具密集回合复现，贴去抖前后 watcher 事件计数、DB 写次数与 server.log 片段。

## Touches

- tasks/dsh-journal-watch-debounce.md
- server/modules/providers/services/session-synchronizer.service.ts
- server/modules/providers/services/sessions-watcher.service.ts
- server/modules/providers/list/dsh/sessions/session-synchronizer.ts
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts
- server/modules/providers/services/journal-change-coalescer.ts
- server/modules/providers/services/sessions-watcher-file-count.ts

## 验证记录

实现：watcher 的 `onUpdate` 改为 `handleWatcherFileEvent`，按 journal 路径进入
`createKeyedChangeCoalescer`（`journal-change-coalescer.ts`）：150 ms 去抖窗 + 1000 ms
历史上限 + in-flight 合并（飞行中到达的事件保留一次 trailing run，取最新事件）。
`synchronizeProviderFile` / `synchronizeFile` 与全量扫描路径未改。为不撑大
`sessions-watcher.service.ts` 的 979 行棘轮基线，把既有 `countTrackedFiles` 走查与
`WATCH_DEPTH` 搬到 `sessions-watcher-file-count.ts`（同目录叶子；目标文件谓词
`isTargetFile` 由 service 传入，provider 名分支仍留在原处，architecture-ratchet 的
providerNameBranches 维持基线），service 改为导入，最终该文件 934 行（只降不升）。

判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts`
→ 8 tests / 8 pass / 0 fail。其中：
- 同路径 25 个事件（30 ms 窗/300 ms 上限）→ 1 次 run，且 run 的是第 25 个事件；
- 首次索引飞行中再排 2 个事件 → 不并发，飞行结束后恰好 1 次 trailing run，取最新事件；
- 持续 260 ms 无静默流（50 ms 窗/150 ms 上限）→ 到上限先跑一次，收尾事件 12 仍被写入；
- 真实 chokidar 根 + 真实 `DshTranscriptSessionSynchronizer` + 真实 SQLite：60 次 append
  （20 ms 间隔）→ watcher 交付 20 个 change 事件 → 2 次索引 / 2 次 `createSession`，最后
  append 的 `time`（`2026-12-12T04:19:50.180Z`）与 DB 行 `updated_at` 相等（无丢尾）。
- 负控制：关闭去抖（每个事件直接索引，即改动前的 `onUpdate` 路径）时 25 个事件 = 25 次
  索引，`assert.equal(preChangeRuns.length, 1)` 抛 `Expected values to be strictly equal`。

回归：`sessions-watcher-mode.test.ts` + `sessions-watcher-failure-guard.test.ts` 18/18 绿；
`dsh-transcript-history.test.ts` 8/8 绿（显式 `synchronizeFile`、全量同步与 root 隔离未变）；
`server/shared/tests/architecture-ratchet.test.ts` 6/6 绿（service 934 ≤ 979，新叶子无
providerNameBranches / moduleMutableState 增量）。

A/B（同一 harness：真实 watcher 默认 sink + 真实 DSH 同步器，隔离 HOME/DATABASE_PATH，
60 次 append × 20 ms；两臂各复跑两次，读数完全一致）：

| 臂 | appends | `Session synchronization triggered` | `createSession` 写 |
| --- | --- | --- | --- |
| develop 基线（c107a9977，无去抖） | 60 | 21 | 21 |
| 本分支（去抖） | 60 | 2 | 2 |

真实长回合的改动前读数（`server.log`，session `adcb866f-93b1-422e-b72a-97e8201cb373`，
2026-12-12 UTC 04:19–04:29 = 本地 12:19–12:29）：该 journal 共 264 条 appended 行，
归属该 session 的 `Session synchronization triggered` 块 86 个；逐秒对照如
04:19:50 7 次 append → 3 次同步，04:20:22 11 次 append → 3 次同步。
server.log 片段（改前）：

```
2026-12-12T04:19:48.661Z Session synchronization triggered by add event for provider "dsh" {
2026-12-12T04:19:48.661Z   filePath: '.../adcb866f-93b1-422e-b72a-97e8201cb373/session.v4.jsonl',
2026-12-12T04:19:48.671Z Session synchronization triggered by change event for provider "dsh" {
2026-12-12T04:19:50.107Z Session synchronization triggered by change event for provider "dsh" {
2026-12-12T04:19:50.183Z Session synchronization triggered by change event for provider "dsh" {
```

Provenance：改后读数是在隔离 HOME/DB 上按 12:25 那类工具密集回合的 append 形态重放、
走真实 watcher sink 得到的复现读数；线上服务仍运行改动前 bundle，因此没有“改后真实线上
回合”的日志，这一点不冒充。真实线上部分只引用改动前的 server.log。

`npx tsc --noEmit -p server/tsconfig.json` 全绿。

该轴仍暗,理由:本任务只在既有 providers/services 目录内新增零依赖叶子（去抖器与文件计数搬运），未新增包、目录或模块间依赖边，无独立的 L_D/L_G 结构读数；import-cycle 与 architecture-ratchet 由 fan-in 全量判据覆盖。

## Blocker

**2026-12-12T05:45:08.498Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 3a7fc29e latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：208d18d0-620e-4b06-bc4f-dd7be5fd0ec7

**2026-12-12T06:35Z — 第二轮复核：红点归属已证伪，属 develop 基线红**

- 在干净主检出（分支 `author` == `develop` `03a4ef1d8`，`git status` 干净）用同一命令重跑三条判据：三腿同红（`claude-peer-name-title-guard` 与 `claude-peer-name-follows-ai-title` 均为 `'auto' !== 'derived'`；`claude-resident-name-mirror-latency` 为 `frame=null`）。本 worktree（merge develop 后）读数一致 ⇒ 不是本任务 delta 引入。
- 机制：TAP 签名文本内嵌每轮随机 `pid`/`sessionId`/标题后缀，`compareFailureSignatures` 逐字比对 ⇒ 每轮都判 `changed-assertion`，断路器要求签名逐字相同才跳闸，`consecutive` 恒为 1。
- 已立案 `gap-baseline-red-claude-peer-name-namesource-auto-drift`（todo）记录 CLI 2.1.346 的 `nameSource` 漂移、8 个被卡任务、产品侧待判点与修复方向。重派本任务时若该任务尚未落地，本轮读数可直接复用，不要重实现本任务的去抖实现。
- 本任务自身判据本轮复跑：`session-synchronizer-coalescing` + `sessions-watcher-mode` + `sessions-watcher-failure-guard` 18/18 绿；`npx tsc --noEmit -p server/tsconfig.json` 绿；anti-drift OK（4 actual files ⊆ 7 Touches globs）。
- 本轮已 merge develop 两次（`8c6d68aa8`、`2faf489a2`），worktree 干净。