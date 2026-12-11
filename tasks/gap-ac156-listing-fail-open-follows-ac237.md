---
id: gap-ac156-listing-fail-open-follows-ac237
title: AC-156 判据被 session-hosts dsh 列表面过滤带红（3/11）：等 AC-237 fail-open 落地后按原命令复跑回绿，不弱化判据
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-ac237-restore-host-listing-without-session-rows
goal_ac: AC-156
---
## Proposal

**这条是什么。** AC-156 的判据（`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts`，命令逐字含文件路径、无 glob）本轮在仓库根（branch `author`，HEAD `81842c047`，`git status --porcelain` 仅 `?? .agents/review/`）直跑 exit **1**：`tests 11 / pass 8 / fail 3`。三条红都是断言红、`hosts=[]`：

```
✖ AC3/AC4: two hosts — one run in flight and one whose turn ended while its run is still held
  the listing is missing the Claude host … (isProcessing=false) — hosts=[]
✖ AC5: a closed host is readable inside the retention window and gone after it
  the just-closed host is missing from the listing inside its retention window (hosts=0)
✖ AC6: the listing is JSON, enveloped, and every host carries exactly the declared keys
  the shape is read off an empty list otherwise
```

**根因（机制，不是症状；与 AC-237 同一处）。** 提交 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11）把 `server/modules/session-hosts/session-hosts.routes.ts` 的 `answer()` hosts 半边改成先 `sessionRows = rows().filter(...)`、再 `visibleSessionIds = new Set(...)`、最后 `shownHosts = hosts.filter(host => 至少一个绑定的 appSessionId ∈ visibleSessionIds)`（现 `:476-500`）。`rows()` 是 `listSessions?.() ?? []`；AC-156 的判据按 AC 原样只把 manager 传给 `createSessionHostsRouter({ sessionHostManager })`，`listSessions` 缺席 ⇒ 可见集合为空 ⇒ 每条 host 都被丢。本轮探针实测：manager 侧 `trackPerRunTurn` 已写入 codex(busy)/claude(lingering) 两条（`hosts.size=2`），`snapshot()` 返回两条，但 HTTP 响应 `hosts=[]` —— 丢失点在路由的可见性过滤，不在宿主层、不在 run 表，也不是此前台账里的 undici bad-port 抽签（本次是稳定断言红，不是 fetch 失败）。

**为什么早先的「已修」没兜住。** AC-156 的实现落地时是对的（`ac0feb86 feat(session-hosts): serve the host listing over GET /api/session-hosts`，判据曾长期绿）；GOAL-012 于 2026-09-27 achieved 后离开 reverify scope，判据不再逐轮复跑，而 `8646ec7e0` 属于另一条 goal、其 Touches/scoped 测试不含本判据文件 ⇒ 回归静默。此前 claiming AC-156 的 done 任务 `gap-ac156-criterion-ledger-red-is-undici-bad-port-lottery` 归因的是 2026-10-06 的 undici bad-port 抽签（当时净树 7/7 绿），与本次「断言红 + hosts=[]」不是同一机制，不能复用。

**修法已有在飞 owner，本条不重复实现。** `gap-ac237-restore-host-listing-without-session-rows`（`status: ready`，`goal_ac: AC-237`）已认领这处产品修复，修复 commit `48bce117a` 实际存在（分支 `task/gap-ac237-restore-host-listing-without-session-rows`，worktree 已 merge develop 到 `e965c26eb`），做法正是：`rows()` 只读一次 ⇒ 建 `rowsById` ⇒ `bindingVisibleToCaller` 只对**已知 dsh 行且 owner 不匹配**隐藏，未知行与非 dsh 行 fail-open ⇒ `shownHosts` 用该谓词。本轮在该 worktree 直跑 **AC-156 的原命令**：exit **0**，`tests 11 / pass 11 / fail 0`，并读到 `isProcessing codex=true claude=false hosts=2`、`in-window=1 closeReason=turn-complete`、`dsh-other-user hosts=0 / dsh-owner hosts=1 / non-dsh-row hosts=1 / missing-row hosts=1`。该任务当前未落地（worker exited-not-landed，blocker 是全量 suite 的全局棘轮红），所以 AC-156 现在仍为假。

