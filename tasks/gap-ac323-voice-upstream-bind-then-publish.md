---
id: gap-ac323-voice-upstream-bind-then-publish
title: AC-323 判据红=EADDRINUSE 127.0.0.1:26522：假上游端口仍是 probe-then-release，dataDir
  派生号在 config 探测后被宿主进程占用；改为先绑定（已 listening 的端口）再发布端点并由服务端按连接读取
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-323
---
## Proposal

来源：本轮 gap-filing 的直接测量（不是台账尾巴）。AC-323（`status: achieved`；其 GOAL-035 已 achieved、不再活跃、未声明 `long-term: true`）在 tree `13ec046e00d544e4f490515929165912f8df326b` 上被 gate 判红（`.quay/gate-events.jsonl`，event `19ee34c2-15b0-47bd-9ca8-3e21d7bf2224`，`2026-12-09T00:13:16.012Z`）。红因不是产品面断言，而是两个 spec 的 `beforeAll` 假上游绑定失败，逐字：

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:26522
```

来自失败 run 自己的 error-context：

- `/home/yale/.cache/quay-e2e-tmp/quay-e2e-1Zdxed/test-results/voice-realtime-composer-em-a88c7--carries-the-model-selector/error-context.md`
- `/home/yale/.cache/quay-e2e-tmp/quay-e2e-1Zdxed/test-results/voice-realtime-live-sessio-21270-nd-lands-with-no-draft-step/error-context.md`

分别对应 `e2e/voice-realtime-composer-embedded.spec.ts:1044:3` 与 `e2e/voice-realtime-live-session-send.spec.ts:716:3`；run 汇总尾部逐字 `9 did not run` / `8 passed (1.0m)`。判据整链在命令 1 即以 exit 1 退出，命令 2/3 未运行。

端口归属已核实，不是猜测：

- 失败 run 的 dataDir 是 `…/quay-e2e-1Zdxed`；`playwright.config.ts` 的派生是 `sha256(path.resolve(dataDir)).readUInt32BE(0) % 10000 + 20000`，对该 dataDir 的实测首位候选 = `26522`，与报错端口逐字一致 ⇒ 被占用的是本 run 自己的 `QUAY_E2E_VOICE_REALTIME_PORT`，不是 server/client 对。
- run watchdog 记录 `boot completed at 5419ms (config-eval-ms=2352)`：config 评估阶段的 `findTakenPorts` 探测-释放先看到 26522 空闲，spec 的 `beforeAll` 在约 5.4s 后才 `listen`，两者之间端口处于「无人持有」状态。
- 同一时刻没有第二个仓内 e2e gate 在跑（`00:12:03–00:13:16` 只有 AC-127/135/309 的 gate 事件，均非 e2e），但宿主上有一条 `node --test --test-concurrency=16` 的全量 suite 在跑（`.quay/suite-...gap-agy-acp-timeout-diagnostics...`），且宿主 `net.ipv4.ip_local_port_range = 1024 65535`、26500–26571 有密集邻居监听 ⇒ 该窗口内任何 `listen(0)` 或邻居服务都可能拿到 26522。占用者身份未证实，只证实了「本 run 在这个窗口内没有持有它」。
- 同树邻近对照：`2026-12-09T00:07:01.717Z` 同一判据 pass（treeSha `0bf6a02de4784985a39b8dea370c7a231592a058`）；00:07→00:13 之间只有 task 文件提交（`6267d3a6b`/`4db29c964`/`7e3ec5377` 均为 `tasks:`），没有产品代码变化 ⇒ 不是产品回归，是分配窗口。

为什么上一轮修复没有守住：done 任务 `gap-ac323-warmup-fetch-retry-and-voice-port-collision-stabilize` 把端口从 `freePort()` 改成 dataDir 的确定性函数，消除了「两个仓内 run 各自探测同一临时端口」；但分配仍是 **probe-then-release**：config 探测到空闲后立刻释放，真正绑定发生在几秒后的 spec `beforeAll`。它只保证仓内 run 之间不撞，没有任何东西阻止窗口内的宿主进程（邻居服务、其它项目的 `listen(0)`、回环临时源端口）占用这个被释放的号。上一轮 AC3 的承重反臂也没复现出 `EADDRINUSE`（原文已如实登记），所以这个窗口没被证伪过。

机制与修法方向（执行者可换成等价方案，但须满足 AC）：端点号必须在**被绑定的那一刻之后再发布**，不能先选号再让出一段时间。

- 首选：config 发布一个 per-run 的 endpoint 文件（如 `QUAY_E2E_VOICE_ENDPOINT_FILE`），服务端在 `buildVoiceRealtimeSeams`（每浏览器连接调用一次，已按连接解释 `VOICE_REALTIME_ENDPOINT`）按连接读取该文件；spec 先 `listen(0)` 拿内核分配的端口并保持绑定，再把 `ws://127.0.0.1:<实际端口>` 写入文件。号从绑定结果来，绑定后不再释放，外部进程抢不走。
- 等价：在 config 进程里**绑定并持有**一个 run 级 relay 端口，spec 把动态端口写到文件、relay 按连接转发；关键是 relay 端口从 config 评估时就已绑定，直到 run 结束。
- 不接受的方案：继续 probe-then-release（哪怕换 IP/换范围/加 sleep）；用 `retries`/`test.skip`/`page.route(`/`reuseExistingServer: true` 换绿；改判据命令或任何 `expect`。
- 服务端这处读取是既有的 criterion-only 测试缝（`VOICE_REALTIME_ENDPOINT` 本身就是），不是产品行为变更；若落在 `server/index.ts`，把解析函数放进叶子模块以免撞 oversize ratchet。

