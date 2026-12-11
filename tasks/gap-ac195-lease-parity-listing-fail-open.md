---
id: gap-ac195-lease-parity-listing-fail-open
title: AC-195 判据的 resident-idle leg (8) 被 session-hosts dsh 列表面过滤带红：恢复「无 session
  行时 hosts 照列」fail-open 后，租约对照三文件判据全绿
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
goal_ac: AC-195
---
## Proposal

**这条是什么。** AC-195（GOAL-015）的判据逐字要求三个文件一起跑并全绿：`server/modules/providers/tests/claude-activity-lease-parity.test.ts`（租约推导逐帧对照本体）、`server/modules/providers/tests/claude-resident-idle.test.ts`、`server/modules/providers/tests/claude-background-work.test.ts`。它断言的租约保证本身没有回归：本轮在干净树（HEAD `a13d0a85a`）单独跑 parity 文件得 `tests 6 / pass 6 / fail 0`，AC1/AC2、AC4、AC5、AC6、AC7、AC3/AC8 全 ✔。红的是判据的「既有行为不变」那条腿——resident-idle 的 leg (8)「REST listing 报告 held work」在「host 关闭前必须在 listing 里」这一步拿到 `null`。

**本轮实测（2026-12-11，干净树，判据命令原样）。** 三文件命令 exit 1：

```
✖ resident idle ceiling: held work defers the close and the REST listing reports it
  AssertionError [ERR_ASSERTION]: the host is in the listing before it closes
      at claude-resident-idle.test.ts:1064:14
idle (8) before-close status=200 closeReason=undefined state=undefined
ℹ tests 17 / pass 16 / fail 1        （resident-idle 文件）
```

**根因（机制，不是症状）。** 提交 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11）把 `server/modules/session-hosts/session-hosts.routes.ts` 的 `answer()` 的 hosts 半边改成：`sessionRows = rows().filter(dsh 归属)`，`visibleSessionIds` 只由这批**已过滤**的行构造，`shownHosts` 要求 host 至少有一个 binding 落在 `visibleSessionIds` 里（现 `:470-500`）。leg (8) 只用 manager 挂路由——`claude-resident-idle.test.ts:1038` 是 `createSessionHostsRouter({ sessionHostManager: leg.manager })`，**不传 `listSessions`**（全文件仅此一处构造，无 `listSessions` 字样）⇒ `rows()` 返回 `[]` ⇒ `visibleSessionIds` 为空 ⇒ 所有 host 被丢弃，包括刚启动的那个。`server-hosts` 路由自身的 seam 注释（`:374`）仍写着「`listSessions` 缺席 ⇒ 该 listing 不报告 sessions」，hosts 半边与 session 行无关；`8646ec7e0` 把两个半边耦合在了一起。

**为什么既有 done 任务不算「修过但没守住」的重复立案。** `gap-activity-lease-parity`（done，claimed AC-195）交付的 lease deriver 与 parity 判据仍在且全绿（本轮 6/6）。它没有错；是 AC 达成**之后**另一个模块的改动（`8646ec7e0`）把判据的第三条腿带红。因此按「AC 必须现在为真」立案新任务，并把本条要补的是**判据命令整体回绿**，不是重做租约推导。

**已证修复足够（本轮诊断臂）。** 临时按下面「要交付」的 fail-open 形状改 `answer()`（一次 `allRows = rows()`；`byId`；binding 无对应行 ⇒ 可见；非 dsh 行 ⇒ 可见；dsh 行 ⇒ 仅当 `callerUserId` 为数字且等于 `ownerUserId`），三文件判据 **exit 0**，leg (8) 读数变为：

```
idle (8) before-close status=200 closeReason=null state=idle
idle (8) after-close status=200 closeReason=idle state=closed hostId=host-…
ℹ tests 17 / pass 17 / fail 0
```

随后 `git checkout -- server/modules/session-hosts/session-hosts.routes.ts` 还原，诊断不留痕。⇒ 本条的残余产品改动与下面命名的 peer 是**同一处**；若 peer 先落地，本条只需复跑与取证；若 peer 未落地或落地后仍红，本条按同一契约做最小修复。

<!-- dedup-ref --> **机制去重与合并候选（本轮实测）。** `task-granularity-advice.js --touches server/modules/session-hosts/session-hosts.routes.ts --touches <两个 AC-195 判据文件> --json` 返回 `peers=[{id: gap-ac237-restore-host-listing-without-session-rows, status: ready, sharedFiles:[session-hosts.routes.ts]}]`；那条任务与此处根因、契约、改法完全相同，但它 top-level 认领的是 `goal_ac: AC-237`（其判据是它自己的 17 个文件），**不认领 AC-195**，也不跑本条的三文件命令。决定：**separate**——本条独立立案以给 AC-195 一个 `goal_ac` 认领者，并 `depends_on` 该 peer 串行化同一文件；不把 AC-195 折进 AC-237（那会让驱动下一轮看不到 AC-195 的 in-flight 认领者），也不重复写第二份修复。peer 落地后若 `lifecycle-mode.test.ts` (4a) 与 `session-hosts-routes.test.ts` 的 hosts 臂全绿，本条零产品改动即可交付。