**要交付。** 本条认领 AC-156（驱动下一轮按顶层 `goal_ac` 找 in-flight 认领者；不立案则每轮无认领者）。若 peer 先落地：本条**零产品改动**，只在合并后的树上按原命令复跑、贴读数、翻绿。若 peer 未落地或落地后仍红：在 `session-hosts.routes.ts` 做与 AC-237 逐字相同的最小 fail-open 修复（不删 dsh 用户作用域、不新增第二次 `rows()` 读取、不新增模块级 mutable state），并在同一判据文件补 fail-open/dsh/一次读取三条回归臂。

<!-- dedup-ref --> **机制去重与合并候选（本轮实测）。** `grep -rl "goal_ac: AC-156" tasks/` 只命中两条 `done`：`gap-session-hosts-rest-list-endpoint`（落地的端点）与 `gap-ac156-criterion-ledger-red-is-undici-bad-port-lottery`（undici 归因），**无在飞 AC-156 认领者**。`task-granularity-advice.js --touches server/modules/session-hosts/session-hosts.routes.ts --touches server/modules/session-hosts/tests/session-hosts-routes.test.ts --json` 返回 peers=[`gap-ac165-resident-idle-listing-fail-open`(todo), `gap-ac195-lease-parity-listing-fail-open`(todo), `gap-ac237-restore-host-listing-without-session-rows`(ready)]、mentions=[`gap-ac164-listing-fixture-missing-session-row-seam`(ready)]，全部声明同一产品文件。决定 **separate**，与 AC-165/AC-195 对 AC-237 同构：AC-237 拥有产品修复（AC-237 的 goal），AC-165/AC-195/本条各自拥有**另一个 goal 的判据**——驱动按各自的 `goal_ac` 找认领者，合并会让 AC-156 每轮无认领者。本条以顶层 `depends_on: gap-ac237-restore-host-listing-without-session-rows` 串行化同一文件；peer 落地则本条只复跑取证，peer 未落地才做 fallback 修复。另：`gap-ac164` 是「让夹具照生产接线重建 listing」的相反方向（它是给夹具补 reader），与本条「无 reader 也必须列出 host」是同一回归的两侧但交付物不同，不合并。

## Plan

1. 开工时确认 `gap-ac237-restore-host-listing-without-session-rows` 是否已落地（`done` 且修复进入 develop）：`git log --oneline -- server/modules/session-hosts/session-hosts.routes.ts` 找 `48bce117a`（或等价 commit）并 `grep -n bindingVisibleToCaller` 确认。
2. 建隔离 worktree（起点 = 开工时 develop），确认 `git status --porcelain` 空；在净树直跑 AC-156 判据并抄读数（若 peer 已落地应已绿；若仍红则记下 `hosts=` 读数）。
3. **Peer 已落地且判据绿**：产品代码零改动，直接进入第 5 步取证。
4. **Peer 未落地/仍红**：做最小 fail-open 修复（`rows()` 一次 ⇒ `rowsById` ⇒ `bindingVisibleToCaller`：无行/非 dsh ⇒ true，dsh ⇒ 仅 `typeof callerUserId === 'number' && ownerUserId === callerUserId`；`shownHosts` 用 `[...bindings.keys()].some(...)`；`sessions[]` 半边与 `canAccessSession` 不变）。若判据文件还没有 fail-open/dsh/一次读取三条臂，补在这一个文件里（不新建文件、不删既有 11 条）。
5. 负控制：把 `shownHosts` 临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态 ⇒ AC3/AC4 必须红（`hosts=[]`）；抄逐字失败行，`git checkout --`/备份还原后复跑 exit 0。
6. `npm run typecheck`、`npm run lint`；跑同模块兄弟 `session-host-bindings.test.ts`、`session-host-lifecycle.test.ts`、`lifecycle-mode.test.ts` 与 dsh 邻居 `server/modules/providers/tests/dsh-read-facets.test.ts`，确认没红。
7. 写完成记录：直测红态（exit 1 / pass 8 / fail 3）、机制与 blame、peer 落地 commit 或 fallback diff、负控制读数、复跑绿读数。

## AC