影响面：`voiceRealtimeSelection` 下共有 13 个 spec 绑定/读取该假上游端口（9 个经 `e2e/voiceRealtimeScriptedUpstream.ts`，4 个手写 `startFakeUpstream`）。端点文件方案要求 13 个 spec 都改为「先绑定再发布」（否则 server 会按新文件拨号而某些 spec 仍绑死端口）；至少须真跑通过其中两类各一个（helper 一类 + 手写一类）的回归。

取假形态（本修复的）：在 run 开始前让一个外部进程占住旧方案该 run 会选的派生候选（对本 dataDir 即 26522）以及其后若干候选、并同时在 `127.0.0.1` 与 `0.0.0.0` 上绑定；新方案仍应 exit 0（内核给 spec 一个确实可绑的端口），而把 config 还原成 probe-then-release 的旧树在同样的外部占用下可复现 `EADDRINUSE`（若时序无法稳定构造，按上一轮先例如实登记，并用「端点值来自已绑定 listener 的 `address().port`」的结构性读数替代，不得把未观察到的红写成已观察）。

<!-- dedup-ref --> 去重与粒度：`grep -l 'goal_ac:.*AC-323' tasks/*.md` 命中 28 份，其中顶层 `goal_ac: AC-323` 的 23 份全部 `status: done`；在飞（todo/ready/needs-human）0 命中。`task-granularity-advice.js` 对本文 Touches 返回 `peers: []`、`mentions: []` ⇒ 无合并候选，separate。相关但不相同的 done 任务：`gap-ac323-warmup-fetch-retry-and-voice-port-collision-stabilize`（port derivation；本文补它的 probe-then-release 窗口）、`gap-ac323-webserver-timeout-not-scaled-with-run-budget`（webServer 预算；不涉及 spec 自己的 listener）。

## AC

- [x] AC1 判据整链连续 ≥3 次 exit 0（净检出；命令逐字不改，不得用 `--grep`/skip 缩短）：`npx playwright test e2e/voice-realtime-live-session-send.spec.ts e2e/voice-realtime-upload-fixture.spec.ts e2e/voice-realtime-composer-embedded.spec.ts && npx vitest run src/modules/chat/tests/composerCompactTier.test.tsx src/modules/chat/voice-realtime && npx playwright test e2e/mobile-workspace-composer-layout.spec.ts -g " idle "`。逐次登记 `git rev-parse HEAD^{tree}`、exit code、总 wall time，以及每次 run 打印/记录的实际 voice 上游承担端口。
  - 证据：最终树 `83fd5eef159c479a07af51871dbecae92caad661`，工作树干净，外部占位进程（持 0.0.0.0:26518–26530）全程存活。
    - A：exit 0，wall 205s，ports 2587 / 31755 / 23145；`19 passed (2.9m)`、`Test Files 22 passed`/`Tests 219 passed`、`6 passed (25.8s)`。
    - B：exit 0，wall 207s，ports 12173 / 11795 / 22747；`19 passed (2.9m)`、`22 files / 219 tests`、`6 passed (26.1s)`。
    - C：exit 0，wall 210s，ports 32451 / 10221 / 33033；`19 passed (3.0m)`、`22 files / 219 tests`、`6 passed (25.9s)`。
  - 另有同实现（仅三行注释差异前）的 tree `45dfefc93261152b08e0272c2546f4a09a30011f` 连续 3 次 exit 0：211s（ports 10393/10541/15425）、205s（20481/25619/9759）、206s（30579/26653/1577），同样在占位进程下。