**要交付。** 按下列顺序：

1. 确认 peer 已落地的 fail-open 契约是活的：`session-hosts.routes.ts` 的 `answer()` 里 hosts 可见性只由「已知且属于另一用户的 dsh 行」排除，未知行 fail-open；`sessions[]` 半边仍做 caller-scope 过滤（另一用户的 dsh 行不得出现）。**不得**为了通过判据删掉 dsh 用户作用域，**不得**新增第二次 `rows()` 读取或模块级 mutable state。
2. 复跑 AC-195 判据原文（三文件一起），要求 exit 0 且 `fail 0`；贴原始汇总与 leg (8) 的 `before-close` / `after-close` console 行。
3. 若 peer 落地后判据仍红：只在 `server/modules/session-hosts/session-hosts.routes.ts` 做上面第 1 条的最小修复（`allRows` 一次读取 + `byId` + 三档谓词），然后回到第 2 条。**不改三个 AC-195 判据文件**；若 peer 没有留下 hosts 可见性回归臂，可把一条「不传 `listSessions` 时 live host 仍在 `hosts[]`」的臂补进 `session-hosts-routes.test.ts`（该文件不在 AC-195 判据内，允许改）。
4. 回归面：`session-hosts-routes.test.ts` 与 `lifecycle-mode.test.ts` 仍全绿（保住 dsh 作用域与 (4a)）；`npm run typecheck` 退出 0。

**非目标。** 不改租约推导路径（`claude-host-driver.provider.ts`、`deriveHeldWorkLeases`）；不改 AC-195 的三个判据文件；不动 AC-237 的 17 文件；不重定义 dsh 作用域语义；不新增 REST/WS 字段。

## AC

- [x] AC1 判据回绿：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-activity-lease-parity.test.ts server/modules/providers/tests/claude-resident-idle.test.ts server/modules/providers/tests/claude-background-work.test.ts` 退出 **0**，stdout 中三个文件的汇总均为 `fail 0`；Evidence 贴命令、raw 汇总行与退出码。
- [x] AC2 leg (8) 的 listing 内容是实的：同一次运行的 console 出现 `idle (8) before-close status=200 closeReason=null state=idle` 与 `idle (8) after-close status=200 closeReason=idle state=closed hostId=host-…`（关闭前 host 在 listing 中、保留窗口内 closed host 仍可读）；不是 handler 调用计数。
- [x] AC3 fail-open 契约逐字在位：静态读 `server/modules/session-hosts/session-hosts.routes.ts` —— `answer()` 内 `rows()` 只调用**一次**；未知 binding ⇒ 可见；非 dsh 行 ⇒ 可见；dsh 行 ⇒ 仅当 `typeof callerUserId === 'number' && ownerUserId === callerUserId`；`sessions[]` 仍按 caller scope 过滤。Evidence 贴相关行的 `git diff` 片段（若 peer 已落地则贴其落地后的当前行）。
- [x] AC4 回归面：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts` 退出 **0**，`fail 0`；dsh 作用域臂（另一用户的行/host 不可见）仍绿。
- [x] AC5 判据文件未被改写：`git diff --stat "$(git merge-base HEAD develop)...HEAD" -- server/modules/providers/tests/claude-activity-lease-parity.test.ts server/modules/providers/tests/claude-resident-idle.test.ts server/modules/providers/tests/claude-background-work.test.ts` 输出为空（三个文件零改动）。
- [x] AC6 静态门：`npm run typecheck` 退出 0；`npm run lint` 退出 0。

## DoD

- 判据命令在交付树上**原样** exit 0，且证据是原始 stdout/退出码，不是「测试存在」的转述；三个文件的汇总行同时可见。
- leg (8) 是真实对象被真实路由操作：`GET /api/session-hosts` 经真实 `express` 路由与真实 `SessionHostManager` 读回 host 对象，关闭前与保留窗口内各一次读数；只跑单文件不够，必须与 AC1 的三文件同轮。
- 逐帧租约对照在同轮里仍全绿（AC1/AC2…AC7 行可见）：证明确实是相邻模块的 listing 契约回归被修复，而不是租约保证被放宽。
- 若本条做了产品改动：只落在 `server/modules/session-hosts/session-hosts.routes.ts`（以及可选的 `session-hosts-routes.test.ts` 回归臂），且 `git diff` 与上面契约逐条对得上。

## Evidence

实施树：worktree `gap-ac195-lease-parity-listing-fail-open`，分支 `task/gap-ac195-lease-parity-listing-fail-open`，基线 develop `8952aac56`。peer `gap-ac237-restore-host-listing-without-session-rows` 已 done，其 fail-open 修复已在 develop `dc030189a`（`fix: restore DSH owner-scoped sync and host listing`）落地 ⇒ 本任务**零产品改动**，只做判据复跑与取证；分支相对 develop 的唯一提交是 task 文件的取证更新。

