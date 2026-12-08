---
id: gap-ac199-vite-prebundle-confighash-rejects-seed
title: AC-199 判据每次跑都冷预构建 Vite 依赖：per-run client-root 快照让 getConfigHash 的 root
  逐次不同 ⇒ seedViteCache 的 _metadata.json 永远被 Vite 丢弃重预构建，扇入负载下 25s 预热预算被冷优化吃满并
  abort（测试体从未执行）——让预构建被接受、判据负载下 ≤40s
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-199
---
## Proposal

来源：本轮 gap-filing 的**直接测量**（不是复述台账尾巴）。AC-199 记录 `status: achieved`，其 GOAL-015 已 `achieved`、不再活，且未声明 `long-term: true`，故台账 `gate=goal` 尾部按 CURRENTLY FALSE 交办。

判据物（逐字取自 `goals/AC-199-真实浏览器-从坞里停止任务与把前台工具转后台-状态以事件为准-连接中断时按钮置灰.md` 的 `criterion:`）：`npx playwright test e2e/activity-dock-background.spec.ts -g "AC-199"`。`expect:` 要求：点击任务停止**不乐观**改状态、事件到达才变 `stopped`；点击前台工具的「转后台」后任务面板随后出现该任务；终态任务不再有停止按钮；`page.routeWebSocket` 分区后两个按钮都 `disabled` 并带说明；**墙钟须实测不超过 40 秒**；取假形态「点击后立即置 stopped ⇒ 第一条读数必须红」。

### 本轮直接现测：判据在同一棵树上先绿后红，红在 beforeAll 的 Vite 预热

树 `git rev-parse HEAD^{tree}` = `2892092dfe21e2471229806d702147419c7849c3`（`HEAD=1d8737243`，`git status` 干净）：

```
2026-12-08T09:00:48.693Z goal-cli pass  treeSha 2892092dfe21…  "acceptance passed (exit 0)"
2026-12-08T09:05:48.435Z goal-cli fail  treeSha 2892092dfe21…  "acceptance failed (exit 1)"
```

同一棵树 5 分钟内 pass → fail，说明是**负载敏感**，不是代码回归。09:05:48 的失败 artifact 是 `/home/yale/.cache/quay-e2e-tmp/quay-e2e-o4O9SJ/test-results/activity-dock-background-a-65906-only-on-the-server’s-events/error-context.md`，`# Error details` 逐字：

```
Error: the client did not answer http://127.0.0.1:19085/@fs/home/yale/.cache/quay-e2e-tmp/quay-e2e-o4O9SJ/vite-cache/deps/react_jsx-dev-runtime.js?v=78a2b133 inside the 25000ms startup budget (This operation was aborted)
```

trace 时间线（`test.trace`）：`beforeAll hook` 起于 monotonic `5697ms`；`POST /api/debug-agent/scenarios` 于 `8240.7→8347.4ms` 结束；随后 `warmClientStartup` 跑满 **25 000ms**（`error` 在 `33364ms` 落盘）。即 `warmClientStartup` 的固定 `CLIENT_WARM_DEADLINE_MS = 25_000` 被吃满、abort，**测试体从未执行**，40s 断言根本没机会跑。

### 真因：每个 run 都冷预构建 Vite 依赖，seed 从未被 Vite 接受

`warmClientStartup` 的存在前提是「本 run 的依赖预构建已提交」。但失败的 run 是**在跑动中**才写出预构建的——o4O9SJ 的私有缓存 mtime（run 起始 marker `vite-cache/.quay-e2e-root` 于 `17:05:14.109` 写入）：

```
vite-cache/deps/react_jsx-dev-runtime.js  17:05:23.204   ← Vite 在 run 里现写
vite-cache/deps/_metadata.json            17:05:47.586   ← 33s 后提交（warm-up abort 的同一秒）
```

