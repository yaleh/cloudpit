---
id: gap-ac165-resident-idle-listing-fail-open
title: AC-165 判据 resident-idle leg (8) 被 session-hosts dsh 列表面过滤带红：等 AC-237
  fail-open 落地后复跑判据回绿，不弱化判据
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
goal_ac: AC-165
---
## Proposal

**这条是什么。** AC-165 的判据（`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-idle.test.ts`）本轮在仓库根直跑 exit **1**，唯一红点是 leg (8)：

```
✖ resident idle ceiling: held work defers the close and the REST listing reports it
  AssertionError [ERR_ASSERTION]: the host is in the listing before it closes
      at claude-resident-idle.test.ts:1064:14
idle (8) before-close status=200 closeReason=undefined state=undefined
ℹ tests 1 / pass 0 / fail 1
```

这是本轮直接测量的红，不是台账尾巴。判据别的七条 leg 仍全绿（leg (1)–(7) 的 console 读数都在）。

**根因（机制，不是症状）。** 提交 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11）把 `server/modules/session-hosts/session-hosts.routes.ts` 的 `answer()` hosts 半边改成 `const sessionRows = rows().filter(...)`（:470）/ `const visibleSessionIds = new Set(sessionRows.map(...))`（:476）/ `const shownHosts = hosts.filter(host => [...host.bindings.keys()].filter(id => visibleSessionIds.has(id)).length > 0)`（:496-500）。判据 leg (8) 按既有契约只用 manager 挂路由：`claude-resident-idle.test.ts:1038` 是 `createSessionHostsRouter({ sessionHostManager: leg.manager })`，不传 `listSessions`；而 `listSessions` 缺席时 `rows()` 返回 `[]`（seam 注释 `:374-375` 原文「absent means the listing reports no sessions」），于是 `visibleSessionIds` 为空 ⇒ 包括刚启动的宿主在内全部被丢。这违反同文件 `:365-368` 写明的 seam 契约：「the listing router (which never reads a session) constructible with the manager alone, which is how the routes criterion and the resident criterion both mount it」。生产 `server/index.ts:2109` 总传 `listSessions`，所以线上未变盲；红的是「无 session 行时 hosts 仍如实列出」这一既有契约。

**为什么既有 done 任务不算「已修」，而算「修过但没守住」。** `gap-claude-resident-idle-close`（done，claimed AC-165）在 2026-09-27 交付时 leg (8) 与全部判据刷绿；本次红是此后另一个模块（`session-hosts.routes.ts`，不在该任务改动面）把判据的 REST 腿带红。租约对账与 driver 逻辑本身未回归（AC-195 的 parity 判据本轮 6/6 绿）。按「AC 必须现在为真」重新立案。

<!-- dedup-ref --> **机制去重与合并候选（本轮实测）。** `task-granularity-advice.js --touches server/modules/session-hosts/session-hosts.routes.ts --touches server/modules/providers/tests/claude-resident-idle.test.ts --touches server/modules/session-hosts/tests/session-hosts-routes.test.ts --json` 返回 peers=[`gap-ac195-lease-parity-listing-fail-open`(todo), `gap-ac237-restore-host-listing-without-session-rows`(ready)]，二者都声明同一产品文件。决定 **separate**：`gap-ac237` 拥有产品修复（goal_ac: AC-237），`gap-ac195` 跑同一 leg (8) 的三文件命令（goal_ac: AC-195），但二者都不认领 AC-165；驱动下一轮按 `goal_ac: AC-165` 找 in-flight 认领者，不立案就每轮无认领者。处理方式与 AC-195 对 AC-237 同构：本条以顶层 `depends_on: gap-ac237-restore-host-listing-without-session-rows` 串行化同一文件；peer 落地则本条**零产品改动**，只复跑与取证；peer 未落地或落地后仍红，才在 `session-hosts.routes.ts` 做与 AC-195 契约逐字相同的最小 fail-open 修复（不删 dsh 用户作用域、不新增第二次 `rows()` 读取、不新增模块级 mutable state）。

