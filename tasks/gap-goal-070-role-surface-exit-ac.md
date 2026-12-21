---
id: gap-goal-070-role-surface-exit-ac
title: GOAL-070 退出条件 2–6 无在域 AC 覆盖：提议新增「角色面矩阵」AC（建议 AC-563），交人裁定
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

选型 **(a)：为 GOAL-070 新增一条在域 AC（建议编号 **AC-563**，最终编号由人分配）——「角色面矩阵」**，把退出条件 2–6 的五类面（OAuth consent/connected-app、非 Settings 应用 UI REST、Settings 三域、Settings tab 可见性、隔离 MCP 浏览器）收进一条可运行的 goal 判据。本任务只提议；⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态；AC 入册、退出条件文本绑定由人/被授权的 goal 写入路径执行。

### 未被覆盖的部分（逐字引用）

GOAL-070 `## 退出条件` 第 2–6 条，逐字为：

> 2. **OAuth consent 与 connected-app 面已分类**：consent/decision、自有 grants/tokens 为本人 self-service，
>    client 管理为 Owner。提供任务：task 2（done）。
> 3. **非 Settings 的应用 UI REST 面按角色可用或隐藏**：architecture、cockpit cards、git、worktrees、observation、
>    plugins、browser-use；没有项目/会话 ACL；`operation=null` 的默认拒绝保留。提供任务：task 3（done）。
> 4. **Settings REST 面按角色可用或隐藏**：personal（每个角色）、provider（Writer/Owner）、instance（Owner）
>    逐域分类，隐藏面不得继续发请求。提供任务：task 4（done）。
> 5. **Settings 角色可见性与请求一致**：personal/provider/instance 三个 tab 组的可见性与服务端判定一致。
>    提供任务：task 5（done，见修正说明）。**task 5 当年钉死的「单用户看到全部 17 个 tab（含
>    `sharedInstanceUsers`）」是本次报告的空 tab 回归，已由 `gap-shared-instance-single-user-users-tab`（T1）
>    取代；task 5 的其余矩阵结论不变。**
> 6. **真实隔离 MCP 浏览器可用**：用户可把自己的当前账号与角色交给一个隔离 headless MCP profile，不复制长期
>    cookie/JWT、不提权。提供任务：task 6（done）。

### 为何现有在域 AC 集不覆盖它（读数，不是推断）

- 在域 AC 集 = **AC-557 … AC-562 六条**（`grep -l '^goal: GOAL-070' goals/*.md` 命中 6 个文件；`kind` 全为 `criterion`、`status` 全为 `active`）。
- 六条的 title/expect 逐条只覆盖：客户端端点积压 census 闸（AC-557）、默认解析与启动面（AC-558）、显式 secret / active-Owner preflight（AC-559）、legacy JWT 挂载（AC-560）、单用户 status/register/login/JWT/写路径回归（AC-561）、rollout 与回滚证据读数（AC-562）。**没有任何一条的 title/expect 提到 consent/decision、grants/tokens、connected-app、architecture / cockpit cards / git / worktrees / observation / plugins / browser-use、Settings 的 personal/provider/instance 三域、tab 可见性 16/11/17/6、或隔离 MCP 浏览器 / profile / 账号角色交接。**
- 提供任务 task 2–6 均 `done`，各自任务级 AC 有真实读数；但充分性判官读的是 goal 的 `(id,title,expect)` 元组，**任务级 AC 不构成覆盖**（与 `gap-goal-053-exit-structural-gate-not-an-ac` 的读法一致）。
- 确定性读数：`.quay/goal-sufficiency-cache.json` 对 key `de5cf056c4a280b487abee6849130c21cc5093402710b9fea77f8ae53f8f3653` 的裁决为 `insufficient`（ts `2026-12-21T09:23:05.147Z`；缓存只收录两次独立取样一致的确定裁决）；`.quay/goal-sufficiency-followup.json` 记 `since=2026-12-21T09:32:10.937Z`、`filedAt=2026-12-21T09:43:22.663Z`（本次跟进 spawn）；`.quay/goal-round.jsonl` 的 round 865 / 867 / 868 / 869 `goal-sufficiency` 均为 `{"goal":"GOAL-070","verdict":"insufficient"}`。

### 候选新 AC（建议 AC-563，编号待人工分配）

- `goal: GOAL-070`、`kind: criterion`、`status: active`、`phase: pre-merge`。
- **title（建议逐字）**：`角色面矩阵：OAuth consent/connected-app、非 Settings 应用 UI、Settings 三域、Settings tab 可见性与隔离 MCP 浏览器按角色可用或隐藏`
- **criterion（逐字，单命令）**：

