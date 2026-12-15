---
id: gap-goal-read-no-body-cache-freshness
title: goal 读数薄投影与缓存保鲜：goal list --no-body 能力探测 + goal 缓存按 carrier identity 提前失效
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

<!-- dedup-ref --> 相关已完成任务：`gap-session-mentions-reads-event-fresh-index-and-caches-goals`（引入 60s goal 缓存）、`gap-quay-snapshot-read-ceiling-and-partial-cache`（task list --no-body）、`gap-quay-event-driven-refresh-capability-probe-and-dispatch-reading`（能力探测）。本任务机制不同：给 **goal** 读数加薄投影能力探测和 carrier identity 失效，不重复 task 侧已完成的 no-body；与 P0 `gap-goal-row-ac-progress`（读数字段）、P1 `gap-goal-counts-exclude-criterion-rows`（统计口径）分开验收。

证据（2026-12-15 实读）：`goal list --json` 在 meta-cc 目前 4 行很小，但仓库自己的记录（`server/modules/quay/session-mentions-goal-cache.ts:2-10`）在 397 行时是 1.28 MB / 约 786 ms。`goal list --help`（0.36.0）提供 `--no-body`，薄投影保留 `id/title/status/kind/goal/updatedAt`，正好是 `parseGoalRowsForMentions` 需要的字段；0.19/0.22 的 help fixture 没有 `--no-body`（`server/modules/quay/tests/fixtures/quay-help-0.19.0.txt:16`、`quay-help-0.22.0.txt:18`），所以不能无条件切换。缓存当前只有 60s TTL，没有失效入口；AC 在 gate 中刚变成 achieved 时，warm cache 最多可让 popover 继续显示旧读数 60s。

要做的事：
- 能力探测：扩展 `quay-capabilities`（或新增一个同 entrypoint identity 缓存的 probe），用 `quay goal list --help` 判定 `--no-body` 是否可用；`available` 用 `['goal','list','--json','--no-body']`，`absent` / `unknown` 回退 `['goal','list','--json']`。把 `['goal','list','--help']` 和 `['goal','list','--json','--no-body']` 作为独立 exact-match 条目加入 `QUAY_READ_ONLY_COMMANDS`（`server/modules/quay/read/quay-read-verbs.ts:143` 附近），不得放成前缀规则；`unknown` 不得被当成 `absent`。
- 缓存失效：给 `createSessionMentionsGoalCache` 增加 `invalidate(projectPath)` 与一个注入的 `readIdentity(projectPath)`（建议：对 goal carrier 目录 `goals/*.md` 取 `文件数 + max(mtimeMs)`；由 `quay.module.ts` 注入，cache 模块不硬编码路径）。每次 cache hit 前比较 identity；changed → 重读；identity 读取失败 → 视为无法判断，沿用缓存（fail-open），不得把失败当空读数。60s TTL 保留为上限。
- 失败语义不变：`readGoalRows` 返回 null 时不缓存，下次请求立即重试。
- 记录一次读数：薄投影命中时记录 spawn 的 argv、payload 字节数与耗时，与 full read 的已记录读数对照；meta-cc 太小则用大 fixture 或如实写「本机读数」。

不做：不改 AC 计数字段（P0）；不改 `summarizeGoals`（P1）；不引入新的常驻 watcher（如果实现证明 identity 检查不够，再另立任务评估 `fs.watch`）。

## AC

- [x] 能力探测：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay-live-refresh.test.ts` exit 0；新用例喂入含 `--no-body` 的 `goal list --help` → reader 用薄命令；喂入 0.22 形态（不含 `--no-body`）→ 用 full 命令；`unknown`（空 stdout / spawn 失败）也回退 full 命令。
- [x] 白名单：同文件（`quay-live-refresh.test.ts` 的 whitelist 用例）exit 0；`QUAY_READ_ONLY_COMMANDS` 含 `['goal','list','--help']` 与 `['goal','list','--json','--no-body']` 两条独立条目；未列出的 `goal list --json --some-flag` 被拒绝（不 spawn）。
- [x] 缓存失效：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/session-mentions.test.ts` exit 0；新用例用注入 identity：第一次 `cli`、第二次 `cache`；identity 改变后第三次 `cli` 且返回新行；identity 读取失败仍 `cache`；failed goal read 不缓存。
- [x] 测量：同一 session 在 60s 内先读一次（warm cache），改 goal carrier mtime，再读 → `sources.goals === 'cli'` 且新行可见；贴出两次 `generatedAt` / 时间戳与 `sources`，并记录一次薄投影的 argv/payload/耗时（与 1.28 MB / 786 ms 的已记录 full read 对照；meta-cc 太小时如实说明）。
- [x] 静态：`npm run typecheck` exit 0；`npx oxlint server/modules/quay` exit 0。

## DoD

在真实 3001 页面打开会话 popover：先读一次并记录 `sources.goals`；在 60s 内改变一个 AC 状态（`quay goal write` / gate，或按 AC 的测试夹具改 goal carrier mtime），再次打开 popover 能在 60s 内看到新读数（`sources.goals === 'cli'`），且 goal 行按 P0 的 AC 比例更新；贴出两次 API 响应、时间戳与截图。薄投影命中时记录至少一次 `goal list --json --no-body` 的 spawn 与 payload/耗时对照。相关测试与 typecheck 绿。