**要交付。**
1. 确认 fail-open 契约活着：`answer()` 里 `rows()` 只读一次；未知 binding ⇒ 可见；非 dsh 行 ⇒ 可见；dsh 行 ⇒ 仅当 `typeof callerUserId === 'number' && ownerUserId === callerUserId`；`sessions[]` 半边仍按 caller scope 过滤。
2. 原命令复跑 AC-165 判据，要求 exit 0 / `fail 0` / `elapsed < 60_000`，并贴 leg (8) 的 before/after 两行读数。
3. **不改判据文件**：`git diff` 对该文件为空 —— 不得把 leg (8) 改成传 `listSessions` 来自证。
4. 回归面：`session-hosts-routes.test.ts` 与 `lifecycle-mode.test.ts` 全绿，dsh 两用户臂（另一用户的行/host 不可见、owner=调用者可见）仍绿。
5. `npm run typecheck` / `npm run lint` exit 0。

**非目标。** 不改租约推导与 driver（`claude-host-driver.provider.ts`、`deriveHeldWorkLeases`）；不重定义 dsh 作用域语义；不新增 REST/WS 字段；不改 AC-237 的 17 个判据文件；不重做 AC-195 的三文件判据。

## AC

- [x] AC1 判据回绿：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-idle.test.ts` 退出 **0**，stdout 含 `fail 0` 与 `elapsed=<n>ms` 且 `< 60000`；Evidence 贴命令、raw 汇总行与退出码。
- [x] AC2 leg (8) 是实的：同一运行 console 出现 `idle (8) before-close status=200 closeReason=null state=idle` 与 `idle (8) after-close status=200 closeReason=idle state=closed hostId=host-…`；是 hosts 数组内容读数，不是 handler 调用计数。
- [x] AC3 判据文件零改动：`git diff --stat "$(git merge-base HEAD develop)...HEAD" -- server/modules/providers/tests/claude-resident-idle.test.ts` 输出为空。
- [x] AC4 机制在位 + 负控制：静态读 `server/modules/session-hosts/session-hosts.routes.ts` —— `answer()` 内 `rows()` 只调用一次，`shownHosts` 只排除「已知且属于另一用户的 dsh 行」；临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态 ⇒ leg (8) 必须红（`the host is in the listing before it closes`），`git checkout --` 还原后复跑 exit 0。Evidence 贴变异 diff、逐字失败行与恢复命令。
- [x] AC5 回归面：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts` 退出 **0**、`fail 0`；另一用户 dsh 行/host 不可见、owner=调用者可见的臂仍绿。
- [x] AC6 静态门：`npm run typecheck` 退出 0；`npm run lint` 退出 0。

## DoD

- 判据命令在交付树上原样 exit 0，证据是原始 stdout/退出码，不是「测试存在」的转述。
- leg (8) 是真实对象被真实路由操作：真实 `express` + 真实 `SessionHostManager` 经 HTTP 读回 host 对象，关闭前 `closeReason=null`，注入钟拨过 24 小时后同一宿主 `closeReason=idle/state=closed`；只跑单文件不够。
- 判据文件逐字未改（`git diff` 空）：AC-165 由修 listing 契约变真，而不是教判据换一个 seam 自证。
- 若 peer `gap-ac237` 已落地修复：本任务产品 diff 为空即可接受，Evidence 写明 peer 的落地 commit；若本任务做了 fallback 修复：diff 仅限 `session-hosts.routes.ts`（+ 可选的 `session-hosts-routes.test.ts` fail-open 回归臂），且 dsh 作用域两用户臂仍绿。

## Evidence

**AC1 — 判据回绿（交付树；peer `dc030189a` 已在 develop）。** 命令：
`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-idle.test.ts`
退出码 **0**；原始汇总行：
```
idle elapsed=70ms
ℹ tests 1
ℹ pass 1
ℹ fail 0
ℹ duration_ms 4445.102808
```
复跑第二次 `idle elapsed=65ms`，仍 `< 60000`。

