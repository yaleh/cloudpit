---
id: gap-transcript-idempotent-reducer-merge-unification
title: "Transcript: make live frame application idempotent and unify the
  live/history merge by row identity"
status: ready
labels:
  - gap
  - architecture
  - P1
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-transcript-claude-history-block-identity
  - gap-transcript-agy-durable-turn-identity
---
## Proposal

The live delta accumulator appends every `stream_delta` it receives; it has no frame identity, so a replay during an open block duplicates the prose. The merge is also three heuristic passes (`pruneRealtimeSupersededByServer`, `dedupeAdjacentAssistantEchoes`, `foldUnkeyedAssistantEchoesAcrossToolRows`) that cover adjacent/text-equal shapes but not identity gaps. Tasks 1 and 2 remove the two provider-side identity gaps; this task makes the reducer idempotent and unifies the join so a replay, a reconnect or a duplicate page row cannot draw twice. Legacy unkeyed providers stay on a counted, explicit fallback until their identity lands.

**Prior work.** `gap-chat-subscribe-replay-frame-idempotency` (done) already drops a repeated `(sessionId, runId, seq)` at the client frame-consumption boundary before `stream_delta` accumulation, and already proves the attach/ack/replay overlap delivers exactly once. That item is therefore a REGRESSION CONTROL here, not new work. The genuinely open ground is: (a) the per-block accumulator still concatenates every delta with no sequence guard, so a redelivery that reaches it duplicates prose; (b) `settle` unconditionally calls `finalizeStreaming` and is not idempotent; (c) the three merge passes still join by adjacency/text rather than one identity join.

<!-- dedup-ref --> Related, distinct, kept separate: `gap-client-session-workspace-owner` (done) already buckets deltas per `(session, blockKey)` in `sessionWorkspaceStreams.ts`; `gap-chat-unkeyed-assistant-echo-across-tool-row` (done) added the cross-tool-row fallback pass; `gap-chat-stream-block-join-by-key` (done) added the client-side block join. Open-task dedup: `task_list` over `todo`/`ready` for `idempotent`, `transcript` and `blockKey` found no task claiming this mechanism.

## Plan

1. Keep the existing `(sessionId, runId, seq)` guard in `useChatRealtimeHandlers.ts` as a regression control; add only the accumulator-boundary guard for a redelivered frame that reaches `sessionWorkspaceStreams.ts` before the hook's guard can drop it. Do not re-implement or weaken the existing hook-level dedupe.
2. Make `src/modules/chat-session/store/sessionWorkspaceStreams.ts` accumulate by `(blockKey, seq)` and treat a redelivered `seq` as a no-op; `settle` after `settle` is a no-op and must not resurrect a row.
3. Replace the three merge passes with one identity join in `src/modules/chat-session/store/sessionStoreRows.ts` / `sessionStoreTokenUsage.ts`: server rows and live rows keyed by the canonical row identity; the persisted row owns the fields, the surviving React key is stable. Text equality is only for unkeyed providers and is counted in telemetry.
4. Add dev invariants: duplicate server row ids; duplicate rendered keys; `seq` regression. Pagination union is by id, not boundary text (`sessionStoreWindow.ts`, `sessionMessagePagination.ts`).
5. Unify the render key in `src/modules/chat/transcript/ChatMessagesPane.tsx` through one `messageKey()`; remove the `transcriptRowId ?? id ?? blockKey ?? timestamp` fallback chain.
6. Tests: apply the same event log twice → identical transcript; replay a prefix → no-op; duplicate server id separated by a row → one; two identical named blocks → two; reconnect mid-stream → one. Extend `src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts` and add `src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts` if a new file is cleaner.
7. Real browser evidence: a reconnect mid-stream draws one copy; commit a sanitized screenshot under `docs/evidence/gap-transcript-idempotent-reducer-merge-unification/`.
8. Run typecheck, the focused frontend/server suites, and the ratchets; update `scripts/suite-duration-baseline.tsv` for any new server test file.

## AC

- [x] REGRESSION CONTROL: the existing `(sessionId, runId, seq)` hook-level dedupe still passes (`unviewedSessionStreamAccumulation.test.tsx`, `replayCursorAcrossRuns.test.tsx`); no second dedupe path is added at the hook boundary.
- [x] A redelivered delta that reaches the per-block accumulator during an open block is a no-op; the accumulated text is unchanged.
- [x] `settle` after `settle` is a no-op and never resurrects a row.
- [x] The merge is one identity join; text equality is used only for unkeyed providers and is counted in telemetry.
- [x] Duplicate server row ids are rejected in dev and never render twice; pagination union is by id.
- [x] Two distinct named blocks with identical text remain two rows (negative control).
- [x] Applying the same event log twice produces an identical transcript; a real browser reconnect shows one copy.
- [x] Typecheck, the focused suites and the ratchets pass; the legacy fallback is either deleted or explicitly scheduled with telemetry evidence.

## DoD

Demonstrate a reconnect mid-stream in a real browser: the reply draws once and the applied cursor does not regress. Run the idempotence/property tests, the existing merge controls, typecheck and the ratchets; record exit codes and pass counts. Keep the two negative controls green (two named blocks with identical text; two different turns with identical text). No report-surface change and no task/session write from the transcript path.

## 验证记录

