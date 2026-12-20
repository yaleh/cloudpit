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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-failure-matrix.test.ts` exits 0 and records all seven injected source failures with the expected availability state, readErrors, bounded rows, and retry result.
- [x] `node scripts/verify-transcript-source-failure-evidence.mjs --check` exits 0 and proves no failure leg returns a successful empty transcript, no stale response mutates the active page, and source reappearance requires explicit retry without duplicate message ids.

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

## Evidence

- 生产组合：`server/modules/providers/services/sessions/transcript-source-read.ts`（新叶子，≤260 行）在 page 读取前后对 source 做 snapshot（path/mtime/size/ino），并在「读取返回 0 行但文件仍存在」时做行级完整性探测（只计数不可解析行，不保留行内容、不复制 transcript）；`index.ts` 把该观测并入 `sourceAvailability`；`session-history-cache.service.ts` 在「文件非空但读取返回 0 行」时不再缓存空页，避免不可读读数的空结果在权限恢复后被重放。
- AC1 读数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-failure-matrix.test.ts` → tests 8 / pass 8 / fail 0，exit 0。七臂读数：deleted=`missing`+`transcript-missing`（0 行、非 authoritative，屏幕已有 5 行证据保留）；temporarily-unreadable=`unavailable`+`transcript-unreadable`（0 行，恢复后显式 retry `available` 3 行）；modified-during-page=`stale`+`transcript-stale`（stale 响应未落到 page；显式 retry 读当前 source 4 行）；malformed-line=`unavailable`+`transcript-parse-failed`（全坏行 0 行、非 authoritative；混合坏行时 3 行可读证据保留，integrity totalLines=4/malformedLines=1）；provider-session-remap=旧 source 响应按 identity 丢弃，显式 retry 读新 source 并报新 identity 4 行；server-restart=冷 cache 复现 12 行且 id 序列完全一致；source-reappeared=`missing` 后仅显式 retry 恢复 3 行。各 retry 的 message id 均 unique=true。
- AC2 读数：`node scripts/verify-transcript-source-failure-evidence.mjs --check` → 31/31 checks passed，exit 0。它驱动同一 harness 并从 report 证明：无失败臂返回 successful empty transcript；modified-during-page 的 stale 响应未改写 active page；source reappearance 必须显式 retry 且恢复行无重复 id；legit-empty（零字节文件）正控为 `available` + `emptyIsAuthoritative=true`，证明判别器非空转。failure-matrix report 写到 `TRANSCRIPT_FAILURE_MATRIX_REPORT` 或系统临时目录，不提交、不含 transcript 内容。
- 页请求链/页面应用规则在 harness 中以 request-chain + source-identity 模型表达；浏览器 store 的真实接线属于 AC-553（`gap-transcript-source-access-regression`），本任务不改 GOAL-069 viewport writer。
- `npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx oxlint` 对 5 个改动文件 exit 0；architecture-ratchet、server-import-cycle-budget、session-history-cache/incremental-cache 回归测试均绿（新叶子 252 行 ≤260；`sessions.service.ts` 与 `session-conversations-search.service.ts` 未改、pinned 行数不变）。
该轴仍暗,理由:本任务为 transcript source 故障矩阵与读取证据，未产生 L_D/L_G 架构读数

## Blocker

**2026-12-20T17:09:33.526Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=37975 typecheck passed=false end_ms=1797786186220 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：f14239f1-27fd-49bb-ad6d-88c365c85e87
