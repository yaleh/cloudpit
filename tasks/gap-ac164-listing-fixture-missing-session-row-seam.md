---
id: gap-ac164-listing-fixture-missing-session-row-seam
title: AC-164 地址判据红：判据夹具的 listing 路由只挂 manager、未挂
  listSessions/readSessionState，8646ec7e0 的可见行过滤把全部 host 丢光 —— 让夹具照
  server/index.ts 的接线重建 listing，并加组合根守卫与显式 listing leg（判据命令、四条地址承诺与假形态不变）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-164
---
## Proposal

**判据物与 AC 记录不动。** 判据逐字仍是 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-addressable.test.ts`（命令含文件路径、不用 glob）；`expect` 仍是「App 不传 `--name`、进程在 `~/.claude/sessions/<pid>.json` 的 `nameSource` 为 `derived`、宿主快照 `peerName` 逐字等于该注册表 `name`、甲以该 derived 名 `SendMessage` ⇒ 乙产生 `source=unattended` / `trigger=cross-session-message` 的 run；投影回落 App 自造 `<slug>-<id6>` 必须红」。本条不改判据命令，也不改 `goals/AC-164-*.md`。

**红态读数（本轮 2026-12-11 直测，不是台账尾巴）。** 树：HEAD `b45f06ade`、tree `2dc5b04f3f72f267a3e3491eba2b210e98445f95`；`claude --version` = `2.1.337 (Claude Code)`；环境继承锚点 `RESIDENT_RUN_IS_TURN=1`。判据命令退出 **1**，汇总 `tests 1 / pass 0 / fail 1 / duration_ms 13235.75071`，失败腿 `falseLegs: 'A.equalToSnapshot=false'`，断言原文 `the app must publish the address the process registered, and the process must have registered one (snapshot=null registry=null registryNameSource=null providerSessionId=null)`。同一轮读数逐字：

```
[readings] booted=true bootExits=0,0,0 bootAttempts=1,1,1 agentRequests=3 leg1=1494ms
[readings] awaitPeerName read no address (A identity, waited 7994ms)
[readings] awaitPeerName read no address (B identity, waited 7993ms)
[readings] awaitPeerName read no address (C identity, waited 7993ms)
[readings] session=A hostPid=null hostState=missing registryName=null registryNameSource=null registrySessionId=null registrySocket=absent snapshotPeerName=null equalToSnapshot=false selfWrittenNames=[] titleHeldByApp="AC164 Addressable Alpha"
[readings] session=B hostPid=null hostState=missing ... equalToSnapshot=false ...
[readings] session=C hostPid=null hostState=missing ... equalToSnapshot=false ...
```

关键分辨：`booted=true`、`agentRequests=3`，而且运行期间临时 `CLAUDE_CONFIG_DIR` 下确实有三份进程注册表 `<tmp>/claude-config/sessions/{230999,231845,232484}.json`，逐字含 `"nameSource":"derived"`、`"name":"claude-resident-addressable-afgbyi-9d"`（以及 `-74`、`-59`），三个 pid 都存活。⇒ **真实 claude 常驻进程起来了、CLI 也真的派生并注册了名字；红的是 App 侧 `/api/session-hosts` 投影一只 host 都读不到**，于是 `readBinding` 恒为 null、所有身份腿一起读到 null。

**根因（机制，逐行可查）。**

- `server/modules/session-hosts/session-hosts.routes.ts:476` 新增 `const visibleSessionIds = new Set(sessionRows.map((session) => session.appSessionId));`，`:496-500` 的 `shownHosts` 变成「只保留至少一个 binding 命中 `visibleSessionIds` 的 host」，`:503` 用它投影。`sessionRows` 来自 `rows()`，而 `rows()` 是 `listSessions?.() ?? []`（同文件 `:374-375` 注释：`listSessions` 缺席 ⇒ 该 listing 不报告 sessions）。
- 判据夹具在 `server/modules/providers/tests/claude-resident-addressable.test.ts:1019` 挂的是 `createSessionHostsRouter({ sessionHostManager })`，**不传** `listSessions` ⇒ `rows()` 返回 `[]` ⇒ `visibleSessionIds` 为空 ⇒ 三个 host 全部被丢弃 ⇒ `GET /api/session-hosts` 返回 `hosts: []` ⇒ 判据自己的 `readHosts`（`:816`）/`readBinding`（`:824`）读不到任何 binding。
- 生产组合根 `server/index.ts:2109` 的 `listSessions:`（`sessionsDb.getAllSessions()` 映射出 `appSessionId/provider/mode/ownerUserId/providerSessionId`）与 `:2125` 的 `readSessionState:` **总是**传。线上 listing 未变盲；只有判据夹具没有跟上这条接线，于是「夹具不再镜像组合根」而静默失去 host。
- 引入提交由 `git log --oneline -S 'visibleSessionIds' -- server/modules/session-hosts/session-hosts.routes.ts` 唯一定位到 `8646ec7e0`（feat(dsh): scope profiles, credentials, and ACP hosts per user，2026-12-11）。

**为什么先前 done 的修复没有保持。**

- `gap-claude-resident-addressable`（done）落地 derived 名读回与投影时，hosts 半边与 session 行无关，bare-router 夹具是当时忠实的镜像。
- `gap-ac164-turn-seam-missing-from-addressable-fixture`（done）补的是 `setTurnOpener` 缝；`gap-ac164-criterion-false-under-lane-load`（done，`0ca57e661`）把布尔腿改成有界轮询并让假腿自报名字——**两次都保留 `createSessionHostsRouter({ sessionHostManager })` 这一挂法**，没有把 listing 路由的 `listSessions` seam 补进夹具。
- 门禁账本显示上一个 pass 是 `2026-12-09T03:46:17.920Z`（tree `cba4c85a`，commit `7ae76a20f`）；`8646ec7e0` 落在 `7ae76a20f..HEAD`，此后判据就红了。因为没有任何判据钉住「bare router 仍列 host」，这次 API 契约变化只表现为一条没有腿名的 `A.equalToSnapshot=false`。
- 同轮 `gap-codebuddy-official-logo` / `gap-codebuddy-model-catalog-refresh`（均 ready）的 Blocker 里逐字记着同一失败文本 ⇒ 本条落地也会解除它们被全量 suite 拦住的落地。

**已验证的最小修法（本轮探针实测后已还原，非推断）。** 只在夹具里把 listing 路由按 `server/index.ts:2109-2143` 的接线重建：传 `listSessions`（`sessionsDb.getAllSessions()` 映射）与 `readSessionState`（`getSessionById`，跳过 archived）。同一条判据命令立刻退出 **0**、`tests 1 / pass 1 / fail 0 / duration_ms 8073.92`，读数逐字：

```
[readings] session=A hostPid=398484 hostState=idle registryName=claude-resident-addressable-dpd0ba-b3 registryNameSource=derived ... snapshotPeerName=claude-resident-addressable-dpd0ba-b3 equalToSnapshot=true selfWrittenNames=[] ...
[readings] sessionB ... registryNameSource=derived ... equalToSnapshot=true ...
[readings] sentFrom=claude-resident-addressable-dpd0ba-b3 sentTo=claude-resident-addressable-dpd0ba-33 delivered=true sendExit=0 ...
[readings] run.source=unattended run.trigger=cross-session-message runsBefore=0 runsAfter=1
[readings] replayed=9 produced=9 ... buffered=true replayLanded=true opened=true
[readings] elapsed=5070ms
```

探针随后逐字还原（`git status --porcelain` 只剩 `?? .agents/review/`）。⇒ 缺的正是夹具的 listing 接线，不是运行时行为。

<!-- dedup-ref --> **机制去重与合并候选（本轮实测）。** `grep -lE '^goal_ac: *AC-164' tasks/*.md` 命中只有三份 `done`（`gap-claude-resident-addressable`、`gap-ac164-turn-seam-missing-from-addressable-fixture`、`gap-ac164-criterion-false-under-lane-load`），**没有 todo/ready/needs-human 的认领者**；且没有任何 in-flight 任务把本判据夹具的 `listSessions` 接线当作机制。`task-granularity-advice.js --touches server/modules/providers/tests/claude-resident-addressable.test.ts --touches server/modules/session-hosts/session-hosts.routes.ts --json` 的 peers 是 `gap-ac237-restore-host-listing-without-session-rows`(ready)、`gap-ac195-lease-parity-listing-fail-open`(todo)、`gap-ac165-resident-idle-listing-fail-open`(todo)——它们都声明同一**产品文件** `session-hosts.routes.ts`，判定 **separate**：那三条拥有「路由在 `listSessions` 缺席时 fail-open 列 host」的产品机制；本条**零产品改动**，只把判据夹具对齐组合根的接线，并把接线本身钉成腿。两者互补且不互相等待：本轮已用夹具侧修复独立验证判据为绿，故本条**不写** `depends_on`、不串行化、也不重复写第二份路由修复。

**非目标与红线。**

- 不改 `server/modules/session-hosts/session-hosts.routes.ts`（路由的 fail-open 契约属于 AC-237/AC-165/AC-195）；不删 dsh 用户作用域。
- 不改判据命令、`goals/AC-164-*.md`、四条地址承诺与假形态；不加 `retries`/`skip`/`todo`，不删任何重承断言。
- 负控制里恢复夹具**不得**用 `git checkout --`（会连本任务的修复一起丢掉）；用旁路备份 `cp` 恢复并在完成后 `diff -q` 证明逐字一致。恢复 `server/index.ts` 的变异可以用 `git checkout -- server/index.ts`（本任务不修改该文件）。

## Plan

1. **夹具对齐组合根。** 把 `:1019` 的 `createSessionHostsRouter({ sessionHostManager })` 改成传入与 `server/index.ts:2109-2143` 同形的 `listSessions`（`sessionsDb.getAllSessions().map(...)` → `{appSessionId: session_id, provider, mode: lifecycle_mode ?? 'per-run', ownerUserId: user_id ?? null, providerSessionId: provider_session_id ?? null}`）与 `readSessionState`（`getSessionById`，archived ⇒ null）。注释点名它镜像的是那两段组合根接线，不是第二套实现。
2. **加组合根守卫。** 像既有 `compositionRootWire`/`compositionRootTurnWire` 一样，在起进程之前读 `server/index.ts`，断言 `createSessionHostsRouter({...})` 块内仍有 `listSessions:` 与 `readSessionState:`，并打印 `compositionRootListingWire ...`。这样组合根以后删/改名任一 seam，判据红在点名的那一腿而不是静默失去 host。
3. **加显式 listing 腿。** boot 三条会话之后、`readIdentity` 之前，读一次 `GET /api/session-hosts`，断言 A/B/C 三个 `appSessionId` 都出现在某个 host 的 `bindings` 里，`assertLeg('listingHosts', listed === 3, ..., { hosts: n, listed })`。这是本轮回归的直接读数，失败时在门禁的 500 字尾部应出现 `listingHosts=false`，而不是只剩下游的 `A.equalToSnapshot=false`。
4. **两个世界都跑。** 锚点继承环境（`RESIDENT_RUN_IS_TURN=1`）与 `env -u RESIDENT_RUN_IS_TURN`（`scripts/test.sh` 世界）各跑一次原命令，两次都退出 0 且四条地址读数、送达/无人轮/回放读数齐全。
5. **重取假形态。** 临时把 `server/modules/providers/list/claude/claude-host-driver.provider.ts` 的身份投影改成 App 自造的 `<slug>-<id6>`，确认判据退出 1 且红在 `equalToSnapshot=false`（**不是** `listingHosts=false`、不是 15s 等待超时）；`git checkout --` 还原后该文件不在 `git status --porcelain` 里。
6. **回归与契约。** 兄弟判据 `claude-resident-unattended-turn.test.ts`、`claude-resident-busy-input.test.ts` 各自独立进程退出 0（本轮实测分别为 `pass 1 / fail 0`）；`npm run typecheck`、`npm run lint` 退出 0；`git diff --name-only develop...HEAD` 只含 Touches。

## AC

- [x] 判据回绿（锚点 flag-on 世界）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-addressable.test.ts` 在 `RESIDENT_RUN_IS_TURN=1` 下退出 **0**、`ℹ pass 1` / `ℹ fail 0`、`elapsed=<n>ms` 且 `< 60000`；Evidence 贴原始 `[readings]`：A/B/C 均 `registryNameSource=derived`、`snapshotPeerName` 逐字等于注册表 `name`、`equalToSnapshot=true`、`selfWrittenNames=[]`；甲送达 `delivered=true`、乙 `run.source=unattended run.trigger=cross-session-message`、`replayed=produced>0`、`opened=true`。
- [x] 判据回绿（flag-off 世界）：同一命令在 `env -u RESIDENT_RUN_IS_TURN` 下也退出 **0**、`pass 1 / fail 0`，并打印同样的四条地址与送达读数；证明修复不是锚点环境碰巧。
- [x] listing 接线真的在夹具里：`grep -nE "listSessions:|readSessionState:" server/modules/providers/tests/claude-resident-addressable.test.ts` 在 harness 的 `createSessionHostsRouter(` 挂载块内命中两行；Evidence 贴夹具挂载片段与 `server/index.ts:2109-2143` 的对应片段，两者字段同形。
- [x] 组合根守卫有分辨力：一次全绿运行打印 `compositionRootListingWire ... 接 line`；临时删除 `server/index.ts` 里的 `listSessions:` 行 ⇒ 判据退出 **1** 且断言名点名缺失的 listing seam；`git checkout -- server/index.ts` 还原后 `git status --porcelain` 不含该文件，复跑退出 0。
- [x] 显式 listing 腿有分辨力：全绿运行打印 `listingHosts=3`（或 `hosts=3 listed=3`）且 `grep -n "assertLeg('listingHosts'"` 命中；把夹具的 `listSessions:` seam 从旁路备份副本里临时去掉（**回到本轮红态的挂法**）⇒ 判据退出 **1**，压平 stdout 的末 500 字节里能 `grep -o 'listingHosts=false'`，落盘诊断件 `falseLegs` 含 `listingHosts`；从备份恢复后 `diff -q` 逐字一致、复跑退出 0。
- [x] 假形态仍必红：把身份投影临时改成 App 自造的 `<slug>-<id6>` ⇒ 判据退出 **1**，断言原文含 `equalToSnapshot=false` 且**没有** `listingHosts=false`、没有 `waitFor timed out`；`git checkout -- server/modules/providers/list/claude/claude-host-driver.provider.ts` 还原后该文件不在 `git status --porcelain` 里。
- [x] 四条地址承诺与 handed-over 控制仍在：`grep -c` 在判据里命中 `registryNameSource`、`equalToSnapshot`、`selfWrittenNames` 与 handed-over 的 `'user'`；一次真实运行仍打印 A/B/C 的 `registryNameSource=derived`、`snapshotPeerName == registryName`、`selfWrittenNames=[]`，以及 handed-over 的 `registryNameSource=user`。
- [x] 没有靠重试换绿：`grep -nE 'retries|\.skip\(|\{ *skip:' server/modules/providers/tests/claude-resident-addressable.test.ts` 无命中；`git diff develop -- goals/` 输出为空（判据命令与 `expect` 未改）。
- [x] `npm run typecheck` 与 `npm run lint` 退出 0（lint 仅既有 warning）；兄弟判据 `claude-resident-unattended-turn.test.ts`、`claude-resident-busy-input.test.ts` 各自独立进程退出 0，逐条打印命令与退出码。
- [x] `git diff --name-only develop...HEAD` 只含 `## Touches` 的文件（若实测根因在夹具侧之外，先补 Touches 再落，不得越界改生产路由）。

## DoD

真实落地，不是「测试存在」：判据自己起**三个**真实 `claude` 常驻进程（记录 `which claude` 与 `claude --version`，true 二进制 + mock Anthropic 兼容端点 + 临时 `DATABASE_PATH` / `CLAUDE_CONFIG_DIR`），在锚点 flag-on 环境按原命令跑一次并贴 `[readings]` 原文：A/B/C 的 `snapshotPeerName` 逐字等于判据**独立**从 `<configDir>/sessions/<pid>.json` 读出的 `name`（`nameSource=derived`，直接 `cat` 该注册表文件与读数并排贴出，证明这是读来的、不是 App 算的）；甲以该 derived 名 `SendMessage` ⇒ `delivered=true`，乙真的开出一条 `source=unattended`、触发类型 `cross-session-message`、可由 `chat.subscribe(lastSeq=0)` 完整回放的 run（`replayed=produced>0`、`opened=true`）。

夹具保真度是交付物本身：harness 的 listing 路由必须与 `server/index.ts:2109-2143` 同形（并列贴两段），并由 `compositionRootListingWire` 守卫钉住；这不是「为了绿而加一个 seam」，而是把已经与生产不一致的夹具恢复成组合根的镜像。

失败必须可归因：把夹具的 listing seam 去掉后，门禁同款 500 字尾部能读到 `listingHosts=false`，落盘诊断件点名同一腿——这证明下一次门禁若再红，不必再从 `A.equalToSnapshot=false` 反推是哪条接线断了。

生产零改动：`git diff --name-only develop...HEAD` 只含判据文件与本任务文件；`session-hosts.routes.ts` 与 `server/index.ts` 都不在 diff 里。假形态（投影回落 `<slug>-<id6>`）仍红在地址断言，不是 listing 腿。

L_D / L_G 该轴仍暗，理由：本任务只把判据夹具对齐既有组合根接线并加两条诊断腿，不新增常驻/寻址领域能力，也不改模块/包关系。

## 完成记录

**落地物（零产品改动，只改判据夹具）。** 提交 `3510202be`（`test(ac164): mount listing seams in the addressable fixture and pin them`）只动 `server/modules/providers/tests/claude-resident-addressable.test.ts`：

- harness 的 `createSessionHostsRouter` 挂载按 `server/index.ts:2096-2143` 重建：传 `listSessions`（`sessionsDb.getAllSessions()` 映射 `appSessionId/provider/mode/ownerUserId/providerSessionId`）与 `readSessionState`（`getSessionById`，archived ⇒ null）。
- 组合根守卫扩展：在 `createSessionHostsRouter({...})` 自己的调用块（2096-2143）内查 `listSessions:` / `readSessionState:`，打印 `compositionRootListingWire`；缺任一 seam 在起进程前断言失败。
- 新增 `listingHosts` 显式腿：boot 三条会话后读一次 `GET /api/session-hosts`，要求 A/B/C 三个 `appSessionId` 都出现在某个 host 的 bindings 里。

**AC-1 判据回绿（锚点 flag-on 世界，`RESIDENT_RUN_IS_TURN=1`）。** 命令 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-addressable.test.ts` ⇒ 退出 **0**，`tests 1 / pass 1 / fail 0`，`duration_ms 9579.564203`，`[readings] elapsed=5203ms < 60000`：

```
[readings] compositionRootListingWire server/index.ts: listSessions: () => / readSessionState: (sessionId) => { (found=true block=2096-2143)
[readings] booted=true bootExits=0,0,0 bootAttempts=1,1,1 agentRequests=3 leg1=1451ms
[readings] listingHosts=3 hosts=3 listed=3 sessions=638db24b-a,638db24b-b,638db24b-c
[readings] session=A hostPid=1901551 hostState=idle registryName=claude-resident-addressable-fjobol-aa registryNameSource=derived registrySessionId=f981a997-3d3e-4e74-8139-0a7d438bbc4e registrySocket=present snapshotPeerName=claude-resident-addressable-fjobol-aa equalToSnapshot=true selfWrittenNames=[] titleHeldByApp="AC164 Addressable Alpha"
[readings] session=B hostPid=1902701 hostState=idle registryName=claude-resident-addressable-fjobol-3b registryNameSource=derived registrySessionId=2083f6ef-2cc1-48c1-a919-ba07f9bbde01 registrySocket=present snapshotPeerName=claude-resident-addressable-fjobol-3b equalToSnapshot=true selfWrittenNames=[] titleHeldByApp="AC164 Addressable Beta"
[readings] session=C hostPid=1903970 hostState=idle registryName=claude-resident-addressable-fjobol-6e registryNameSource=derived registrySessionId=626871ef-9a5d-4bb1-90df-ad5ba2286a38 registrySocket=present snapshotPeerName=claude-resident-addressable-fjobol-6e equalToSnapshot=true selfWrittenNames=[] titleHeldByApp=""
[readings] transcriptFile=f981a997-3d3e-4e74-8139-0a7d438bbc4e.jsonl transcriptsScanned=3 bindingProviderSessionId=null leg2=11ms
[readings] sendMessageInToolTable=true absentToolInToolTable=false tools=26 leg2=11ms
[readings] handed-over session=C-named requested=638db24b-handed-over exit=0 registryName=638db24b-handed-over registryNameSource=user snapshotPeerName=638db24b-handed-over selfWrittenNames=["638db24b-handed-over","638db24b-handed-over"]
[readings] addressSource=GET /api/session-hosts peerName=claude-resident-addressable-fjobol-3b
[readings] userTurn run.source=user run.trigger=none reportsBefore=0 roundExit=0
[readings] pidBefore=1901551 pidAfter=1901551 peerNameBefore=claude-resident-addressable-fjobol-aa peerNameAfter=claude-resident-addressable-fjobol-aa pidUnchanged=true nameUnchanged=true
[readings] sentFrom=claude-resident-addressable-fjobol-aa sentTo=claude-resident-addressable-fjobol-3b delivered=true sendExit=0
[readings] run.source=unattended run.trigger=cross-session-message runsBefore=0 runsAfter=1
[readings] replayed=9 produced=9 replayed-before=0 replayEventsBefore=0 replayedAtSubscribe=4 framesBeforeSubscribe=4 appSessionId=638db24b-b
[readings] buffered=true replayLanded=true opened=true
[readings] elapsed=5203ms
```

**AC-2 判据回绿（flag-off 世界）。** 同一命令 `env -u RESIDENT_RUN_IS_TURN` ⇒ 退出 **0**、`pass 1 / fail 0`、`elapsed=5099ms`；同样打印 `listingHosts=3`、A/B/C `registryNameSource=derived` / `equalToSnapshot=true` / `selfWrittenNames=[]`、`delivered=true`、`run.source=unattended run.trigger=cross-session-message`、`replayed=9 produced=9`、`opened=true`。

**AC-3 listing 接线真的在夹具里。** `grep -nE "listSessions:|readSessionState:" server/modules/providers/tests/claude-resident-addressable.test.ts` 在 harness 的 `createSessionHostsRouter(` 挂载块内命中两行（`listSessions: () => sessionsDb.getAllSessions().map(...)` / `readSessionState: (sessionId) => {`）；两段与 `server/index.ts:2109-2137` 字段同形：`appSessionId/provider/mode/ownerUserId/providerSessionId`，`getSessionById` + `isArchived`。

**AC-4 组合根守卫有分辨力。** 全绿运行打印 `[readings] compositionRootListingWire server/index.ts: listSessions: () => / readSessionState: (sessionId) => { (found=true block=2096-2143)`；临时删除 `server/index.ts` 的 `listSessions:` 行 ⇒ 退出 **1**，断言逐字 `the composition root must install the listing reader this fixture mirrors (server/index.ts createSessionHostsRouter block: listSessions: not found)`；`git checkout -- server/index.ts` 后 `git status --porcelain` 不含该文件，复跑退出 0。

**AC-5 显式 listing 腿有分辨力。** 全绿打印 `listingHosts=3 hosts=3 listed=3`，`grep -n "assertLeg('listingHosts'"` 命中；临时把夹具挂载还原成 bare `createSessionHostsRouter({ sessionHostManager })`（旁路备份 `tmp/ac164-addressable.test.ts.bak`）⇒ 退出 **1**，末 500 字节 `grep -o 'listingHosts=false'` 命中，落盘 `tmp/ac164-criterion-legs.json` 的 `falseLegs` = `["listingHosts"]`；`cp` 恢复后 `diff -q` 逐字一致，复跑退出 0。

**AC-6 假形态仍必红。** 临时把身份投影改成 App 自造 `app-invented-<appSessionId 前6位>`（`claude-resident-lifecycle-outcome-handlers.ts` 的 settled publish）⇒ 退出 **1**，断言原文含 `A.equalToSnapshot=false`（`snapshot=app-invented-e5a626 registry=claude-resident-addressable-vayyga-3b registryNameSource=derived`），**没有** `listingHosts=false`、没有 `waitFor timed out`；`git checkout --` 还原后该文件不在 `git status --porcelain`。

**AC-7 四条地址承诺与 handed-over 控制。** `grep -c`：`registryNameSource` 17、`equalToSnapshot` 13、`selfWrittenNames` 13；handed-over 的 `'user'` 在判据里命中（`registryNameSource === 'user'`）。真实运行仍打印 A/B/C `registryNameSource=derived`、`snapshotPeerName == registryName`、`selfWrittenNames=[]`，以及 handed-over `registryNameSource=user`。

**AC-8 没有靠重试换绿。** `grep -nE 'retries|\.skip\(|\{ *skip:' server/modules/providers/tests/claude-resident-addressable.test.ts` 无命中；`git diff develop -- goals/` 输出为空。

**AC-9 契约与兄弟判据。**

```
npm run typecheck     EXIT=0
npm run lint          EXIT=0（只剩既有 warning）
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-unattended-turn.test.ts   EXIT=0  pass 1 / fail 0
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-busy-input.test.ts       EXIT=0  pass 1 / fail 0
```

**AC-10 Touches。** `git diff --name-only develop...HEAD` 只含 `server/modules/providers/tests/claude-resident-addressable.test.ts`（任务文件由 task_write 提交）；`session-hosts.routes.ts` 与 `server/index.ts` 都不在 diff 里。

**DoD 独立性。** 判据自己起三个真实 `claude` 常驻进程（`which claude` → `/data/home/yale/.nvm/versions/node/v24.21.0/bin/claude`，`claude --version` → `2.1.337 (Claude Code)`）；`snapshotPeerName` 与判据独立从 `<configDir>/sessions/<pid>.json` 读出的 `name` 逐字相等（`registryNameSource=derived`）；甲以该名 `SendMessage` ⇒ `delivered=true`，乙产出 `source=unattended`、`trigger=cross-session-message`、可 `chat.subscribe(lastSeq=0)` 完整回放的 run（`replayed=produced=9`、`opened=true`）。

该轴仍暗,理由:本任务只把判据夹具对齐既有组合根接线并加两条诊断腿,不新增常驻/寻址领域能力,也不改模块/包关系。

## Touches

- `server/modules/providers/tests/claude-resident-addressable.test.ts`
- `tasks/gap-ac164-listing-fixture-missing-session-row-seam.md`