```
bash -c 'set -e; for f in server/modules/auth/tests/shared-instance-route-coverage.test.ts server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-default-deny.test.ts server/modules/auth/tests/shared-instance-visibility-parity.test.ts src/shared/tests/settingsTabs.test.ts src/modules/settings/tests/settingsSidebarOrder.test.tsx src/modules/settings/tests/shared-instance-reader-ui.test.tsx scripts/shared-instance/tests/mcp-browser-session.test.mjs; do [ -f "$f" ] || { echo "missing criterion file: $f" >&2; exit 1; }; done; npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-route-coverage.test.ts server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-default-deny.test.ts server/modules/auth/tests/shared-instance-visibility-parity.test.ts; npx vitest run src/shared/tests/settingsTabs.test.ts src/modules/settings/tests/settingsSidebarOrder.test.tsx src/modules/settings/tests/shared-instance-reader-ui.test.tsx; node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs'
```

- **建议记录级 `timeoutMs` ≥ 180000**：2026-12-21 本机实测 server 判据 ~3.3s + rest ~3.8s + vitest ~6.8s + `mcp-browser-session` ~35.5s（合计 ~50s，另加新 parity 文件）；运行中的 goal-driver 取值次序为 `record.timeoutMs > --timeout > QUAY_ACCEPTANCE_TIMEOUT_MS > 60000`，不写记录级 timeout 会走 60000 而整链超时。
- **expect**：
  - **② OAuth consent / connected-app**：`shared-instance-rest.test.ts` 的 consent/grant 臂 exit 0 —— consent/decision 与自有 grants/tokens 对 Reader/Writer/Owner 都是 self-service，client 管理仅 Owner（其余 403 `SHARED_INSTANCE_FORBIDDEN`）；`shared-instance-route-coverage.test.ts` 把每个真实挂载（含 OAuth consent 形状）解析为已声明 operation 或显式 public，未列 fixture 被具名报红。
  - **③ 非 Settings 应用 UI**：`shared-instance-app-ui-route-coverage.test.ts` exit 0 —— 58 条真实路由（architecture 5 / cockpit-cards 5 / git 23 / worktrees 5 / observation 5 / plugins 8 / browser-use 7）全部 classified 或显式 deny，未列路由具名报红；`shared-instance-default-deny.test.ts` 证明 `operation=null` 对每个角色 403 `ROUTE_UNCLASSIFIED`；**没有项目/会话 ACL**：新增 `shared-instance-visibility-parity.test.ts` 断言同一 project/session 形状对三角色的 gate 判定完全相同（都到达 handler），`?userId=` 不改变判定，且 REST inventory 与 gate 不含按项目/会话的可见性维度。
  - **④ Settings REST**：`shared-instance-rest.test.ts` 的 settings parity 臂 exit 0 —— personal 对三角色可用，provider 写 Writer/Owner，instance 仅 Owner；隐藏形状不发请求。
  - **⑤ Settings 可见性**：`settingsTabs.test.ts` exit 0 —— 单用户 16（不含 `sharedInstanceUsers`）/ Writer 11 / Owner 17 / Reader 6；`settingsSidebarOrder.test.tsx` 的渲染条目数与之一致；`shared-instance-reader-ui.test.tsx` 证明隐藏面（Owner-only OAuth client 列表）零请求。
  - **⑥ 隔离 MCP 浏览器**：`mcp-browser-session.test.mjs` exit 0 —— 隔离 profile 按批准角色交接，Reader 写 403、Writer owner 页 403、Owner accounts 200、WS 101、Reader WS 写帧 `AUTHORIZATION_DENIED`；证据/argv/环境/stdout 无 cookie/CSRF/JWT/password。
  - 任一分项红、任一判据文件缺失、或任一进程非零退出 ⇒ 整体红。
- **红先行**：`shared-instance-visibility-parity.test.ts` 尚不存在，criterion 的存在性闸立即红（`missing criterion file: …`）；implementing task 新建该文件并把命令跑绿。
- **取假形态**：把任一角色对某形状的期望反过来（Reader 写 200 / Owner client 管理 403 / 单用户 17 / 隐藏面发请求 / Reader WS 帧放行）都必须判红；新增的 parity 文件必须对「按 userId 过滤」的合成实现判红。

### 为什么选 (a) 而不是 (b)

退出条件 2–6 不是「要求本 Goal 承担过多」：它们就是 GOAL-070 的交付面（多用户默认下的角色门），且 task 2–6 已给出真实读数。缺的不是要求，而是**没有任何在域 AC 去跑它们**。把 2–6 从退出条件删弱，会让 goal 在只完成默认翻转时即可 achieve，等于放过「这些面在多用户默认下是否按角色可用/隐藏」这一核心验收。因此补一条在域判据，而不是改弱退出条件文本。

