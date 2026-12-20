---
id: gap-transcript-source-access-regression
title: 把 source availability 接回 transcript 浏览与 GOAL-069 回归
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-transcript-source-availability-contract
  - gap-transcript-source-failure-matrix
goal_ac: AC-553
---
## Proposal

将 source availability 接回真实 session history/read composition和已有 GOAL-069 browsing contract。保留 bounded older-page、semantic anchor、offscreen loading/error/Retry、reload/reactivation、stale response 和 duplicate-row 防护；新增 source identity/readErrors/status 的展示与读回。source 缺失时保留 session index 但不显示成功空 transcript；source 恢复必须由显式 Retry 或新打开读取链恢复，不引入第二 viewport controller或transcript mirror。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-access-regression.test.ts` exits 0 over the real history/read composition and preserves GOAL-069 anchor/loading/retry/reload behavior while exposing source availability/readErrors.
- [ ] `node scripts/verify-transcript-no-mirror.mjs --check` exits 0 and proves the browser/server path stores no complete provider transcript copy, missing source is not rendered as empty success, and source restoration does not duplicate message ids.

## DoD

A real isolated session/browser read scenario exercises an available source, deleted source, partial source and restored source; the user can distinguish loading/error/missing from an empty transcript and retry successfully while the existing viewport ownership remains unchanged.

## Touches

- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- src/modules/chat-session/store/sessionWorkspaceStore.ts
- src/modules/chat-session/utils/session/history/sessionMessageReconciliation.ts
- server/modules/observation/tests/transcript-source-access-regression.test.ts (new)
- scripts/verify-transcript-no-mirror.mjs (new)
- tasks/gap-transcript-source-access-regression.md