- [x] AC1 判据回绿：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts` 在交付树上退出 **0** 且 stdout 含 `ℹ fail 0`；Evidence 贴原命令、raw 汇总行与退出码，并贴落地前红态 `tests 11 / pass 8 / fail 3`。
- [x] AC2 原红三条是实的：同一运行 console 出现 `isProcessing codex=true claude=false hosts=2`、`in-window=1 closeReason=turn-complete`、`after-window=0`，以及 AC6 的 `keys=` 键集行；都是 hosts 数组内容读数，不是 handler 调用计数。
- [x] AC3 判据不弱化：既有 11 条用例逐字保留（允许新增臂，不允许删除/放宽/改名）；`git diff --stat` 对判据文件只有新增行；(1) 401 + 未挂载邻居 200 text/html、(2) lingering 可见、(3) 保留窗口、(4) 键集断言仍全绿。
- [x] AC4 机制在位 + 负控制：静态读 `session-hosts.routes.ts` 的 `answer()` —— `rows()` 只调用一次，`shownHosts` 只排除「已知且属于另一用户的 dsh 行」；临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态 ⇒ AC3/AC4 必须红（`the listing is missing the Claude host … hosts=[]`），还原后复跑 exit 0。Evidence 贴变异 diff、逐字失败行与恢复命令。
- [x] AC5 dsh 作用域未回退：同一文件内 `dsh-other-user hosts=0`、`dsh-owner hosts=1`、`non-dsh-row hosts=1`、`missing-row hosts=1` 四条读数在案（peer 已落地则引用其臂，未落地则由本条补臂）。
- [x] AC6 回归面：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-host-bindings.test.ts server/modules/session-hosts/tests/session-host-lifecycle.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts` 退出 **0**、`fail 0`；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-read-facets.test.ts` 退出 **0**。
- [x] AC7 静态门：`npm run typecheck` 退出 0；`npm run lint` 退出 0。
- [x] AC8 改动面与如实登记：`git diff --stat` 只含 Touches 列出的文件（peer 已落地 ⇒ 产品文件与判据文件均零改动）；完成记录写明直测读数、`8646ec7e0` blame、peer 落地 commit 或 fallback diff、负控制读数，以及「早先 done 的 undici 归因任务为何与本次无关」。

## DoD

判据原命令（逐字、无 glob）在交付树上退出 0 且 `fail 0`，证据是原始 stdout/退出码与本轮红态读数，不是「测试存在」的转述。AC3/AC4 的 lingering 宿主是真实 `express` + 真实 `authenticateToken` + 真实 `SessionHostManager` 经 HTTP 读回的宿主对象（`state=lingering`、`isProcessing=false`、`hosts=2`），关闭窗口靠注入钟而不是 sleep。若 peer `gap-ac237` 已落地：本任务产品 diff 为空即可接受，Evidence 写明 peer 的落地 commit 与判据文件零改动；若本任务做 fallback：diff 只限 `session-hosts.routes.ts` 与同文件回归臂，dsh 两用户臂仍绿，判据既有 11 条一字未放宽。完成后驱动器下一轮经 `goal_ac: AC-156` 复跑时由红翻绿。

## Evidence（本轮交付，2026-12-12）

交付树：worktree `/data/home/yale/work/claudecodeui-worktrees/gap-ac156-listing-fail-open-follows-ac237`，基线 develop `398feed60`，`git status --porcelain` 空，`git diff --stat develop` 空。Peer `gap-ac237-restore-host-listing-without-session-rows` 已 `status: done`，且修复 `dc030189a`（fix: restore DSH owner-scoped sync and host listing）是 develop 祖先（`git merge-base --is-ancestor dc030189a develop` = 真）。故本任务**零产品改动**：Touches 里的产品文件与判据文件均无 delta。

AC1（判据回绿，原命令逐字）：
`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts`
exit 0 → `ℹ tests 11 / ℹ pass 11 / ℹ fail 0`。落地前红态（同一命令）：exit 1 → `ℹ tests 11 / ℹ pass 8 / ℹ fail 3`；三条红为 AC3/AC4（`AssertionError [ERR_ASSERTION]: the listing is missing the Claude host … (isProcessing=false) — hosts=[]`）、AC5（`the just-closed host is missing from the listing inside its retention window (hosts=0)`）、AC6（`the shape is read off an empty list otherwise`）。

AC2（原红三条是实的，console 读数，均为 hosts 数组内容，非 handler 调用计数）：
```
isProcessing codex=true claude=false hosts=2
in-window=1 closeReason=turn-complete hosts=1
after-window=0 advance=300000
keys=bindings,closeDetail,closeReason,hostId,mode,pid,provider,startedAt,state
```

AC3（判据不弱化）：既有 11 条用例逐条保留；`git diff --stat develop` 为空（peer 已落地 ⇒ 判据文件零改动），无删除/放宽/改名；401 + 未挂载邻居 200、(2) lingering 可见、(3) 保留窗口、(4) 键集断言全绿（11/11）。

AC4（机制在位 + 负控制）：
- 静态读数 `grep -n`：`473: const allRows = rows();`（唯一一次读取）、`483: const bindingVisibleToCaller`、`509: return [...host.bindings.keys()].some(bindingVisibleToCaller);`；`shownHosts` 只排除「已知且属于另一用户的 dsh 行」，未知/非 dsh 行 fail-open。
- 负控制：把 `shownHosts` 临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态，变异 diff：
```diff
     const holding = options.holding;
