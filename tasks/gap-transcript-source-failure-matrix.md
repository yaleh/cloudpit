---
id: gap-transcript-source-failure-matrix
title: 验证 transcript source 缺失、损坏、变更与恢复故障矩阵
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-transcript-source-availability-contract
goal_ac: AC-552
---
## Proposal

在 source availability contract 落地后，建立 provider-owned transcript 的受控 failure matrix。测试 deleted、temporarily unreadable、modified-during-page、malformed JSONL line、provider session remap、server restart 和 source reappear；可读行保持 bounded/attributable，stale response 丢弃，显式 Retry 只能开启新 request chain 且不重复行。此任务不建立 transcript mirror，不扩大 page size，不改 GOAL-069 的 viewport writer。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-failure-matrix.test.ts` exits 0 and records all seven injected source failures with the expected availability state, readErrors, bounded rows, and retry result.
- [ ] `node scripts/verify-transcript-source-failure-evidence.mjs --check` exits 0 and proves no failure leg returns a successful empty transcript, no stale response mutates the active page, and source reappearance requires explicit retry without duplicate message ids.

## DoD

A deterministic harness drives the real history/read composition and leaves a failure-matrix report that can distinguish source loss from a legitimate empty page; the actual reader preserves readable evidence and explicit failure state without persisting provider transcript content.

## Touches

- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/index.ts
- server/modules/providers/services/sessions/transcript-source-read.ts (new)
- server/modules/providers/services/runtime/session-history-cache.service.ts
- server/modules/providers/tests/codex-transcript-format.test.ts
- server/modules/observation/tests/transcript-source-failure-matrix.test.ts (new)
- scripts/verify-transcript-source-failure-evidence.mjs (new)
- tasks/gap-transcript-source-failure-matrix.md