对照 09:00:48 的绿 run（UoQZYw，marker `17:00:28`）：`react_jsx-dev-runtime.js` `17:00:38`、`_metadata.json` `17:00:41`——同样是冷预构建，只是安静时 ~13s 就提交完，没撞 25s 预算。**两次都在冷预构建**，差别只在宿主负载把耗时从 ~13s 抬到 ~33s。

seed 为什么没生效（机械读数）：`playwright.config.ts` 的 `seedViteCache` 把 donor 的 `_metadata.json` 拷进本 run 私有缓存，但 Vite 的 `getConfigHash`（`node_modules/vite/dist/node/chunks/dep-CuuNgwUk.js:11390`）**把 `root: config.root` 计入 configHash**。而 `scripts/e2e-client-root.mjs`（2026-10-21 `dee50214d`，AC-345）把 client `webServer` 的 `cwd` 设成**每 run 一份**的检出快照（`.claudecodeui-clientroot-XXXXXX`），于是 `config.root` 逐 run 不同 ⇒ 拷贝来的 `_metadata.json` 的 `configHash` 永远不等于本 run 的 ⇒ Vite 打 `Re-optimizing dependencies because vite config has changed` 并重预构建全部 98 个 dep。四个兄弟 run 的读数（同一 lockfile）：

```
quay-e2e-yMAfOR configHash 6ea9670b  lockfileHash 2a5af906
quay-e2e-UoQZYw configHash 07b8795d  lockfileHash 2a5af906
quay-e2e-k3bN5l configHash cd77456a  lockfileHash 2a5af906
quay-e2e-o4O9SJ configHash b807d341  lockfileHash 2a5af906   ← 失败的 run
```

**`lockfileHash` 恒定、`configHash` 逐 run 不同**——这正是「configHash 吃了 per-run 的 root」的指纹。seed 的移植（`a7b4d411d`，2026-09-23）写在 client 快照（`dee50214d`，2026-10-21）**之前**，那时 `root` 还是 checkout；快照落地后 seed 的前提被打破，没人回头核过它。

### 为什么前几次修复没兜住

<!-- dedup-ref -->
机制去重读数（本轮立案实测）：`grep -rlnE "configHash|seedViteCache|dependencyCacheDonor|e2e-client-root|预构建|pre-bundle" tasks/` 命中的 AC-199 相关任务全部 `status: done`（`gap-ac199-criterion-wallclock-load-scaled-fixed-cost`、`gap-ac199-foreground-row-deterministic-open-handshake`、`gap-ac199-criterion-ledger-red-is-silent-e2e-death`、`gap-ac199-dock-stop-background-controls-browser`）；在飞（todo/ready/needs-human）扫描 `^goal_ac: *AC-199` ⇒ **0 命中**。相邻 done 任务：`gap-e2e-shared-vite-dep-cache-invalidates-inflight-page`（引入 seed）、`gap-ac345-client-root-serves-live-checkout-hmr`（引入 per-run root，打破 seed）、`gap-warmclientstartup-returns-on-one-dep-200-not-optimizer-quiescence`（把预热返回条件改成「优化器静默」，**只是等更久**，不消除冷预构建）。本条机制（configHash×root 的交互）与它们都不同：前两条各自正确，是**两者组合**让 seed 失效。

### 本条要什么

让判据的启动段**不再在 criterion 的 40s 预算里付冷预构建**，从而在扇入突发负载下也 exit 0 且 `AC-199 wall clock ≤ 40000`。允许的杠杆（worker 自选，但每条都要实测其墙钟贡献）：

1. **让 seed 被 Vite 接受**：在 `seedViteCache` 里把拷贝来的 `_metadata.json` 的 `configHash`（必要时含 `lockfileHash`）改写成**本 run** 的值；或让 client root 对同一源码树**稳定**（例如按源树哈希键控的快照路径），使 `getConfigHash` 稳定、donor 的 metadata 天然匹配。二者都必须验证 Vite 不再打印 `Re-optimizing dependencies`。
2. **别的消除冷预构建的机制**：只要 AC3/AC4 的负载臂与「不再重预构建」读数成立即可。