**AC2 — leg (8) 内容读数。** 同一运行 console 逐字：
```
idle (8) before-close status=200 closeReason=null state=idle
idle (8) after-close status=200 closeReason=idle state=closed hostId=host-ff334a5f-6633-4f25-bf22-d24a925e0cc9
```
由真实 `express` + 真实 `SessionHostManager` 经 HTTP 读回的 `hosts` 数组内容（`before.host`/`after.host`），不是 handler 调用计数。

**AC3 — 判据文件零改动。** `git diff --stat "$(git merge-base HEAD develop)...HEAD" -- server/modules/providers/tests/claude-resident-idle.test.ts` 输出为空，exit 0。

**AC4 — 机制在位 + 负控制。**
静态：`grep -n "rows()" server/modules/session-hosts/session-hosts.routes.ts` 只有 `473:    const allRows = rows();`（`answer()` 内一次读取）；`shownHosts` 用 `bindingVisibleToCaller`：未知行/非 dsh ⇒ `true`，dsh ⇒ 仅当 `callerUserId` 匹配 `ownerUserId`。
负控制变异（临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态）的逐字 diff：
```diff
@@ -504,9 +504,10 @@ export function createSessionHostsRouter({
     const holding = options.holding;
+    const visibleSessionIds = new Set(sessionRows.map((session) => session.appSessionId));
     const shownHosts = hosts.filter((host) => {
       if (holding !== undefined && !host.bindings.has(holding)) return false;
-      return [...host.bindings.keys()].some(bindingVisibleToCaller);
+      return [...host.bindings.keys()].some((id) => visibleSessionIds.has(id));
     });
```
变异后判据退出 **1**，逐字失败行：
```
idle (8) before-close status=200 closeReason=undefined state=undefined
  AssertionError [ERR_ASSERTION]: the host is in the listing before it closes
ℹ tests 1 / pass 0 / fail 1
```
恢复命令 `git checkout -- server/modules/session-hosts/session-hosts.routes.ts`；恢复后 `git diff` 对该文件为空，复跑 exit **0** / `fail 0`。

**AC5 — 回归面。** 命令：
`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts server/modules/session-hosts/tests/lifecycle-mode.test.ts`
退出码 **0**；`ℹ tests 20 / ℹ pass 20 / ℹ fail 0`。两用户 dsh 臂在 `session-hosts-routes.test.ts:567-612`：(b) 另一用户的 dsh host 不可见，owner=调用者时 re-appear；(c) 非 dsh 行不被 scope 掉、缺失行 fail-open。

**AC6 — 静态门。** `npm run typecheck` 退出 **0**；`npm run lint` 退出 **0**（仅 develop 既有的 oxlint warning，无 error）。

**落地形态（DoD 第 4 条）。** 本任务产品 diff 为空：peer `gap-ac237-restore-host-listing-without-session-rows` 的修复提交 `dc030189a fix: restore DSH owner-scoped sync and host listing` 已在 develop；本任务只复跑与取证，未改任何产品文件。

## ADR-007 暗轴记录

- 该轴仍暗，理由：本任务零产品改动（peer gap-ac237 的 dc030189a 已在 develop 恢复 host listing），仅复跑 AC-165 判据并做负控制取证，未改依赖/生成结构，不产生 L_D/L_G 读数。

## Touches

- `tasks/gap-ac165-resident-idle-listing-fail-open.md` (self)
- `server/modules/providers/tests/claude-resident-idle.test.ts`（判据；要求零改动，只读）
- `server/modules/session-hosts/session-hosts.routes.ts`（仅 fallback：peer 修复不足时）
- `server/modules/session-hosts/tests/session-hosts-routes.test.ts`（仅当 peer 未留 fail-open 回归臂）