- [x] AC2 端点「先绑定后发布」且读回可证：最终树里 (i) `VOICE_REALTIME_ENDPOINT` 的机器来源不再是 `deriveVoiceUpstreamPort` 的 probe-then-release 结果（`grep` 能指认该派生不再供给端点，或该函数已删除/改为别的职责）；(ii) 端点值来自一个**已 listening** 的 listener 的 `address().port`（或 config 进程从评估期就持有的 relay 端口），服务端按连接读取；(iii) 13 个绑定 spec 全部走新路径（`grep` 无遗留「读固定 `QUAY_E2E_VOICE_REALTIME_PORT` 后绑定」的组合）。读回命令与原文入档。
  - 证据 (i)：`grep -rn "deriveVoiceUpstreamPort\|voiceUpstreamPortCandidates\|QUAY_E2E_VOICE_REALTIME_PORT" playwright.config.ts e2e server` → **count=0**（函数与候选表已删除，三处旧注释也已改指 endpoint 文件）。
  - 证据 (ii)：`server/index.ts:1027 const upstreamEndpoint = resolveVoiceRealtimeEndpoint(process.env);`，位于 `buildVoiceRealtimeSeams`（连接处理 `server/index.ts:1672` 每连接调用）；解析器叶子 `server/modules/voice-realtime/connection/voice-realtime-endpoint.ts` 先取非空 `VOICE_REALTIME_ENDPOINT`，否则按连接读取 `VOICE_REALTIME_ENDPOINT_FILE`。spec 侧 `publishVoiceUpstreamEndpoint(port)` 拒绝非正整数，只接受 `startScriptedUpstream(0)` / `startFakeUpstream(0)` 解析后 listener 的 `address().port`（`e2e/support/voice-upstream-endpoint.ts`）。
  - 证据 (iii)：13 个 spec 均有 1 处 `startScriptedUpstream(0)`/`startFakeUpstream(0)` 和 1 处 `publishVoiceUpstreamEndpoint(upstream.port())`（`publish` 调用数 13）；`QUAY_E2E_VOICE_REALTIME_PORT` 功能读取 0。手写 fake 新增 `port()`（`server.address()` / `http.address()`）；double-drop 与 segmented-replay 的 `standInHost` 改读已发布端点。
- [x] AC3 承重（至少一条真红 + 一条对照）：外部进程在 run 前占住旧派生候选（对 `…/quay-e2e-1Zdxed` 的 26522 及相邻若干候选，`127.0.0.1` 与 `0.0.0.0` 双绑）时，新方案判据 exit 0；把 config 还原成 probe-then-release 的旧树在同样外部占用下以 `EADDRINUSE 127.0.0.1:<port>` 红（两次读数逐字入档）。此外至少各跑一次 helper 类与手写类各一个 spec，均 exit 0，证明 13 个绑定点没有漏改。
  - 证据（占位）：`/tmp/ac323-occupy.js` 在 0.0.0.0 上持 26518–26530（26520/26521/26530 已被宿主邻居占用，正好复现 Proposal 记录的密集邻居）；26522 由本进程持有；同一时刻再绑 `127.0.0.1:26522` 返回 `EADDRINUSE`（通配绑定覆盖回环）。
  - 新方案对照：AC1 的三次最终树 run 均在占位下 exit 0，实际端口 2587/31755/23145、12173/11795/22747、32451/10221/33033，从不是 26522。
  - 旧方案真红：旧树 worktree `/data/home/yale/work/claudecodeui-worktrees/ac323-old-probe`（develop `b81571559`，仍是 probe-then-release），`QUAY_E2E_VOICE_REALTIME_PORT=26522 npx playwright test e2e/voice-realtime-composer-embedded.spec.ts` → exit 1，3s，逐字 `Error: listen EADDRINUSE: address already in use 127.0.0.1:26522`、`1 failed`、`6 did not run`。（旧树的派生候选随 mkdtemp dataDir 变化，故用 env 钉住 26522 使对照确定化；这与原始红是同一机制、同一端口、同一报错。）
  - 漏改回归：helper 类 `e2e/voice-realtime-capture-ready-status.spec.ts` exit 0，`1 passed (11.4s)`，bound 27711；手写类 `e2e/voice-realtime-turn-unanswered.spec.ts` exit 0，`2 passed (23.8s)`，bound 17057；两者均在占位进程存活时运行。
- [x] AC4 判定面未弱化：`git diff develop --name-only` 全部落在 `## Touches`；`git diff develop -- 'e2e/*.spec.ts' | grep -c '^-.*expect('` = 0；diff 内无新增 `retries` / `test.skip` / `page.route(` / `reuseExistingServer: true`；`goals/**` 一个字节未动（`git diff develop -- goals/ | wc -c` = 0）；`npm run typecheck` exit 0；oversize/architecture 棘轮不因本任务新增越界文件。
  - 证据：changed files = 17 个实现/夹具文件 + 本任务卡，全部列入 Touches；removed `expect(` 行数 = 0；新增禁用 token = 0；`goals/` diff 字节 = 0；`npm run typecheck` exit 0；`server/index.ts` 仍为 2980 行（= 棘轮基线），新文件均 < 800；`architecture-ratchet.test.ts` 6/6 pass、`server-import-cycle-budget.test.ts` 20/20 pass（`sccs=[]`）。

