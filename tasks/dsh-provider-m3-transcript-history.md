---
id: dsh-provider-m3-transcript-history
title: DSH provider M3：compression:none transcript reader、synchronizer 与 usage 读面
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m0-measured-contract
  - dsh-provider-m1-read-facets
goal_ac: AC-497
---
## Proposal
Deliver the DSH transcript-history read surface against the measured `compression:none` vN JSONL contract. Parse session history without launching DSH or inferring unsupported compressed content; keep the reader isolated to its selected DSH_HOME root and make unsupported zstd explicit.

## Plan
Implement a deterministic vN JSONL reader and normalizer under the DSH sessions leaf. Cover title and timestamp extraction, tool-call/result pairing, generation transitions, torn final lines, unknown and duplicate events, and absent usage fields. Exercise two independent DSH_HOME roots to prove isolation. Preserve prose-only rendering and return no fabricated token/cost metrics when usage is absent.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-transcript-history.test.ts` exits 0 and verifies versioned JSONL parsing, event normalization, titles/timestamps, tool pairing, generation boundaries, torn-tail handling, unknown and duplicate event handling, and explicit zstd unsupported behavior.
- [x] The same test verifies prose-only transcript output, absent usage fields remain absent rather than synthesized, and reading one DSH_HOME root cannot return data from a second root.
- [x] `npm run typecheck` exits 0.

## DoD
The reader and synchronizer are exercised through the provider read path with sanitized fixtures and isolated roots. Tests establish deterministic handling of malformed/incomplete history and unsupported compression, accurate event pairing and metadata, and no fabricated usage metrics; no real external DSH dependency is required for CI.

## ADR-007
该轴仍暗,理由:M3 只新增 DSH transcript-history 读取叶（reader/normalizer/synchronizer）与测试夹具，并在既有两份目录棘轮的 recorded-change 名单里登记新叶，未改任何既有架构读数；没有新的 L_D/L_G 读数需要记录。

## Touches
- `tasks/dsh-provider-m3-transcript-history.md`
- `server/modules/providers/list/dsh/sessions/transcript-reader.ts (new)`
- `server/modules/providers/list/dsh/sessions/transcript-normalizer.ts (new)`
- `server/modules/providers/list/dsh/sessions/session-synchronizer.ts (new)`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/modules/providers/tests/dsh-transcript-history.test.ts (new)`
- `server/modules/providers/tests/fixtures/dsh-transcript-history-v1.jsonl (new)`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`

## Evidence

**2026-12-10 — M3 transcript history implemented and verified**

- Implementation commit `b407eb44e` on `task/dsh-provider-m3-transcript-history` adds the three leaf modules, the test and the sanitized fixture; the recorded-change ratchet edits land in the same commit.
- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-transcript-history.test.ts` → 8/8 pass (versioned parsing; title/timestamp; tool pairing; generation boundaries; torn tail; unknown required/ignorable; duplicate/conflict; explicit zstd unsupported).
- AC2: the same test → prose-only output (tool output never becomes a text row), absent usage has no `usage`/`tokenUsage` property, invalid usage is reported not zero-filled; two independent DSH_HOME roots: each provider/synchronizer serves only its own root and refuses the other root's journal path, including through `sessionSynchronizerService`.
- AC3: `npm run typecheck` → exit 0.
- Post-merge re-run on `develop` `fe4d76f18`: task test 8/8; typecheck exit 0; `server-import-cycle-budget`, `cloudpit-goal-exit-gate` and `architecture-ratchet` 23/23 pass with `directoryManifest/nodeCount` 123 → 124 and `GATE_DIRECTORY_PIN` 123 → 124 registered in the same change.
- Boundary: the registry provider (`dsh/provider.ts`) remains on the M1 read-facets surface. The new modules implement `IProviderSessions`/`IProviderSessionSynchronizer` and are exercised through those contracts and the synchronizer service; mounting them on the registry provider is outside this task's declared `## Touches`.

**2026-12-10 — continuation round (post-merge union re-verified)**

- Merged `develop` (`c19bb95f6`) into the task branch; the two directory-ratchet baselines were union-resolved: the manifest now carries both `modules/providers/list/dsh/acp` (M2 resident ACP, landed on develop) and `modules/providers/list/dsh/sessions` (M3), so `directoryManifest/nodeCount` is 125 and `GATE_DIRECTORY_PIN` matches.
- Re-verified after the union: task test 8/8; `npm run typecheck` exit 0; `server-import-cycle-budget` + `cloudpit-goal-exit-gate` + `architecture-ratchet` 23/23 pass.

## Blocker

**2026-12-10T11:16:54.800Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/cloudpit-goal-exit-gate.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/cloudpit-goal-exit-gate.baseline.json
Auto-merging server/shared/tests/cloudpit-goal-exit-gate.test.ts
Auto-merging server/shared/tests/server-import-cycle-budget.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/server-import-cycle-budget.baseline.json
Auto-merging server/shared/tests/server-import-cycle-budget.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：b5b4a93d-1182-4c44-a62b-1666d88344a1