⛔ **不得**把 25s 预算调大当作修复（那只是把 cliff 挪高，40s 墙仍会被 ~33s 冷优化 + boot + 测试体一起撞穿）；⛔ 不得放宽/删除 40s 上限；⛔ 不得改 `goals/AC-199-…md` 的 `criterion:` / `expect:`；⛔ 不得弱化 `ac3.main` / `ac4.backgrounded` / `ac6.partition` / `ac7.falseForm` 任何一条读数。

## Plan

1. 建本条隔离 worktree（起点 = 开工时 `develop`），打印路径、`git rev-parse HEAD`、`HEAD^{tree}`，确认 `git status --porcelain` 空。
2. 机械复录红态证据：`cat` o4O9SJ 的 `error-context.md` 的 `# Error details` 段、`test.trace` 的 beforeAll/error 时间线、`vite-cache` 的 mtime 三行（marker / jsxdev / metadata），并复读四个兄弟 run 的 `configHash`/`lockfileHash`；写明 09:00:48 pass 与 09:05:48 fail 同树。
3. 读 `playwright.config.ts` 的 `seedViteCache`/`dependencyCacheDonor`/`viteCacheDir` 与 `scripts/e2e-client-root.mjs` 的 `resolveClientRoot`，在注释里钉死「configHash 吃 root ⇒ per-run 快照让 seed 永远被拒」的因果。
4. 实施修复（见 Proposal 的杠杆）。改 `server/**` 按 AGENTS.md 载入并遵守 `$backend-module-standards`；改 `src/**` 载入 `$frontend-module-standards`；本任务主体在 `playwright.config.ts` / `scripts/e2e-client-root*`。
5. 安静臂：出货命令逐字跑 ≥3 次，全部 exit 0 且自印 `AC-199 wall clock ≤ 40000`；同时打印 `[e2e] client warm-up: <N>ms` 与「Vite 未重预构建」的证据（本 run 的 `_metadata.json` 不被 Vite 在 webServer 启动后重写）。
6. 负载臂：用能复现膨胀的扇入突发（≥20 路并发兄弟 `npx playwright test`，对齐前序 AC-199 负载臂）重跑判据 ≥2 次，全部 exit 0 且 ≤40000；入档并发命令、并发度、`load1`、每次 warm-up/墙钟。负载臂墙钟必须与安静臂有可见差距，证明负载真的造出来了。
7. 假形态：强制冷（例如临时 `seedViteCache` 直接 `return` 或恢复 per-run 不匹配）⇒ 同一突发下判据必须以 o4O9SJ 的形态红（`did not answer … inside the 25000ms startup budget`）；记录后还原。
8. 不回归：`npx playwright test e2e/activity-dock-background.spec.ts -g "AC-194"` exit 0 且 ≤40000；`npm run typecheck`、`npm run lint` 绿；`node --test scripts/e2e-client-root.test.mjs` exit 0（若改了该模块）。
9. 若负载臂仍 >40000ms：停手，置 `needs-human`，附逐字读数；⛔ 不改上限、不把安静通过写成已修。

## AC