### 粒度与去重

<!-- dedup-ref --> 机制去重：`grep -rl "GOAL-070" tasks/*.md` 只命中 5 条任务——四条是既有 AC 的 carrier（`gap-shared-instance-client-endpoint-gate-pin`→AC-557、`gap-shared-instance-multiuser-default-flip`→AC-558、`gap-shared-instance-legacy-jwt-escape-only`→AC-560、`gap-shared-instance-single-user-escape-hatch`→AC-561），一条是 goal/ADR 起草（done）；没有任何在飞任务提出新增 AC 或修改本 goal 的退出条件。`task-granularity-advice --touches tasks/gap-goal-070-role-surface-exit-ac.md --touches server/modules/auth/tests/shared-instance-visibility-parity.test.ts --json` → `peers: []`、`mentions: []`。本任务与那四条 carrier separate：它们各自实现既有 AC 的机制，本任务只补 2–6 的 goal 级验收面。

边界：本提案只闭合退出条件 2–6。退出条件 8 的「三角色 WS/MCP/consent/Settings 验证 + shared-PGID 警告」若在 AC-562 的 expect 中仍缺，需另案处理；本任务不并入。

## AC

- [ ] AC1 提案正文逐字引用 GOAL-070 退出条件 2–6，并给出确定读数：在域 AC 集 = AC-557…AC-562（`grep -l '^goal: GOAL-070' goals/*.md | wc -l` = 6）、六条 expect 均不提及 2–6 的面、sufficiency key `de5cf056…` 的 cache 裁决 `insufficient`、followup `since/filedAt`、round 865/867/868/869 的 verdict。`grep -c 'OAuth consent 与 connected-app 面已分类' tasks/gap-goal-070-role-surface-exit-ac.md` = 1，且 `grep -c '真实隔离 MCP 浏览器可用' tasks/gap-goal-070-role-surface-exit-ac.md` = 1。
- [ ] AC2 若采纳：被授权的 goal 写入路径创建 `goals/AC-563-*.md`（`goal: GOAL-070`、`kind: criterion`、`status: active`、`phase: pre-merge`），criterion/expect 与本提案逐字一致，并把退出条件 2–6 的「提供任务：task N（done）」改为同时点名 AC-563；`quay goal show AC-563 --json` 读回一致。执行者不得代写 goal store 或 `goals/*.md`（待外部）
- [ ] AC3 AC-563 入册后，criterion 命令退出 0：新建 `server/modules/auth/tests/shared-instance-visibility-parity.test.ts`（≤260 行）并跑绿；`scripts/suite-duration-baseline.tsv` 追加该文件实测时长行；`server/shared/tests/quay-test-script.test.ts` 的 server 判据计数钉子按落地时实测重算；命令输出含 ②–⑥ 各臂 `fail 0`，且 parity 臂的「合成按 userId 过滤 ⇒ 判红」负控通过。
- [ ] AC4 若采纳后的第一个完整 goal 轮：同一轮 `.quay/goal-round.jsonl` 的 `goal-sufficiency` 为 `{"goal":"GOAL-070","verdict":"covered"}`，且 `.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-070"]` 消失（或 verdict ≠ insufficient）（待外部）

## DoD

- 人裁定（采纳 / 否决并给出理由）写进 `## Resolution`；本任务不得以「已提议」完结。
- 采纳时必须用**台账读数**证明闭合，而不是「AC 文件存在」：同一轮 goal-round 记录里在域 AC 从 6 条变 ≥7 条且包含 AC-563、`goal-sufficiency.verdict` 由 `insufficient` 翻 `covered`、AC-563 criterion 在 goal 判据 worktree 退出 0 并打印 ②–⑥ 读数；三者同轮成立才算闭合。
- 否决时必须写出理由，并说明退出条件 2–6 将如何另改；同时保持 goal 不因默认翻转任务单独 done 而翻 achieved。
- AC3 的判据文件与基线改动只做验收，不改运行时授权行为（不改 `gate.ts` / `rest-inventory*.ts` 的判定）；新文件 ≤260 行。
- ⛔ 执行者不写 goal store、不改 `goals/*.md`、不翻任何 GOAL/AC 状态；实质状态动作在人的裁断之后。
- 该轴仍暗,理由:本任务只提议一条 goal 判据与一个测试文件，不新增生产模块或依赖边，无 L_G/L_D 读数。

## Touches

- tasks/gap-goal-070-role-surface-exit-ac.md
- server/modules/auth/tests/shared-instance-visibility-parity.test.ts (new)
- scripts/suite-duration-baseline.tsv
- server/shared/tests/quay-test-script.test.ts
