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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-availability.test.ts` exits 0 and distinguishes all seven source states while proving missing/unreadable source never returns an empty transcript.
- [x] `node scripts/verify-transcript-source-contract.mjs --negative-controls` exits 0 and proves a legitimate empty page remains distinct from missing, unreadable, partial, and unsupported source readings.

## DoD

The production transcript history/read composition exposes one source-availability contract with stable error categories and source identity, and the real session read path operates through it without introducing a transcript mirror or changing GOAL-069 viewport ownership.

## Touches

- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/index.ts
- server/modules/providers/services/sessions/transcript-source-availability.ts (new)
- server/modules/observation/tests/transcript-source-availability.test.ts (new)
- scripts/verify-transcript-source-contract.mjs (new)
- tasks/gap-transcript-source-availability-contract.md

## Evidence

- 契约叶子 `server/modules/providers/services/sessions/transcript-source-availability.ts`（259 行，≤260 新文件上限）只保存 source identity + readErrors，不复制 transcript；七态 available/loading/partial/stale/missing/unavailable/unknown 为闭集，`emptyIsAuthoritative` 仅在「available 且真实读到 0 行」时为真。
- 组合点 `server/modules/providers/services/sessions/index.ts` 包装 `sessionsService.fetchHistory`，在真实读取结果上附加 `sourceAvailability`；`sessions.service.ts` 与 `session-conversations-search.service.ts` 均未增长（architecture-ratchet lineBudget/oversize pin 1555/917 保持），未引入 transcript mirror，未改 GOAL-069 viewport ownership。
- AC1 读数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-availability.test.ts` → tests 6 / pass 6 / fail 0，exit 0。真实读取路径对缺失源给出 `state=missing, emptyIsAuthoritative=false, readErrors=[transcript-missing]`，对真实零字节 transcript 给出 `state=available, emptyIsAuthoritative=true`；不可读源给出 `state=unavailable, readErrors=[transcript-unreadable]`。
- AC2 读数：`node scripts/verify-transcript-source-contract.mjs --negative-controls` → 25/25 checks passed，exit 0；负控矩阵证明 legitimate empty（`available:`）与 missing/unreadable/partial/unsupported 的 (state,errorCategories) 签名两两不同。
- `npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx oxlint` 对 4 个改动文件 exit 0。
该轴仍暗,理由:本任务为 transcript source 可用性契约，未产生 L_D/L_G 架构读数