AC1（判据原文，三文件同轮）：

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-activity-lease-parity.test.ts server/modules/providers/tests/claude-resident-idle.test.ts server/modules/providers/tests/claude-background-work.test.ts
EXIT=0
✔ AC1/AC2: the derived leases equal the driver reading at every event
✔ AC4: the cron list (recurring + wakeup) and the inferred tool-call lease agree
✔ AC5: the monitor lease disappears on both paths at the stop event
✔ AC6: nested tasks both hold, and the child terminal removes only the child
✔ AC7: a list that stops naming an id drops it on both paths, and the cron keeps its expiry
✔ AC3/AC8: two derivation false forms each red the parity at their own event
（background-work 10 条 ✔；resident-idle 1 条 ✔）
ℹ tests 17
ℹ pass 17
ℹ fail 0
```

三文件同轮汇总为 `tests 17 / pass 17 / fail 0`；parity 6 条全 ✔（逐帧租约对照未被放宽）。

AC2（同一次运行的 console 原文）：

```
idle (8) before-close status=200 closeReason=null state=idle
idle (8) after-close status=200 closeReason=idle state=closed hostId=host-aea0e71a-d4d7-46dc-89b4-f6921e087d18
```

DoD 真实路由：`server/modules/providers/tests/claude-resident-idle.test.ts:1032-1074` 用真实 `express()` + `createSessionHostsRouter({ sessionHostManager: leg.manager })`（真实 `SessionHostManager`）+ `app.listen(0,'127.0.0.1')`，两次真实 `fetch('GET /api/session-hosts')`：关闭前读回 host，`clock.advance(RESIDENT_IDLE_TIMEOUT)` 后在保留窗口内再读回 closed host。与 AC1 三文件同轮。

AC3（peer 已落地，本分支 routes 文件相对 develop 零 diff，贴当前行）：

```
473:    const allRows = rows();
474:    const sessionRows = allRows.filter((session) => (
475:      session.provider !== 'dsh' || (
476:        typeof options.callerUserId === 'number'
477:        && session.ownerUserId === options.callerUserId
478:      )
479:    ));
480:    const rowsById = new Map(allRows.map((session) => [session.appSessionId, session]));
483:    const bindingVisibleToCaller = (sessionId: string): boolean => {
484:      const row = rowsById.get(sessionId);
485:      if (!row || row.provider !== 'dsh') return true;
486:      return typeof options.callerUserId === 'number' && row.ownerUserId === options.callerUserId;
487:    };
...
507:    const shownHosts = hosts.filter((host) => {
508:      if (holding !== undefined && !host.bindings.has(holding)) return false;
509:      return [...host.bindings.keys()].some(bindingVisibleToCaller);
510:    });
```

`grep -n "rows()"` 只命中 `473` 一处；未知 binding（`!row`）⇒ true；非 dsh 行 ⇒ true；dsh 行 ⇒ 仅 owner；`sessions[]` 由 474-479 的 caller-scope 过滤后的 `sessionRows` 生成。

AC4（回归面）：

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts
EXIT=0
✔ (4a) start really starts the injected driver and the host appears in the listing
isProcessing codex=true claude=false hosts=2
dsh-other-user hosts=0
dsh-owner hosts=1
non-dsh-row hosts=1
missing-row hosts=1
ℹ tests 20
ℹ pass 20
ℹ fail 0
```

AC5（三个判据文件零改动）：

```
$ git diff --stat "$(git merge-base HEAD develop)...HEAD" -- server/modules/providers/tests/claude-activity-lease-parity.test.ts server/modules/providers/tests/claude-resident-idle.test.ts server/modules/providers/tests/claude-background-work.test.ts
（输出为空）
```

复跑时 `git status --short` 同时为空（交付树干净；本任务 delta 仅 tasks/<id>.md 的取证提交）。

AC6（静态门）：

```
$ npm run typecheck   → EXIT=0（tsc --noEmit × tsconfig.json / server/tsconfig.json / scripts/tsconfig.json）
$ npm run lint        → EXIT=0（仅既有 warning，无 error）
```

ADR-007 暗轴记录：

- L_D code:doc（本任务分支相对 develop）：code_added=0 code_removed=0 doc_added=0 doc_removed=0 ratio=0
该轴仍暗,理由:本任务零产品代码改动（fail-open 契约由 peer gap-ac237 在 develop dc030189a 落地），不新增包/关系，无独立 L_G archguard 读数需要记录

## Touches

- tasks/gap-ac195-lease-parity-listing-fail-open.md (self)
- server/modules/session-hosts/session-hosts.routes.ts
- server/modules/session-hosts/tests/session-hosts-routes.test.ts
- server/modules/providers/tests/claude-resident-idle.test.ts
- server/modules/providers/tests/claude-activity-lease-parity.test.ts
