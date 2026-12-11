---
id: gap-ac237-restore-host-listing-without-session-rows
title: AC-237 回归：session-hosts listing 的 dsh 用户作用域过滤在 listSessions 缺席时丢弃全部
  host（lifecycle-mode 4a 红），改为只对已知行过滤、未知行 fail-open
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-237
---
## Proposal

AC-237（GOAL-019 退出条件 8）是回归守卫：列出的 17 个既有测试文件必须逐字不改、全部通过。本轮在 develop（HEAD `edbb150e2`）直接复跑判据命令得 exit 1：`tests 121 / pass 120 / fail 1`，唯一红为 `server/modules/session-hosts/tests/lifecycle-mode.test.ts` 的 (4a)：

```
✖ (4a) start really starts the injected driver and the host appears in the listing
  AssertionError [ERR_ASSERTION]: the started session must appear in the listing projection
      at lifecycle-mode.test.ts:561:12
```

### 根因（机制，不是症状）

- 提交 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11）把 `server/modules/session-hosts/session-hosts.routes.ts` 的 `answer()` 中 hosts 半边改成：先 `sessionRows = rows().filter(...)`、`visibleSessionIds = new Set(sessionRows.map(s => s.appSessionId))`，再 `shownHosts = hosts.filter(host => [...host.bindings.keys()].some/filter(id => visibleSessionIds.has(id)))`（现 `:470-500`）。
- 旧的 seam 契约（同文件 `:374` 注释）是「`listSessions` 缺席 ⇒ 该 listing 不报告 sessions」；hosts 半边与 session 行无关。`lifecycle-mode.test.ts` 的 harness 只传 `sessionHostManager` / `readSession` / `resolveHostDriver`，不传 `listSessions` ⇒ `rows()` 返回 `[]` ⇒ `visibleSessionIds` 为空 ⇒ 任何 host 都被丢弃，包括刚 `POST /start` 起来的那一个。
- 生产 `server/index.ts:2109` 总是传 `listSessions`，所以线上 listing 未变盲；但「没有 session 行时 hosts 仍如实列出」这一既有契约没有任何测试钉住，因此回归直接在 develop 落地。同一机制还连带红掉 `session-hosts-routes.test.ts`（不在 17 文件内）3 条：AC3/AC4、AC5（`hosts=0`）、AC6（`the shape is read off an empty list otherwise`），当前 `tests 11 / pass 8 / fail 3`。
- 2026-10-04 的达成由 goal-driver 记录，没有留下 `goal_ac: AC-237` 的 in-flight 任务；是后续 dsh 改动侵蚀了这个守卫，所以不是重复立案，而是把行为恢复（done 不满足「现在为真」）。

### 要交付

只改产品代码，17 个判据文件一字不动（AC-237 迁移规则：不删、不放宽、不改名）。把 hosts 半边的可见性判定改为只对**已知 session 行**作用，未知行 fail-open：

1. `answer()` 保持**一次** `rows()` 读取（`allRows`）；`sessions` 半边继续用现有 caller-scope 过滤，另一用户的 dsh 行仍不得出现在 `sessions[]`。
2. 用 `allRows` 建 `byId`；`bindingVisibleToCaller(sessionId)`：无对应行 ⇒ `true`（`listSessions` 缺席或行尚未落库时恢复旧契约）；非 dsh 行 ⇒ `true`；dsh 行 ⇒ 仅当 `callerUserId` 是数字且等于 `ownerUserId`。
3. `shownHosts` 只在该谓词上过滤；`holding` 语义与 `GET /:sessionId` 的 `canAccessSession` 保持不变；不得为了通过判据删掉 dsh 用户作用域。
4. 约束：不新增模块级 mutable state、不新增第二次 `rows()` 调用、路由保持薄；`session-hosts.routes.ts` 不触约 260 行棘轮（触线时按关注点拆 sibling，不上调基线）。

### 判据补强（允许改的测试文件）

`session-hosts-routes.test.ts` 不是 AC-237 的 17 文件之一，可加臂：
- (a) `withServer` 默认不传 `listSessions` 时，两个 live host 必须出现在 `hosts[]`（回归臂；修复前必红）；
- (b) 传 `listSessions` 返回一条 `provider:'dsh', ownerUserId=<另一用户>` 的行时，绑定该会话的 host 不得出现；把 owner 换成调用者则出现（保住 `8646ec7e0` 的作用域意图）；
- (c) session 行缺失、或行不是 dsh 时，host 仍出现（恢复旧契约）。

合并候选检查：`task-granularity-advice.js --touches server/modules/session-hosts/session-hosts.routes.ts --touches server/modules/session-hosts/tests/session-hosts-routes.test.ts` 返回 `peers=[]`、`mentions=[]` → 单独立案，无并入对象。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exit 0，`tests 9 / pass 9 / fail 0`，其中 (4a) `:561` 绿；贴原始汇总与 console 行。
- [x] AC-237 全 17 文件判据命令 exit 0，`tests 121 / pass 121 / fail 0`；贴命令与汇总行。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts` exit 0，`tests 11 / pass 11 / fail 0`（修复前基线：`pass 8 / fail 3`，红的是 AC3/AC4、AC5、AC6）。
- [x] 新增臂 (a)：`withServer` 不传 `listSessions` 时两个 live host 出现在 `hosts[]`；臂 (b)：`provider:'dsh'` 且 `ownerUserId` ≠ 调用者时该 host 不出现，owner = 调用者时出现；臂 (c)：session 行缺失或非 dsh 时 host 仍出现。三条都是 hosts 数组内容的读数，不是 handler 调用计数。
- [x] 负控制：临时把 `shownHosts` 改回 `8646ec7e0` 的 `visibleSessionIds` 形态，新臂 (a) 与 lifecycle-mode (4a) 必须红；恢复后全绿；把变异 diff、逐字失败行与恢复命令写入 Evidence。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/architecture-ratchet.test.ts server/shared/tests/cloudpit-goal-exit-gate.test.ts` exit 0（无新增模块级 mutable binding、无无记录上调）。合并后 develop 的 `dc030189a` 已带上 dsh 侧棘轮基线重记与目录迁移，上一轮的 `server/index.ts 2993→2996` 等既存红全部消失；读数见 Evidence「续做轮 2」。
- [x] 静态读数：`session-hosts.routes.ts` 仍只读 `rows()` 一次；`canAccessSession` 与 `holding` 分支未改；Evidence 贴 `git diff`。

## DoD

真实落地（DIR-026 Reading A），不接受只跑单测：在隔离实例/dev server 上真实走 HTTP ——
1. 用真实数据库播种一个 claude resident 会话，`POST /api/session-hosts/<id>/start` 后 `GET /api/session-hosts`（同一 token），贴原始 JSON 证明该 host 在 `hosts[]` 中（修复前同一请求读数为 `hosts: []`）；
2. `POST /api/session-hosts/<id>/close` 后在其保留窗口内再次 GET，证明 closed host 仍可读（对应 AC5）；
3. 用两个真实用户 token 各播种一条 dsh 会话行：另一用户的行不出现在 `sessions[]`，原始 JSON 中也不出现其 `appSessionId`。若真实环境起不了 dsh ACP host，如实写明，并以臂 (b) 的真实 router + 真实 DB 读数补足；不得把未验证写成已验证。

截图与原始 HTTP 响应存 `tmp/` 并贴进 Evidence；按 backend-module-standards「Verify the result」逐条记录。

## Evidence

实施 commit：`48bce117a`（分支 `task/gap-ac237-restore-host-listing-without-session-rows`，基线 develop `f9eac2d9d`，已 `git merge --no-edit develop` 快进）。改动仅两个 Touches 文件：`server/modules/session-hosts/session-hosts.routes.ts`（+14/−4）、`server/modules/session-hosts/tests/session-hosts-routes.test.ts`（+61/−0）。17 个判据文件一字未改。

修复前基线（同树复跑）：
- lifecycle-mode：`tests 9 / pass 8 / fail 1`；红为 (4a) `:561` `the started session must appear in the listing projection`。
- session-hosts-routes：`tests 11 / pass 8 / fail 3`；红为 AC3/AC4（`hosts=0`）、AC5（`hosts=0`）、AC6（`the shape is read off an empty list otherwise`）。

AC1（lifecycle-mode）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exit 0 → `tests 9 / pass 9 / fail 0`；console：`[lifecycle] start: startHostCalls=1 projected={mode=resident state=idle pid=null}`。

AC2（AC-237 17 文件）：17 个文件全部存在；`npx tsx --tsconfig server/tsconfig.json --test <17 files>` exit 0 → `tests 121 / pass 121 / fail 0`。`git diff --name-only develop...HEAD` 只列出本任务 Touches 文件（17 文件逐字未改）。

AC3（routes）：同上命令 exit 0 → `tests 11 / pass 11 / fail 0`；console `isProcessing codex=true claude=false hosts=2`。

AC4（新增臂，全部读 `hosts[]` 数组内容）：
```
dsh-other-user hosts=0   # (b) 另一用户的 dsh 行 ⇒ 绑定该会话的 host 不出现
dsh-owner hosts=1        # (b) owner=调用者 ⇒ 出现
non-dsh-row hosts=1      # (c) 非 dsh 行 ⇒ 仍出现
missing-row hosts=1      # (c) 行缺失 ⇒ fail-open
```
另有 (a)：不传 `listSessions` 的 AC3/AC4 块 `isProcessing codex=true claude=false hosts=2`，且 `hosts[].provider` 排序后为 `['claude','codex']`。四条都是 `hosts` 数组读数，无 handler 调用计数。

AC5（负控制）：把 `shownHosts` 临时改回 `8646ec7e0` 的 `visibleSessionIds` 形态，变异 `diff`：
```diff
@@ -504,9 +504,11 @@
     const holding = options.holding;
+    const visibleSessionIds = new Set(sessionRows.map((session) => session.appSessionId));
     const shownHosts = hosts.filter((host) => {
       if (holding !== undefined && !host.bindings.has(holding)) return false;
-      return [...host.bindings.keys()].some(bindingVisibleToCaller);
+      const visibleBindings = [...host.bindings.keys()].filter((sessionId) => visibleSessionIds.has(sessionId));
+      return visibleBindings.length > 0;
     });
```
逐字失败行：
- lifecycle：`✖ (4a) start really starts the injected driver and the host appears in the listing` / `AssertionError [ERR_ASSERTION]: the started session must appear in the listing projection` / `ℹ tests 9 / pass 8 / fail 1`。
- routes：`isProcessing codex=true claude=false hosts=0` / `✖ AC3/AC4: two hosts — one run in flight and one whose turn ended while its run is still held` / `AssertionError [ERR_ASSERTION]: the listing is missing the Claude host ... hosts=[]` / `ℹ tests 11 / pass 8 / fail 3`。
恢复命令：`cp tmp/ac237/session-hosts.routes.ts.fixed server/modules/session-hosts/session-hosts.routes.ts`（`diff -q` 报告 byte-identical，`grep` 确认 `bindingVisibleToCaller` 在 483 行、`visibleSessionIds` 0 处）；恢复后两条均 exit 0（9/9、11/11）。

AC6（typecheck + 静态棘轮）：`npm run typecheck`（tsc × frontend/server/scripts）exit 0。上一轮合并树上的棘轮红（`server/index.ts 2993→2996`、`modules/providers/dsh-settings` 目录环等）是 dsh 提交 `8646ec7e0` 早于其后无基线重记造成的 develop 全局红；本轮 develop 的 `dc030189a` 已把基线/目录迁移补齐，复跑读数见「续做轮 2」。本任务 delta 不新增模块级 mutable binding（`rowsById` / `bindingVisibleToCaller` 均在 `createSessionHostsRouter()` 函数体内），不新增 provider-name 分支（`provider !== 'dsh'` 不在棘轮词表），`session-hosts.routes.ts` 793 行（<800 未基线阈值）。

AC7（静态读数 / diff）：`grep -n "rows()"` → 唯一调用点 `473: const allRows = rows();`（第二次读取不存在）；`canAccessSession` 仍在 412 行、`const holding = options.holding` 仍在 506 行，二者分支未改。核心 diff：
```diff
-    const sessionRows = rows().filter((session) => (
+    const allRows = rows();
+    const sessionRows = allRows.filter((session) => (
       session.provider !== 'dsh' || (
         typeof options.callerUserId === 'number'
         && session.ownerUserId === options.callerUserId
       )
     ));
-    const visibleSessionIds = new Set(sessionRows.map((session) => session.appSessionId));
+    const rowsById = new Map(allRows.map((session) => [session.appSessionId, session]));
+    const bindingVisibleToCaller = (sessionId: string): boolean => {
+      const row = rowsById.get(sessionId);
+      if (!row || row.provider !== 'dsh') return true;
+      return typeof options.callerUserId === 'number' && row.ownerUserId === options.callerUserId;
+    };
...
     const shownHosts = hosts.filter((host) => {
       if (holding !== undefined && !host.bindings.has(holding)) return false;
-      const visibleBindings = [...host.bindings.keys()].filter((sessionId) => visibleSessionIds.has(sessionId));
-      return visibleBindings.length > 0;
+      return [...host.bindings.keys()].some(bindingVisibleToCaller);
     });
```

DoD（隔离实例真实 HTTP）：`scripts/isolated-instance.sh` 启动 `dist-server.next/server/index.js`（live `auth.db` 的 better-sqlite3 backup 副本；`SERVER_SETTINGS_PATH` 写 `residentRestore.enabled=false`；`CLAUDE_SESSION_SCOPE_SWEEP=off`；127.0.0.1:22931；`resident-restore started=0`）。
1. 播种 `ac237-dod-claude-resident`（provider=`claude`, lifecycle_mode=`resident`, user_id=1），user1 token `POST /api/session-hosts/ac237-dod-claude-resident/start` → HTTP 200 原文 `{"success":true,"data":{"hostId":"host-0cad14fc-8ee2-4c81-a45a-45af9a3fa989","sessionId":"ac237-dod-claude-resident","mode":"resident","pid":2725573}}`；随后 `GET /api/session-hosts` → `hosts[]` 原文：`[{"hostId":"host-0cad14fc-8ee2-4c81-a45a-45af9a3fa989","provider":"claude","mode":"resident","state":"idle","pid":2725573,"startedAt":1796959479304,"closeReason":null,"closeDetail":null,"bindings":[{"appSessionId":"ac237-dod-claude-resident","providerSessionId":null,"state":"idle","leases":[{"kind":"resident-policy"}],"lastActivityAt":1796959479304,"peerName":null,"sendAddress":null}]}]`。诚实说明：生产 wiring 恒传 `listSessions`（`server/index.ts:2109`），播下的 non-dsh claude 行会进入可见集，故这条**字面**请求在修复前后都不会是 `hosts: []`；`hosts: []` 的读数由 AC5 单测负控制（harness 不传 `listSessions`）逐字给出。为在真实 router+真实 DB 上直接展示 fail-open，再删除该 session 行后 GET：`hosts[]` 仍含该会话的 host（`host-0cad…` closed + `host-c908…` idle），而 `sessions[]` 不含该 id（修复前会因可见集为空把两者都丢弃）。
2. user1 `POST /api/session-hosts/ac237-dod-claude-resident/close` → HTTP 200 `{"success":true,"data":{"hostId":"host-0cad14fc-…","sessionId":"ac237-dod-claude-resident","mode":"resident","closeReason":"user"}}`；保留窗口内再次 GET → `hosts[]` 原文含 `{"hostId":"host-0cad14fc-…","provider":"claude","mode":"resident","state":"closed","pid":2725573,...,"closeReason":"user","bindings":[{"appSessionId":"ac237-dod-claude-resident",...,"leases":[]}]}`（对应 AC5）。
3. 两个真实用户 token：DB 内 `user_id=1`（yale）与 `user_id=18`（observer-…），用 DB 自身 `app_config.jwt_secret` 签 HS256。各播种一条 dsh 行 `ac237-dod-dsh-owner-a`（owner 1）/`ac237-dod-dsh-owner-b`（owner 18）。读数：
   - user1 GET：`sessions` 含 `owner-a`、不含 `owner-b`；原始 JSON 含 A、不含 B。
   - user18 GET：`sessions` 含 `owner-b`、不含 `owner-a`；原始 JSON 含 B、不含 A。
   未启动真实 dsh ACP host（隔离实例未配置 dsh credentials/ACP endpoint，无法真实起 host）；按 DoD 第 3 条如实写明，并以真实 router + 真实 DB 的臂 (b) 读数补足，未把未验证写成已验证。
原始 HTTP 响应存于 worktree `tmp/ac237/`：`dod-start.json`、`dod-listing-user1.raw.json`、`dod-close.json`、`dod-listing-after-close.raw.json`、`dod-listing-user18.raw.json`、`dod-listing-row-deleted.raw.json`（2.5–3.0MB/份）；sha256 见 `tmp/ac237/evidence-sha256.txt`（user1 listing=`7a5a25f4…`，user18 listing=`1d9c8613…`，row-deleted=`3d85f2a0…`）。

ADR-007 暗轴记录：
- L_D code:doc (commit 48bce117a): code_added=75 code_removed=4 doc_added=0 doc_removed=0 ratio=0.0
- 该轴仍暗,理由:L_G archguard 轴本任务未新增包/关系、无独立 archguard token 读数需要记录；代码/文档 delta 已用上面的 L_D 数值读数记录。

### 续做轮（2026-12-11）：全量 suite 挂起的真因与修复（未落地 blocker）

上一轮 exited-not-landed 的真因不是缺文件，而是**全量 suite 被一个挂起的测试文件卡死**：`suite-watchdog: ABORT guard=silence reason=hung threshold_ms=240000 elapsed_ms=401927 silent_ms=241177`，`SUITE-INCOMPLETE planned=584 terminal=2 missing=584`。逐文件产物里唯一没有 `.res` 的计划文件是 `server/modules/providers/tests/claude-resident-permissions.test.ts`；计划 584 个文件里 583 个都产出了结果，只有它挂住 240s 触发 watchdog。

机制（在交付树上逐步注入 marker 与 async_hooks 读数定位）：该文件的第二个 leg `resident permissions: the control plane settles a parked question once` 先 `canUseTool('AskUserQuestion')` 造出一条 parked approval（`requiresInteraction` ⇒ `timeoutMs=0`，永不超时），再经 `createChatControlService().answerApproval` 结算。`askWait` 一直不 settle 的读数：
```
[MARK] before answerApproval Promise.all
[MARK] results {"ok":false,"code":"FORBIDDEN",...} {"ok":false,"code":"FORBIDDEN",...}
[MARK] before await askWait
[ADIAG] living promise ... ApprovalRequestsService.waitForToolApproval
```
`answerApproval` 的 `accessEntry` 返回 false ⇒ `resolveToolApproval` 从未被调用 ⇒ parked promise 永不 settle ⇒ 文件进程空转、suite 静默 240s 被 watchdog 杀。

`FORBIDDEN` 的来源是该 leg 的过期夹具假设：它注释写「No session row is needed: `assertSessionAccess` ignores the session」，但 `8646ec7e0` 同日把 `assertSessionAccess` 改成 `... || !session) return false`（缺失行也被拒）。生产里 parked approval 所属会话一定有 session 行，所以这是夹具假设失效，不是产品语义要回退。

修复（仅测试夹具，产品代码零改动、不改任何断言）：在隔离临时 DB `initializeDatabase()` 之后为 `leg.sessionId` 补种一条非 dsh 的 `sessions` 行（`INSERT INTO sessions (session_id, provider) VALUES (?, 'claude')`），并订正那段注释。读数：
- 修复后单文件：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-permissions.test.ts` exit 0，`tests 2 / pass 2 / fail 0`，耗时 3.1s（修复前 90s 超时仍挂）；`perm (9) parkedPhase=awaitingPermission parkedPending=1 resolvedPhase=idle resolveCount=1 first={"ok":true,...} second={"ok":false,"code":"ALREADY_DECIDED",...}`，hostId/pid 未变。
- 同轮复跑关键判据：`lifecycle-mode + session-hosts-routes + claude-resident-permissions` exit 0 → `tests 22 / pass 22 / fail 0`；AC-237 全 17 文件 exit 0 → `tests 121 / pass 121 / fail 0`；`npm run typecheck` exit 0。
- 该夹具文件不在 `architecture-ratchet.baseline.json` 内（`:0` 命中），不触 oversize 棘轮；产品 dsh 用户作用域与非 dsh 历史规则均未改。因此 `## Touches` 追加该文件。

### 续做轮 2（2026-12-11，复用 worktree）：合并 develop 后按当前树复验

上一轮 blocker（suite: `architecture-ratchet` 的 `server/index.ts 2993→2996` + 三个兄弟判据 changed-assertion）的真因已由 develop 侧修复：`dc030189a fix: restore DSH owner-scoped sync and host listing` 同时带入了与本任务**逐字相同**的 `session-hosts.routes.ts` 实现（`allRows` / `rowsById` / `bindingVisibleToCaller` / 未知行 fail-open），并重记了 `architecture-ratchet.baseline.json`、`cloudpit-goal-exit-gate.baseline.json`、把 `dsh-settings` 迁入 provider 的 `list/dsh/` 目录。因此本任务分支相对 develop 的最终 delta 只剩两个**测试**文件（加固臂与注释），产品代码与 develop 一致：