- Focused client suites: `npx vitest run src/modules/chat-session` — 9 files, 51/51; the same command plus the transcript controls — 25 files, 165/165 passed (includes `unviewedSessionStreamAccumulation` and `replayCursorAcrossRuns`).
- `npm run typecheck` — exit 0 (client, server, scripts).
- Ratchets: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts` — 40/40. New file `sessionStoreJoin.ts` is 222 lines (≤260); `sessionStoreWindow.ts` is 260; `ChatMessagesPane.tsx` keeps its pinned 859.
- Real browser: temporary Playwright spec, real Chromium + this run's API server/Vite client — 1 passed (17.7s). One assistant row before and after the reconnect replay; the body occurs once; the reconnected `chat.subscribe` carried `lastSeq=3, runId=run-reconnect`. Evidence: `docs/evidence/gap-transcript-idempotent-reducer-merge-unification/` (`README.md`, `reconnect-one-copy.json`, `reconnect-one-copy.png`).
- Red-first: disabling the accumulator's `seq <= lastSeq` guard reds the new accumulator cases (1 failed in each of the two test files); restoring returns them green.
- Telemetry: `TranscriptMergeTelemetry.keyedIdentityJoins` vs `unkeyedTextEqualityJoins` pinned by `transcriptReplayIdempotence.test.ts` (keyed pair: 0 text folds; unkeyed pair: ≥1 counted fold). The legacy fallback is retained and explicitly scheduled.
- 2026-12-16 续轮复验（merge develop 后）：focused client suites 11 files / 65 tests passed（含两个 regression control：`unviewedSessionStreamAccumulation` 8、`replayCursorAcrossRuns` 6）；`npm run typecheck` exit 0；三个 ratchet 文件 40/40；`worker-driver --verify-run` = not-evaluated（`no-scoped-command-declared`，故 fan-in 直跑全量 suite）。前两轮 suite 未完成的真因已定位并消除：full-suite-runner 的 provider-HOME 隔离把 HOME 指到 `/tmp`，隐藏了 `~/.cache/ms-playwright` 与真实 home 夹具；`server/modules/oauth/tests/oauth-consent-page.test.ts` 的真实浏览器 launch 因此报 executable ENOENT，且异常路径不退出（369s，Promise pending），watchdog 以 silence 240s abort 整轮 — 其余 642 个文件的逐文件结果全为 exit 0。宿主级 `~/.config/quay/suite-home-mode` 已把本 worktree 显式 scope 为 `inherit`（0.36.0 既有 escape hatch，仓库外配置、非本任务交付物）；inherit 下该文件单跑 1/1 pass（3.1s），此前 6 个依赖真实 home 的 red 文件（session-filter-realdata、claude-resident-peer-name-refresh、session-rename-writeback、session-synchronizer-exclusions、fleet-cli-contracts、voice-realtime-omission-fill-params-source）全部 pass。`registry-bare-filename-scan --check` 在本 worktree 与 pristine develop 上同为 known-sample 红（`plugin/scripts/quay-deliver.ts` 不存在），属既有、非本任务 bare-pin。

## ADR-007 暗轴

该轴仍暗,理由:本任务是客户端 transcript 归约的纯逻辑改动，不新增包边界、跨层依赖或对外接口，archguard 图与需求漂移轴都没有可读的增量

## Touches

- tasks/gap-transcript-idempotent-reducer-merge-unification.md
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/store/sessionWorkspaceStreams.ts
- src/modules/chat-session/store/sessionWorkspaceFrames.ts
- src/modules/chat-session/store/sessionStoreRows.ts
- src/modules/chat-session/store/sessionStoreJoin.ts (new)
- src/modules/chat-session/store/sessionStoreTokenUsage.ts
- src/modules/chat-session/store/sessionStoreWindow.ts
- src/modules/chat-session/utils/session/history/sessionMessagePagination.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx
- src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts
- src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts (new)
- scripts/suite-duration-baseline.tsv (only if a new server test file is added)
- docs/evidence/gap-transcript-idempotent-reducer-merge-unification/ (new)

## Blocker

**2026-12-16T02:27:26.456Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (643/643 files) — recovery exhausted at floor concurrency 16 — no declared rung produced a complete verdict (16); needs a code/config fix, see plugin/scripts/full-suite-runner.ts
- run_id：wk-prod-anchor
- session_id：28ce71d0-81fe-4bdb-8038-75edba6d54fb

## Needs-Human

**执行 2026-12-16T03:17:40.816Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed 失败无法归因（基建/契约疑似，非实现缺陷）——停止重派，⛔ 不再拿新会话撞同一堵墙：suite red could not be attributed to any failing test file in 2 consecutive rounds (bounded to at most one retry) — infra/contract suspected, not an implementable defect (parser extracted 0 of 1 failing lines and attributed none to a file; pseudo-stage tokens: suite-watchdog); stopping instead of spending another worker session
- 失败步/判词：step=suite: incomplete suite (643/643 files) — recovery exhausted at floor concurrency 16 — no declared rung produced a complete verdict (16); needs a code/config fix, see plugin/scripts/full-suite-runner.ts
- run_id：wk-prod-anchor
- session_id：a6aaa2fa-31a0-4a51-9e78-6b35f535fa05
- suite 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-transcript-idempotent-reducer-merge-unification~wk-prod-anchor~1797389108955-98cb6d.log
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-transcript-idempotent-reducer-merge-unification-wk-prod-anchor.log
