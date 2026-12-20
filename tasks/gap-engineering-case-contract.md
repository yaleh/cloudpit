---
id: gap-engineering-case-contract
title: 冻结工程 case index provenance 与不复制 transcript contract
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-554
---
## Proposal

GOAL-061 的 task-history report、GOAL-069 的 transcript browsing 和现有 knowledge_facts/observation contract 都已经存在；本任务先完成 case index 的 owner/placement 预检和纯 contract，避免重复建设 report、facts 或 transcript archive。定义 stable caseKey、verified/candidate/superseded/stale/unknown、sourceRefs、sourceRevision、sourceFingerprint、observedAt 与 evidence refs；case 只保存结构化摘要和来源引用，不保存完整 provider transcript。实现前必须通过现有 observation/context-events/database 边界和 import-cycle/line-budget 检查决定落点。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/engineering-case-contract.test.ts` exits 0 and proves stable identity, all lifecycle states, provenance/evidence requirements, and no complete transcript payload in case storage.
- [x] `node scripts/verify-engineering-case-placement.mjs --check` exits 0 and names the selected owner module, public barrel, database boundary, import-cycle registration, and line-budget reading; a new unregistered module directory is rejected.

## DoD

One production case contract and placement decision are landed behind an existing compliant module boundary, with a real fixture that is ingested and read back through the chosen owner; the result remains a projection with source references rather than a transcript backup or GOAL-061 report replacement.

## Evidence

- AC1: 4/4 cases pass. Stable identity = kind + sorted source addresses (title/summary/state/observedAt/revision changes keep it; a different source or kind changes it); all five states round-trip with state-specific rules; `verified` requires evidence refs, `stale`/`unknown` require a reason, `superseded` names the replacing case; the REAL 12-line `tests/fixtures/session-transcript.jsonl` is rejected as a summary payload and never appears in the stored whitelist projection (a transcript may only be REFERENCED by address+fingerprint).
- AC2: `verdict=PASS`. ownerModule=server/modules/observation/core; publicBarrel=server/modules/observation/index.ts; databaseBoundary=server/modules/database/index.ts#observationDb; importCycleRegistration=modules/observation/core (nodeCount=140); lineBudget=260/260 (newFileLimit, not grandfathered); moduleDirectories=124 measured / 124 registered / 0 unregistered; negativeControl rejected a synthetic unregistered module directory.
- Existing ratchets re-run green on the working tree: server-import-cycle-budget 16/16, architecture-ratchet 10/10 (lineBudget total 312782 pinned = measured), architecture-ratchet-pin-freshness 4/4, cloudpit-goal-exit-gate 3/3.
- Static gate (2026-12-21 continuation): `npm run typecheck` (root + server + scripts tsconfig) exits 0. The prior round's sole suite red was `static/typecheck` (scripts/ checkJs) — TS7006/TS7034/TS7005/TS2322 on the verifier's untyped `.mjs` helpers; fixed by adding JSDoc param/type annotations in b1357c7cb. `registry-bare-filename-scan --check` exits 1 on this non-quay tree (canary `supervisor-bus-identity.sh` carrier `plugin/scripts/quay-deliver.ts` absent; reproduces on develop before any task change) = environmental not-applicable, no carrier added.

## Touches

- server/modules/observation/core/engineering-case.ts (new)
- server/modules/observation/core/index.ts
- server/modules/observation/index.ts
- server/modules/context-events/index.ts
- server/modules/database/schema.ts
- server/modules/observation/tests/engineering-case-contract.test.ts (new)
- scripts/verify-engineering-case-placement.mjs (new)
- server/shared/tests/server-import-cycle-budget.test.ts
- tasks/gap-engineering-case-contract.md

## Dark axis (ADR-007)

- L_G archguard: cycles=0 sccs=0 nodeCount=140
- 语义/重复组轴: 本任务未新增生产模块目录或重复实现，archguard duplicate snapshot 保持 committed 读数。

## Blocker

**2026-12-20T16:33:53.012Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=43913 typecheck passed=false end_ms=1797784026212 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：08ca20ea-6838-4124-8ce2-73cefbf69659
