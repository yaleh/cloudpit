---
id: dsh-transcript-history-read-face
title: 把 DSH 历史读面接到 DshTranscriptHistoryProvider，刷新后恢复历史
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

M3 已实现 `DshTranscriptHistoryProvider`（`sessions/session-synchronizer.ts:144-236`，fetchHistory 读全文并归一化），但 `provider.ts:171` 与 `provider.registry.ts:41` 仍挂载 M1 的 `DshSessionsProvider`，其 `fetchHistory` 恒返回空（`sessions.ts:252-305`）。M3 的 provider 只被 `session-synchronizer.service.ts:153,206` 用于**写索引**。结果：DSH 会话 page reload 后历史为空（AC-499 已如实记录，未修）。

现场旁证：12:25 的会话 journal 有 265 行、完整答案，但读面拿不到。

## AC

- [x] registry 中 dsh 的 `sessions` facet 改为按 owner 的 DSH_HOME 构造的 `DshTranscriptHistoryProvider`（不得跨 root 读）。
- [x] `fetchHistory` 返回归一化后的真实消息、分页、total、hasMore；zstd/malformed 仍显式空但不假装成功。
- [x] 真实页面：DSH 会话刷新后仍渲染历史消息（含工具行、assistant 正文），不再出现 `0 条`。
- [x] Claude/codebuddy/agy 的历史读面无回归；`architecture-ratchet` 全绿。
- [x] 负控制：把 facet 换回 `DshSessionsProvider` 后，刷新历史断言必须红。

## DoD

隔离实例 + 真实 DSH：建一个至少 3 轮 + 工具调用的会话，`page.reload()` 后断言历史消息数与工具行数；贴 WS/API 读数和截图。仅 fake 绿不算达成。

## Touches

- tasks/dsh-transcript-history-read-face.md
- server/modules/providers/list/dsh/sessions.ts
- server/modules/providers/list/dsh/provider.ts
- server/modules/providers/list/dsh/sessions/transcript-reader.ts
- server/modules/providers/list/dsh/sessions/transcript-normalizer.ts
- server/modules/providers/tests/dsh-transcript-history.test.ts

## ADR-007

该轴仍暗,理由:本次只把既有 DSH transcript 读叶按 owner DSH_HOME 挂到 registry facet，并补 tool_result 顶层 content；未新建目录、未改分层/依赖图，无新的 L_D/L_G 读数。

## Evidence

**2026-12-12 — owner-scoped read face mounted; real DSH page reload verified**

- Implementation commit `c51d5c800` on `task/dsh-transcript-history-read-face`; merged `develop` `042100d5d` with no conflicts.
- Change: `DshProvider.sessions` now mounts `DshOwnerSessionsProvider` (new, `sessions.ts`). It reads the session row's `user_id`, builds that owner's `DshTranscriptHistoryProvider` rooted at `<home>/.local/share/cloudpit/dsh/users/<id>/sessions` (the same per-user DSH_HOME `dsh-settings-service.ts` gives the resident driver), caches it, and delegates. The delegate's own lexical containment check refuses a row whose `jsonl_path` is outside that root. The old M1 `DshSessionsProvider` (always empty) stays exported as the negative-control facet.
- Also aligned `toNormalizedMessages` tool_result with every sibling provider: the text is carried in the TOP-LEVEL `content` as well as `toolResult.content`. The browser's chat projection reads `tr.content`; the nested-only DSH row crashed the transcript (found by the real-page run, not by the fake-only unit suite).
- AC1/AC2: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-transcript-history.test.ts` → 11/11 pass. New tests drive the EXACT registry facet (`providerRegistry.resolveProvider('dsh').sessions`), assert 6 normalized messages / total 6 / hasMore false / pagination `offset=1,limit=2` / tokenUsage on the fixture, the real tool_result top-level content contract, explicit empty for zstd and malformed journals, and per-owner isolation in both directions (a user-1 row pointing into user-2's root answers 0 and vice versa).
- AC3/DoD (real object, no model call): real DSH journal `adcb866f-93b1-422e-b72a-97e8201cb373/session.v4.jsonl` (265 lines, 3 turns, 38 tool calls) produced by the pinned real DSH, copied into an isolated per-owner DSH_HOME; isolated SQLite seeded through the real `DshTranscriptSessionSynchronizer`; shipped server built from this commit booted on a non-production port. API `GET /api/providers/sessions/:id/messages` → total 109, kinds `text,thinking,tool_use,tool_result`; the in-process provider reading agrees (109). Real Chromium: login → `/session/<appId>` shows `Showing 43 of 109 messages`; after loading earlier pages and jumping to the tool-bearing turn, 10 mounted transcript rows and 3 work segments / 26 segment rows (`bash` `pwd` / `Thinking` `node -e …` / `bash` `ls -1 …`) with the assistant prose present. `page.reload()` → identical readings (43/109; 10 rows; 3 segments / 26 rows; assistant marker still present). Screenshots: `tmp/dsh-transcript-history-read-face/run-1797053591844/history-before-reload.png` and `history-after-reload.png`; raw readings in the same run's `evidence.json`.
- AC4: all DSH tests 70 (69 pass, 1 skipped real-credential arm); sibling read/history regression set 113/113 (`agy-read-facets`, `claude-sessions`, `codebuddy-read-facets`, `codex-sessions`, `provider-attachment-history`, `session-history-cache.service`, `sessions-details`, `sessions.service`); `architecture-ratchet` 6/6 pass; `npm run typecheck` exit 0 (client + server + scripts).
- AC5: negative-control test constructs the M1 `DshSessionsProvider` on the same indexed session: `fetchHistory` answers total 0 / 0 messages, the shipped facet answers 6, and both the total assertion and the rendered-message assertion throw under the swapped facet.
- Boundary: the real-page run reuses a persisted real-DSH transcript, so it exercises the read face end to end without a model credential; it does not create a new DSH turn.

## Blocker

**2026-12-12T06:34:33.046Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 c8cfb59e latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：0f9b8606-cc53-4194-b80e-a556d71cf8a8