- [ ] AC1 红态真因机械入档：o4O9SJ 的 `# Error details` 逐字打印为 `Error: the client did not answer …/vite-cache/deps/react_jsx-dev-runtime.js?v=78a2b133 inside the 25000ms startup budget (This operation was aborted)`；`test.trace` 的 beforeAll 起止与 `error` 落点证明 warm-up 跑满 25 000ms 且测试体未执行；`vite-cache` 三行 mtime（marker `17:05:14.109` / jsxdev `17:05:23.204` / metadata `17:05:47.586`）证明冷预构建发生在 run 内；并写明 09:00:48 pass 与 09:05:48 fail 同树 `2892092d`。
- [ ] AC2 因果链可机械复核：`grep -n "root: config" node_modules/vite/dist/node/chunks/dep-*.js` 命中 `getConfigHash` 的 `root: config.root`；`grep -n "cwd: clientRoot\|resolveClientRoot" playwright.config.ts` 命中 per-run root；四个兄弟 run 的 `configHash` 两两不同而 `lockfileHash` 恒为 `2a5af906`；并指出 seed（`a7b4d411d`）早于 client 快照（`dee50214d`）落地。
- [ ] AC3 冷预构建消除：在安静臂的至少一次运行里，本 run 私有 `vite-cache/deps/_metadata.json` 的 mtime **不晚于** webServer 启动（即 Vite 未重写它），且该 run 不在 stdout 出现 `Re-optimizing dependencies because vite config has changed`；`[e2e] client warm-up` 实测显著小于旧的 25 000ms cliff（目标 ≤ 10 000ms）。机械判据：打印上述三行读数。
- [ ] AC4 负载臂达标：在 ≥20 路并发兄弟 `npx playwright test` 的突发下跑 ≥2 次，出货命令逐字不变、全部 exit 0，且自印 `AC-199 wall clock ≤ 40000`；入档并发命令、并发度、宿主 `load1`、每次 `client warm-up` 与墙钟，且负载臂墙钟与安静臂有可见差距。
- [ ] AC5 假形态仍红：强制冷（临时让 `seedViteCache` 不拷 / 恢复不匹配）后，同一突发下判据以 `did not answer … inside the 25000ms startup budget` 红；记录后还原（`git status --porcelain` 空）。
- [ ] AC6 读数与上限未弱化：`grep -n "toBeLessThanOrEqual(40_000)" e2e/activity-dock-background.spec.ts` 仍命中 AC-199 那处；一次运行日志里 `ac3.main click-instant: before=running after=running green=true`、`ac7.falseForm click-instant: before=running after=stopped green=false`、`ac4.backgrounded … toolUseId==foreground`、`ac6.partition … stopDisabled=true bgDisabled=true reasons=[…×≥2]` 逐字仍在；`git diff <base>..HEAD -- goals/` 为空。
- [ ] AC7 兄弟判据不回归：`npx playwright test e2e/activity-dock-background.spec.ts -g "AC-194"` exit 0 且 `AC-194 wall clock ≤ 40000`；`npm run typecheck` 与 `npm run lint` 退出 0；若改了 `scripts/e2e-client-root.mjs`，`node --test scripts/e2e-client-root.test.mjs` exit 0。

## DoD

真实落地：**在判据今天变红的那个条件**（扇入突发：≥20 路并发兄弟 `npx playwright test`，`load1` 明显高于安静）下，出货命令 `npx playwright test e2e/activity-dock-background.spec.ts -g "AC-199"` 逐字不变、退出 0，且自印 `AC-199 wall clock ≤ 40000`；并且该 run **不再付冷预构建**（AC3 的 `_metadata.json` mtime / 无 `Re-optimizing` 读数），即修复是「消除冷优化」而不是「把等待调长」。取假形态：强制冷后同一突发必须重新以 o4O9SJ 的 `25 000ms startup budget` 形态红（AC5）。40s 上限、`ac3.main` / `ac4.backgrounded` / `ac6.partition` / `ac7.falseForm` 四条读数、以及 `goals/AC-199-…md` 的 `criterion:` / `expect:` 一字未改；兄弟 AC-194 判据同文件重跑 exit 0 且 ≤40000。

L_D 该轴仍暗，理由：本任务只改 e2e 启动路径的 Vite 依赖预构建复用（client root 与 dep cache 的交互），不新增会话或坞的领域能力。
L_G 该轴仍暗，理由：同上；判定面仍由既有四条真实浏览器读数承担，本任务不新增领域读数。

## Touches

- playwright.config.ts
- scripts/e2e-client-root.mjs
- scripts/e2e-client-root.test.mjs
- e2e/activity-dock-background.spec.ts
- tasks/gap-ac199-vite-prebundle-confighash-rejects-seed.md