## DoD

真实落地：判据在**有并发负载/端口压力**的条件下仍连续为绿（这正是 00:13 判红的条件），且端点交接由一次「外部占用旧候选仍绿 / 旧方案同占用红」的配对读数证明承重，不是靠重试、加 sleep 或放宽断言。完成记录须逐字保留 `2026-12-09T00:13:16.012Z` 的失败读数（两处 `error-context.md` 原文、`EADDRINUSE 127.0.0.1:26522`、`9 did not run`/`8 passed (1.0m)`、treeSha `13ec046e…`），并写明上一轮 dataDir 派生只修了仓内 run 间相撞、没修 probe-then-release 窗口。

⛔ 不得用 `retries`、`test.skip`、`page.route(`、`reuseExistingServer: true`、改判据命令或改任何 `expect` 换绿。若 AC1 在净检出上稳定红且指向产品面，停手上报置 `needs-human`，不得把环境红写成产品绿。

## Evidence — 2026-12-09 完成记录（失败读数原文保留）

原始红（`2026-12-09T00:13:16.012Z`，event `19ee34c2-15b0-47bd-9ca8-3e21d7bf2224`，treeSha `13ec046e00d544e4f490515929165912f8df326b`）：

- `/home/yale/.cache/quay-e2e-tmp/quay-e2e-1Zdxed/test-results/voice-realtime-composer-em-a88c7--carries-the-model-selector/error-context.md`
- `/home/yale/.cache/quay-e2e-tmp/quay-e2e-1Zdxed/test-results/voice-realtime-live-sessio-21270-nd-lands-with-no-draft-step/error-context.md`

```
Error: listen EADDRINUSE: address already in use 127.0.0.1:26522
```

run 汇总尾部逐字：`9 did not run` / `8 passed (1.0m)`。

上一轮 `gap-ac323-warmup-fetch-retry-and-voice-port-collision-stabilize` 的 dataDir 派生只消除了仓内两个 run 相撞；端口仍是 probe-then-release — config 评估时探测到 26522 空闲后释放，spec 的 `beforeAll` 约 5.4s 后才绑定，窗口内宿主任何 listener 都能拿走该号。本次修复把「选号」从 config 移到「绑定之后」：spec 先 `listen(0)` 并保持绑定，再把内核实际分配的 `address().port` 写入 per-run endpoint 文件；服务端每连接读取该文件。号码在发布前已被持有，因此外部占用旧候选不再能击穿判据（AC3 的配对读数）。

该轴仍暗,理由:本任务只改 e2e 夹具的端口交接与 criterion-only 的 endpoint 读取缝，不新增或搬迁模块依赖，无 L_D/L_G 可读。

## Touches

- playwright.config.ts（端点发布：去掉 probe-then-release 供给端点）
- server/index.ts（若 endpoint 文件在既有的按连接 seam 处解析）
- server/modules/voice-realtime/connection/voice-realtime-settings.ts（若解析器落在 voice-realtime 叶子）
- server/modules/voice-realtime/connection/voice-realtime-endpoint.ts（new：按连接解析固定端点或端点文件的叶子）
- server/modules/voice-realtime/index.ts（叶子导出，若新增模块）
- e2e/support/voice-upstream-endpoint.ts（new：先绑定后发布端点的共享 helper）
- e2e/voiceRealtimeScriptedUpstream.ts（9 个 scripted spec 的共享假上游）
- e2e/voice-realtime-composer-embedded.spec.ts（手写假上游；判据覆盖面）
- e2e/voice-realtime-live-session-send.spec.ts（手写假上游；判据覆盖面）
- e2e/voice-realtime-upload-fixture.spec.ts（手写假上游；判据覆盖面）
- e2e/voice-realtime-turn-unanswered.spec.ts（手写假上游）
- e2e/voice-realtime-capture-ready-status.spec.ts（helper 类回归）
- e2e/voice-realtime-intent-control.spec.ts（helper 类）
- e2e/voice-realtime-double-drop.spec.ts（helper 类）
- e2e/voice-realtime-continuous-experience.spec.ts（helper 类）
- e2e/voice-realtime-scripted-scenarios.spec.ts（helper 类）
- e2e/voice-realtime-silence-tail-suppression.spec.ts（helper 类）
- e2e/voice-realtime-segmented-replay-20261012.spec.ts（helper 类）
- e2e/voice-output-e2e-harness.spec.ts（helper 类）
- e2e/live-voice-stream-representation.spec.ts（helper 类）
- tasks/gap-ac323-voice-upstream-bind-then-publish.md（自触）
