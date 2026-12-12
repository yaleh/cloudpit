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

- [ ] 对同一 journal 路径的连续变更事件做合并/去抖（时间窗 + in-flight 合并），一轮 append 风暴只产生一次索引。
- [ ] 合并不得丢事件：窗口末事件与历史上限（如 1s）必须有确定性的收尾写入。
- [ ] `synchronizeFile` 仍可被显式调用且保持幂等；全量扫描路径不变。
- [ ] 真实长回合期间 `Session synchronization triggered` 次数与 `session.v4.jsonl` append 次数可比（不再成倍放大），贴读数。
- [ ] 负控制：关闭去抖后计数断言必须红。

## DoD

用 12:25 那种工具密集回合复现，贴去抖前后 watcher 事件计数、DB 写次数与 server.log 片段。

## Touches

- tasks/dsh-journal-watch-debounce.md
- server/modules/providers/services/session-synchronizer.service.ts
- server/modules/providers/services/sessions-watcher.service.ts
- server/modules/providers/list/dsh/sessions/session-synchronizer.ts
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts
