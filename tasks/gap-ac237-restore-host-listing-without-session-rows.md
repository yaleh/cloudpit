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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exit 0，`tests 9 / pass 9 / fail 0`，其中 (4a) `:561` 绿；贴原始汇总与 console 行。
- [ ] AC-237 全 17 文件判据命令 exit 0，`tests 121 / pass 121 / fail 0`；贴命令与汇总行。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/session-hosts-routes.test.ts` exit 0，`tests 11 / pass 11 / fail 0`（修复前基线：`pass 8 / fail 3`，红的是 AC3/AC4、AC5、AC6）。
- [ ] 新增臂 (a)：`withServer` 不传 `listSessions` 时两个 live host 出现在 `hosts[]`；臂 (b)：`provider:'dsh'` 且 `ownerUserId` ≠ 调用者时该 host 不出现，owner = 调用者时出现；臂 (c)：session 行缺失或非 dsh 时 host 仍出现。三条都是 hosts 数组内容的读数，不是 handler 调用计数。
- [ ] 负控制：临时把 `shownHosts` 改回 `8646ec7e0` 的 `visibleSessionIds` 形态，新臂 (a) 与 lifecycle-mode (4a) 必须红；恢复后全绿；把变异 diff、逐字失败行与恢复命令写入 Evidence。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/architecture-ratchet.test.ts` exit 0（无新增模块级 mutable binding、无无记录上调）。
- [ ] 静态读数：`session-hosts.routes.ts` 仍只读 `rows()` 一次；`canAccessSession` 与 `holding` 分支未改；Evidence 贴 `git diff`。

## DoD

真实落地（DIR-026 Reading A），不接受只跑单测：在隔离实例/dev server 上真实走 HTTP ——
1. 用真实数据库播种一个 claude resident 会话，`POST /api/session-hosts/<id>/start` 后 `GET /api/session-hosts`（同一 token），贴原始 JSON 证明该 host 在 `hosts[]` 中（修复前同一请求读数为 `hosts: []`）；
2. `POST /api/session-hosts/<id>/close` 后在其保留窗口内再次 GET，证明 closed host 仍可读（对应 AC5）；
3. 用两个真实用户 token 各播种一条 dsh 会话行：另一用户的行不出现在 `sessions[]`，原始 JSON 中也不出现其 `appSessionId`。若真实环境起不了 dsh ACP host，如实写明，并以臂 (b) 的真实 router + 真实 DB 读数补足；不得把未验证写成已验证。

截图与原始 HTTP 响应存 `tmp/` 并贴进 Evidence；按 backend-module-standards「Verify the result」逐条记录。

## Touches

- tasks/gap-ac237-restore-host-listing-without-session-rows.md (self)
- server/modules/session-hosts/session-hosts.routes.ts
- server/modules/session-hosts/tests/session-hosts-routes.test.ts