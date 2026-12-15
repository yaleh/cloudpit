---
id: gap-architecture-ratchet-lower-stale-pins
title: Lower stale architecture ratchet pins to measured readings
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
  - gap-provider-registration-single-surface
  - gap-provider-owner-scope-discriminated-union
  - gap-provider-artifact-strategy-failure-surface
  - gap-client-hook-state-instrument-visibility
goal_ac: AC-521
---
## Proposal

After GOAL-063 several committed pins are above the measured tree: provider-name branches in the five targeted shared-orchestration files measured 13 to 2, `lineBudget.totalLines` is 314710 against a pinned 314842, and `session-host-manager.service.ts` is 1747 against a pinned 1750. A pin above the measurement is legal but leaves headroom: a later refactor can reintroduce branches or lines without reddening the ratchet.

## Plan

1. Re-measure on the merged tree after the upstream tasks land; do not re-measure a stale worktree.
2. Lower only the entries whose measured value fell, preserving the note as a union of RECORDED CHANGE paragraphs (do not replace the note with a JSON union).
3. Add a freshness criterion that reads the committed baseline and the current measurement and reds when a targeted pin is above its measurement (or outside a declared tolerance), with a synthetic +1 negative control.
4. Keep the ratchet's existing dimensions green; do not touch unrelated entries in the same commit.

## AC
- [x] `npx tsx --test server/shared/tests/architecture-ratchet-pin-freshness.test.ts` exits 0: every targeted entry's pin equals its measured reading, and a synthetic +1 reds.
- [x] `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` exits 0 after the re-pin.
- [x] `npm run typecheck` exits 0.

## DoD
The pins the goal's evidence cites are the measured values, so the next regression reds immediately. The note keeps every recorded change, unrelated entries are untouched, and the full ratchet file stays green.

## Evidence

- AC1 `npx tsx --test server/shared/tests/architecture-ratchet-pin-freshness.test.ts` → exit 0 (4/4 pass). Targeted pins on the merged develop tree: the five shared-orchestration provider-name files 13→2 (session-conversations-search 5→1, session-synchronizer 3→0, sessions 3→1, provider-runtime 1→0, resident-launch-options 1→0), `lineBudget.totalLines` 314842→314124→314111 (the final value is the reading after merging the later develop tip that landed gap-session-execution-coordinator), `session-host-manager.service.ts` 1750→1747. The synthetic +1 reds in both directions for all 7 targeted pins; the declared-tolerance arm proves tolerance=1 absorbs exactly one unit while tolerance=0 reds.
- AC2 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → exit 0 (9/9 pass) on the merged tree. Other fallen entries still print `可下调基线` hints only; their pins are not changed by this task.
- AC3 `npm run typecheck` → exit 0 (root + server + scripts) on the merged tree.
- Measurement drift note: the goal origin recorded `lineBudget.totalLines` 314710 at an earlier tree; the merged tree measures 314111, which is the value pinned here. Plan step 1 requires re-measuring the merged tree, so the newest reading is the honest one.
- Census note: `lineBudget.totalLines` is the asserted sum of the grandfathered census (`readLineBudget`), so pinning the total to the measurement required re-recording the drifted census counts from the same measurement. Two appended RECORDED CHANGE paragraphs name every old→new census reading (the first round: 15 entries had drifted above their committed count while the total-only check let them pass; the merge round: providers/index.ts 450→460, sessions.service.ts 1574→1555, chat-control.service.ts 1147→1143). Existing note paragraphs are preserved verbatim.
- Implementation commit: 7649d5165 on `task/gap-architecture-ratchet-lower-stale-pins`.
- Fix round (2026-12-15, after the first fan-in suite red): the re-pin had DROPPED the three zero-valued entries (`provider-runtime`, `resident-launch-options`, `session-synchronizer`), and `server/shared/tests/provider-session-ownership-architecture.test.ts` (GOAL-063/AC-514) asserts every one of its five targeted files is still pinned. The entries are retained at 0 (pin=measured=0) so the file stays in the ratchet's asserted set; the note says "entry retained at 0" instead of "entry removed". Re-ran that test → exit 0 (6/6 pass), plus AC1/AC2/AC3 above → exit 0. Commit 49ed0480c.
- Merge round (2026-12-15): develop advanced (gap-session-execution-coordinator landed provider-runtime / resident-launch-options / sessions.service refactors plus the new session-execution.coordinator.ts). Merged develop into the worktree, re-measured per Plan step 1, and re-pinned `lineBudget.totalLines` to the merged reading 314111 with the three drifted census counts and one new RECORDED CHANGE paragraph. Re-ran freshness (4/4), the main ratchet (9/9), provider-session-ownership (6/6) and typecheck → all exit 0. Commit ac2c88d4a.
- ADR-007 dark axis:
该轴仍暗,理由:本任务只按既有棘轮读数重钉基线与新增 freshness 判据，未运行 archguard 的 L_D/L_G 全量测量。

## Touches
- tasks/gap-architecture-ratchet-lower-stale-pins.md
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet-pin-freshness.test.ts (new)
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-15T10:43:24.318Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/provider-session-ownership-architecture.test.ts:   AssertionError [ERR_ASSERTION]: server/modules/providers/services/resident-launch-options.service.ts must be pinned in the committed ratchet baseline [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/provider-session-ownership-architecture.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：af5b8e0f-22ac-45a0-b08e-bfe037996571