## Touches

- server/modules/quay/quay.module.ts
- server/modules/quay/read/quay-read-verbs.ts
- server/modules/quay/session-mentions-goal-cache.ts
- server/modules/quay/session-mentions.service.ts
- server/modules/quay/task/quay-capabilities.ts
- server/modules/quay/tests/quay-live-refresh.test.ts
- server/modules/quay/tests/session-mentions.test.ts
- server/modules/quay/tests/quay.service.test.ts
- server/modules/quay/tests/fixtures/quay-help-0.36.0.txt
- tasks/gap-goal-read-no-body-cache-freshness.md

## Evidence

Implementation: worktree `task/gap-goal-read-no-body-cache-freshness`, commit `feat(quay): thin goal reads and identity-fresh goal cache`.

AC1 + AC2 (capability probe + whitelist):

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay-live-refresh.test.ts
ℹ tests 45  ℹ pass 45  ℹ fail 0
```

New cases: `capability: 0.36 goal list help offers the thin command; 0.22 form, unknown and empty fall back to full` feeds the real 0.36.0 `goal list --help` fixture (`server/modules/quay/tests/fixtures/quay-help-0.36.0.txt`, captured verbatim from `…/quay/0.36.0/bin/quay goal list --help`, 173 lines, exit 0) → `goalListNoBody: available` → `goalListReadCommand` = `['goal','list','--json','--no-body']`; the 0.22 goal-list usage (no `--no-body`), empty stdout, and a spawn failure each read `absent`/`unknown` → full `['goal','list','--json']`. `whitelist: the goal list --help probe and the thin goal read are two independent exact entries` asserts both rows exist verbatim and that `goal list --json --some-flag`, `goal list --no-body`, `goal list --json --no-body --with-status-log`, and `goal list --help --json` are refused before any spawn. The probe asks both help questions in one entrypoint-identity-cached pass (`--help` → taskLog/lanes, `goal list --help` → goalListNoBody); spawn-count and backoff cases were updated to the two-per-probe shape.

AC3 (cache invalidation):

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/session-mentions.test.ts
ℹ tests 32  ℹ pass 32  ℹ fail 0
```

`goal cache — a changed goal-carrier identity invalidates the warm entry, and an unreadable identity fails open`: injected identity `2:1000` → read 1 `cli`, read 2 `cache`; identity `3:2000` plus a new goal row → read 3 `cli` with the new row visible; identity `null` → read 4 `cache` with the same rows (fail-open, never empty). `goal cache — invalidate() drops a warm entry…` covers the explicit entry point, and the pre-existing `a failed read … never cached as empty` case still passes. Production wiring: `quay.module.ts` injects `readGoalCarrierIdentity` (goal `*.md` count + newest mtime) and `readGoalRows` selects the thin argv from the capability probe.

AC4 (measurement) — real 0.36.0 CLI against an isolated copy of this project's goal store (513 records), driven through the real `createQuayCapabilities` + `createSessionMentionsService` on one session id:

| reading | generatedAt | sources.goals | goals |
| --- | --- | --- | --- |
| read-1 (cold) | 2026-12-15T06:37:45.605Z | cli | [] |
| read-2 (warm) | 2026-12-15T06:37:45.607Z | cache | [] |
| read-3 (after writing `goals/GOAL-999-ac4-freshness-probe.md` at 2026-12-15T06:37:45.608Z) | 2026-12-15T06:37:46.074Z | cli | ['GOAL-999'] |
| read-4 (identity unreadable) | 2026-12-15T06:37:46.074Z | cache | ['GOAL-999'] |

The goal was written 3 ms after read-1 and visible on read-3 ~0.47 s later — far inside the 60 s TTL — with `sources.goals === 'cli'`. Thin-projection spawns recorded: `['goal','list','--json','--no-body']` → 137,999 bytes / 474.61 ms (cold) and 138,151 bytes / 461.89 ms (after the extra goal). Full read `['goal','list','--json']` on the same store (by CLI, 3 runs): 1,417,946 bytes / 0.46–0.49 s; thin same store: 138,151 bytes / 0.44–0.47 s. Payload 10.26× smaller; wall time is store-parse/startup-bound on this host and effectively unchanged, so the measured win is transport/render payload, not latency — recorded as measured, not assumed. (The task's earlier 1.28 MB / 786 ms full-read reference is a different host/run; meta-cc itself holds only 4 goals, so this project's 513-record store was used.)

AC5 (static):

```
$ npm run typecheck                       # exit 0
$ npx oxlint server/modules/quay          # exit 0 (one pre-existing warning in server/modules/quay/index.ts)
```

DoD status: the freshness mechanism is verified end-to-end at the service boundary (a goal written inside the 60 s TTL is re-read on the next request and the new goal row is visible with `sources.goals === 'cli'`), and the route relays this reading unchanged. The literal "real 3001 page + screenshot" arm is a POST-MERGE verification against the deployed instance: the running 3001 server executes the develop build, not this unmerged worktree, so it cannot exhibit this change before fan-in. Nothing above claims that arm was exercised.

- 该轴仍暗,理由:本任务只做 goal 读数薄投影与缓存失效，未运行架构依赖（L_D/L_G）分析