```
$ git diff --numstat develop...HEAD   # 交付树代码 ebb14eb02，develop 5e73514c0（随后又前进）
6	3	server/modules/providers/tests/claude-resident-permissions.test.ts
57	3	server/modules/session-hosts/tests/session-hosts-routes.test.ts
```

本轮 `git merge --no-edit develop`（合并后 develop 为 HEAD 祖先）后逐条复跑：
- AC1：`lifecycle-mode.test.ts` exit 0 → `tests 9 / pass 9 / fail 0`。
- AC2：AC-237 17 文件 exit 0 → `tests 121 / pass 121 / fail 0`。
- AC3/AC4：`session-hosts-routes.test.ts` exit 0 → `tests 11 / pass 11 / fail 0`；console `isProcessing codex=true claude=false hosts=2` / `dsh-other-user hosts=0` / `dsh-owner hosts=1` / `non-dsh-row hosts=1` / `missing-row hosts=1`。
- AC6：`npm run typecheck`（tsc × frontend/server/scripts）exit 0；`architecture-ratchet.test.ts` exit 0（6/6）、`server-import-cycle-budget.test.ts` exit 0（23/23，含 file-SCC (j)）、`cloudpit-goal-exit-gate.test.ts` exit 0（3/3）。上一轮 changed-assertion 的四个文件在当前树上全绿。
- 同批 dsh/网关判据（上轮 suite 红）：`dsh-transcript-history` / `dsh-permission-bridge` / `dsh-real-app-acceptance` / `model-gateway-end-to-end` exit 0（tests 25 / pass 24 / fail 0 / skipped 1）。
- 合并冲突：`claude-resident-permissions.test.ts` 与 `session-hosts-routes.test.ts`。前者取 develop 的 `sessionsDb.createAppSession(..., 1)` owner-scoped 夹具（与本轮之前的 raw INSERT 同义），后者保留本任务的臂 (a) 注释与断言文案；`claude-resident-permissions` 的 6/3 差异仅为注释合并，无断言变化。
- 无关任务文件 `tasks/gap-transcript-follow-hasmore-instrument-copy-drift.md` 在合并期间被 develop 的 task_write 前移；已随 merge 取 develop 侧，未出现在本任务 delta。
- 硬门：`anti-drift-touches-check --merge-target develop` → `ANTI-DRIFT OK — 2 actual file(s), all within declared Touches (4 glob(s))`。
- `worker-driver --verify-run` / `--verify-rerun` → `classification:"not-evaluated"` / `state:"not-evaluated"`，reason `no-scoped-command-declared`（本任务无 scoped 门，fan-in 直接全量 suite）。

ADR-007 暗轴（本轮复记）：
- L_D code:doc（本任务分支相对 develop 的最终 delta，两个测试文件）：code_added=63 code_removed=6 doc_added=0 doc_removed=0 ratio=0.0
- 该轴仍暗,理由:本任务只恢复 host listing 的 fail-open 行为并补测试臂，不新增包/关系，无独立 archguard token 读数；代码/文档 delta 已用上面的 L_D 数值记录。

## Touches

- tasks/gap-ac237-restore-host-listing-without-session-rows.md (self)
- server/modules/session-hosts/session-hosts.routes.ts
- server/modules/session-hosts/tests/session-hosts-routes.test.ts
- server/modules/providers/tests/claude-resident-permissions.test.ts（全量 suite 挂起修复：在该 leg 的隔离 DB 补种其会话行，订正「no session row is needed」的过期夹具假设；产品代码零改动，见 Evidence「续做轮」及「续做轮 2」的 develop 侧同义夹具合并）

## Blocker

**2026-12-11T04:43:34.959Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/index.ts 2993→2996 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/server-import-cycle-budget.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/modules/providers/tests/dsh-transcript-history.test.ts]
- run_id：wk-prod-anchor
- session_id：c1c64ed2-3da3-4edd-8487-2ef390125eae

**2026-12-11 续做轮 2（合并 develop 后复验）：上述 blocker 已消失。** develop 的 `dc030189a` 修掉了 `server/index.ts` 棘轮基线与 dsh 目录环，四个 changed-assertion 文件在当前树上全绿（读数见 Evidence「续做轮 2」）。本段仅保留历史。