+    const visibleSessionIds = new Set(sessionRows.map((session) => session.appSessionId));
     const shownHosts = hosts.filter((host) => {
       if (holding !== undefined && !host.bindings.has(holding)) return false;
-      return [...host.bindings.keys()].some(bindingVisibleToCaller);
+      const visibleBindings = [...host.bindings.keys()].filter((sessionId) => visibleSessionIds.has(sessionId));
+      return visibleBindings.length > 0;
     });
```
  逐字失败行：`isProcessing codex=true claude=false hosts=0`；`✖ AC3/AC4: two hosts — one run in flight and one whose turn ended while its run is still held` → `AssertionError [ERR_ASSERTION]: the listing is missing the Claude host … (isProcessing=false) — hosts=[]`；`✖ AC5 … (hosts=0)`；`ℹ tests 11 / pass 8 / fail 3`（exit 1）。恢复命令：`cp /tmp/ac156-routes.fixed.ts <wt>/server/modules/session-hosts/session-hosts.routes.ts`（`diff -q` byte-identical，sha256 `4413fb0e33775696c4c2ca3598bc7829891817321fa22e18a3d5bf001778d99f`）；恢复后复跑 exit 0 → 11/11。

AC5（dsh 作用域未回退，同一判据文件 console 读数）：
```
dsh-other-user hosts=0
dsh-owner hosts=1
non-dsh-row hosts=1
missing-row hosts=1
```

AC6（回归面）：
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-host-bindings.test.ts server/modules/session-hosts/tests/session-host-lifecycle.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts` exit 0 → `ℹ tests 23 / ℹ pass 23 / ℹ fail 0`。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-read-facets.test.ts` exit 0 → `ℹ tests 13 / ℹ pass 13 / ℹ fail 0`。

AC7（静态门）：`npm run typecheck`（`tsc --noEmit` × frontend/server/scripts 三段）exit 0；`npm run lint` exit 0（仅既有 warning，无 error）。

AC8（改动面与如实登记）：`git diff --stat develop` 为空——peer 已落地，产品文件与判据文件均零改动；本任务 delta 仅 `tasks/gap-ac156-listing-fail-open-follows-ac237.md` 自身（其 `## Touches` 已声明）。直测读数、`8646ec7e0` blame、peer 落地 commit `dc030189a`、负控制读数见上。早先 done 的 `gap-ac156-criterion-ledger-red-is-undici-bad-port-lottery` 归因的是 2026-10-06 的 undici bad-port 抽签（fetch 失败、净树 7/7 绿），与本次「断言红 + hosts=[]」不是同一机制：本次丢失点在路由的可见性过滤（`visibleSessionIds` 为空），与网络层抽签无关。

ADR-007 暗轴记录：
- L_D code:doc (this task, peer landed ⇒ zero product delta): code_added=0 code_removed=0 doc_added=0 doc_removed=0 ratio=0.0
- 该轴仍暗,理由:本任务在 peer 修复落地后只复跑判据取证，未新增包/关系，无独立 archguard token 读数；代码/文档 delta 已用上面的 L_D 数值记录。

## Touches

- tasks/gap-ac156-listing-fail-open-follows-ac237.md (self)
- server/modules/session-hosts/tests/session-hosts-routes.test.ts（判据；peer 已落地时要求零改动，只在 peer 未补臂时新增回归臂）
- server/modules/session-hosts/session-hosts.routes.ts（仅 fallback：peer 修复未落地或落地后仍红时）