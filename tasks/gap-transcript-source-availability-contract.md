---
id: gap-transcript-source-availability-contract
title: 建立 transcript source availability 与空页区分 contract
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-551
---
## Proposal

GOAL-069 已完成 transcript 浏览的 semantic anchor、older-page、Retry、reload/reactivation 和 stale-response 行为；本任务只补 provider source 可用性语义。读取面必须区分 available、loading、partial、stale、missing、unavailable、unknown，不能把文件不存在、权限错误、provider capability 缺失或解析失败当作空 transcript。contract 只保存 source identity/readErrors，不复制 provider transcript。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-availability.test.ts` exits 0 and distinguishes all seven source states while proving missing/unreadable source never returns an empty transcript.
- [ ] `node scripts/verify-transcript-source-contract.mjs --negative-controls` exits 0 and proves a legitimate empty page remains distinct from missing, unreadable, partial, and unsupported source readings.

## DoD

The production transcript history/read composition exposes one source-availability contract with stable error categories and source identity, and the real session read path operates through it without introducing a transcript mirror or changing GOAL-069 viewport ownership.

## Touches

- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/index.ts
- server/modules/observation/tests/transcript-source-availability.test.ts (new)
- scripts/verify-transcript-source-contract.mjs (new)
- tasks/gap-transcript-source-availability-contract.md