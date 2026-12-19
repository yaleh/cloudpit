---
id: gap-ac180-control-leg-second-client-load-and-case-wall
title: AC-180 的 (b) 正控制腿被自己的 45s case 墙杀在第二次整页客户端加载上：让 (a)/(b) 复用 beforeAll 已加载的
  SPA、case 墙按内层等待放大到 90s（文件 340s / 闸 360s），判据命令与 (a)(b) 载重断言逐字不动
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-180
---
## Proposal

来源：本轮 gap-filing 的**直接测量**（不是台账尾巴）。AC-180 `status: achieved`，其 GOAL-013 已 achieved、不再活跃，且未声明 `long-term: true`；本轮重跑判据 `npx playwright test e2e/resident-enter-send.spec.ts` 失败，故按 CURRENTLY FALSE 立案。失败不是任何一条 AC-180 断言，而是 (b) 正控制腿撞上 spec 自己的 45s case 墙；同判据在同一 treeSha `2ab1434b663db07b2bc170c53177fb6b7f536d2a` 上 `20:05:09.650Z` pass、`20:11:33.607Z` fail，随后在 `749bf8c3e25a7bcd20d8c3fccaa18234dc9a5fca` 上 `20:17:15.366Z` pass，是 fail→pass 的 flake 指纹，不是产品回归。

<!-- dedup-ref -->
机制去重读数（本轮实测）：`grep -rl "goal_ac: AC-180" tasks/*.md` 命中六条——`gap-resident-enter-send-bypasses-intent-and-consent-gate`、`gap-resident-enter-send-spec-still-drives-retired-tick`、`gap-ac180-enter-criterion-load-flake-stabilize`、`gap-ac180-enter-criterion-cold-start-boot-race`、`gap-ac180-enter-criterion-nav-poll-below-loaded-roundtrip`、`gap-ac180-enter-criterion-run-budget-below-cold-start-wall`，六条 `status` 逐字皆 `done`，在飞（todo/ready/needs-human）0 命中；`node /home/yale/.claude/plugins/cache/quay/quay/0.38.0/scripts/dist/task-granularity-advice.js --touches e2e/resident-enter-send.spec.ts --json` ⇒ `peers: []`、`mentions: []`。⇒ 无重复、无合并对象；六条 done 是更早修法未兜住的证据。

### 本轮失败的原始读数（失败运行自己的工件，不是推测）

失败目录 `~/.cache/quay-e2e-tmp/quay-e2e-HLww2C`：`test-results/.last-run.json` = `{"status":"failed","failedTests":["5e8ec5393f7381b5a45f-1aa3b704bd1acaa1060c"]}`；`test-results/resident-enter-send-AC-180-2aeeb-ill-sends-and-lands-per-run/error-context.md` 逐字写着：

- `Test timeout of 45000ms exceeded.`
- `Error: page.waitForTimeout: Target page, context or browser has been closed`（钉在 `openComposer` retry 循环的 `await page.waitForTimeout(500)` 处，`e2e/resident-enter-send.spec.ts:447`）
- 同一次调用 `1 passed (1.0m)` —— (a) 腿通过。

`trace.zip` 的 `test.trace` 时间线：case 起于 `14775ms`，`page.goto('/')` 于 `14798ms`，`expect(projectRow).toBeVisible({ timeout: 20000 })` 起于 `14976ms` 并在 `34982ms` 失败（正好 20s），随后 5 次 retry，`59788ms` 报 `Test timeout of 45000ms`。同窗口 `2-trace.network` 显示第二次整页加载的模块请求自 `20:10:46.840Z` 起 `status:-1`（`/src/shared/api/chatDrafts.ts`、`voiceConfig.ts`、`client.ts`、`requests.ts`）直到超时都未返回 —— 客户端模块图根本没有执行，项目行不可能出现。这是 Vite dev server 在该次文档重载里重新优化依赖的窗口，不是选项目被折叠。

### 机制：case 墙与内层等待仍按旧 55s 天花板定尺，且两个腿各付了一次多余的整页客户端加载

`gap-ac180-enter-criterion-run-budget-below-cold-start-wall`（done）只做了两件事：`playwright.config.ts` 的 `SPEC_BUDGET_MS['resident-enter-send.spec.ts']` 提到 `240_000`、AC 记录 `timeoutMs` 提到 `260000`。它没有放大 spec 自己的 `test.describe.configure({ timeout: 45_000 })`（`e2e/resident-enter-send.spec.ts:500`），也没有改 `openResidentComposer` 里无条件的 `page.goto('/')`（:472）。45s 与 20s 内层等待的注释仍按「60s 闸 / 55s 看门狗」写（:88、:399、:410）。文件预算抬到 240s 后，这些**按旧 cap 定尺的内部 deadline 成了整条栈里最先红的墙**（正是 `gap-ac180-enter-criterion-run-budget-below-cold-start-wall` 落地后没有 grep 的那一类常量）。

结构上，beforeAll 已经付清一次冷加载并停在 `/`，但：

1. (a) 的 `openResidentComposer` 又做一次 `page.goto('/')`（同 URL 的整页重载）；
2. (b) 从 `/session/<id>` 再做第三次 `page.goto('/')`。

第二次正是 Vite 依赖重优化窗口（本轮失败在第 3 次文档加载上）：`PROJECT_ROW_READY_MS=20_000` 在客户端执行之前就到期，45s case 墙随即杀掉用例。因此 45s 不是「不够大」这么简单——它和 20s/15s/20s 的等待一起，是一组按旧 55s 天花板定尺、彼此不相容的常量。

### 修法（只动量具与导航路径，判据命令/断言/读数逐字不动）

1. **不再付多余的整页客户端加载**：`openResidentComposer` 只在页面尚未加载应用（`about:blank` / `chrome-error://`）时才 `page.goto('/')`；已在应用内（`/` 或 `/session/<id>`）时经产品自己的侧栏 `New Session` 入口做 SPA 路由切换，复用已加载的模块图。`restoreSession` 的语义不变：已加载页面上用 `page.evaluate` 写同一对 localStorage 键，冷页才用 init script。
2. **case 墙按内层等待放大**：`test.describe.configure({ timeout: 45_000 })` → `90_000`。(b) 腿的内层上限是 row 20s + toggle 15s + 发送后 URL 20s + mode 20s = 75s，90s 留 15s 余量；两腿仍串行。
3. **文件与闸预算同步放大且保持 20s 间隔**：`SPEC_BUDGET_MS['resident-enter-send.spec.ts']` `240_000` → `340_000`（beforeAll 的 120s 上限 + 2×90s + 20s 余量 ≈ 320s，340s 是余量后的整轮 runaway guard）；AC 记录 `timeoutMs` `260000` → `360000`（闸比看门狗大 20s，越界时先写状态再退出）。
4. **明确不动**：`criterion:` 命令、`expect:` 全文、`openResidentComposer`/`openComposer` 里的所有等待值与投射读数、`SINGLE_SPEC_CEILING_MS = 55_000`、`BOOT_CEILING_MS`、`WEB_SERVER_TIMEOUT_MS`、全局 `timeout`；不加 `retries` / `repeat-each` / `test.skip` / `test.only` / `page.route(`；最终 diff 不改 `src/**`、`server/**`。

**判别性（必须能把「量具真被读」与「数字写大但空转」分开）**：

- **假形态承重**：临时把 `src/modules/chat/hooks/useChatComposerState.ts` 的 Enter 处理改成直接调底层 `handleSubmit`（即 AC 原文点名的假形态：绕过记录常驻意图的提交入口），(a) 必须在 `lifecycleMode in createBody` 或 `createdMode === 'resident'` 具名断言处 `EXIT=1`；还原后同一命令 `EXIT=0`。若变异后仍绿，说明判据空转，本任务不算完成。
- **导航真复用 SPA**：一次 `--trace on` 的运行里，文档型导航（`_resourceType: document`，URL = 客户端根）恰好 1 次（beforeAll 的冷加载）；(a)、(b) 两条腿的页面切换不再产生文档请求，且 (b) 的 `POST /api/providers/sessions` 请求体仍带 `lifecycleMode: "per-run"`。

## Plan

1. **基线**：记 `uptime` load1、`git rev-parse 'HEAD^{tree}'`、`grep '"item_id":"AC-180"' .quay/gate-events.jsonl | tail -3`；确认失败是 `Test timeout of 45000ms exceeded`（(b) 腿）而不是 AC-180 断言红。
2. **改导航**：`openResidentComposer` 加「已在应用内则走 SPA」的分支；`restoreSession` 对已加载页面改用 `page.evaluate` 写同样键。保留冷页 `page.goto('/')` 作为唯一文档加载。
3. **放大 case 墙**：`test.describe.configure({ timeout: 90_000 })`，并把上方 55s/60s 的注释依据改成已声明的 340s 文件预算与 360000ms 闸。
4. **同步文件/闸预算**：`playwright.config.ts` 的 `SPEC_BUDGET_MS` 与 AC-180 记录的 `timeoutMs` 按 Proposal 第 3 条改，注释写明本轮失败读数与算术。
5. **直跑**：连续 ≥3 次 `npx playwright test e2e/resident-enter-send.spec.ts`，每次记 `EXIT`、`2 passed (…)`、整轮 wall、跑前 load1、`session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；输出不得含 `Test timeout of`。
6. **SPA 正读**：一次 `npx playwright test e2e/resident-enter-send.spec.ts --trace on`，(b) 腿通过；从 trace 的 `*-trace.network` 数文档型 `GET <clientBaseURL>/` 次数 == 1，并读 (b) 的 creation POST 请求体。
7. **假形态正控**：临时改 Enter 路径直接调 `handleSubmit` ⇒ (a) 在具名断言处 `EXIT=1`；从 HEAD 还原该文件后复绿，`git diff -- src/** | wc -c` == 0。
8. **契约面**：`npm run typecheck`、`npm run lint` exit 0；`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-…md` 与本任务文件。

## AC

- [ ] AC1 直跑稳定绿：连续 3 次 `npx playwright test e2e/resident-enter-send.spec.ts` 均 `EXIT=0` 且输出含 `2 passed`；每次贴跑前 `uptime` load1、整轮 wall、`session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；3 次输出均不含 `Test timeout of`，最大 wall < `340_000`。
- [ ] AC2 预算已放大且可读：`grep -n "test.describe.configure({ timeout: 90_000 })" e2e/resident-enter-send.spec.ts` 命中 1 行；`grep -n "'resident-enter-send.spec.ts': 340_000" playwright.config.ts` 命中 1 行；`grep -n '^timeoutMs: 360000$' goals/AC-180-*.md` 命中 1 行；`grep -n 'SINGLE_SPEC_CEILING_MS = 55_000' playwright.config.ts` 仍命中。
- [ ] AC3 两条腿复用已加载 SPA（无多余文档加载）：一次 `--trace on` 的运行里，对客户端根的文档型请求（`_resourceType: document`）恰好 1 次；同 trace 中 (b) 的 `POST /api/providers/sessions` 请求体含 `"lifecycleMode":"per-run"` 且响应 201；整次运行 `EXIT=0`、`2 passed`。
- [ ] AC4 假形态仍红（承重）：临时让 Enter 路径直接调底层 `handleSubmit` 后复跑，(a) 在 `lifecycleMode in createBody` 或 `createdMode === 'resident'` 具名断言处 `EXIT=1`；从 HEAD 还原后同一命令 `EXIT=0`；贴两次原始输出，且 `git diff -- src/** | wc -c` == 0。
- [ ] AC5 判定面未弱化、diff 范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-…md` 与本任务文件；`git diff … -- src/** server/** | wc -c` == 0；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`npm run typecheck` 与 `npm run lint` exit 0。

## DoD

真实落地：合并后，driver 的下一轮 goal gate 重跑 AC-180 时 `npx playwright test e2e/resident-enter-send.spec.ts` 连续 ≥3 次 `EXIT=0`，且 (a)/(b) 两条腿的载重读数按原样打印并成立——(a) `session.lifecycle_mode=resident`、`host.resident.bindsSession=true`，(b) `control.lifecycle_mode=per-run`；`.quay/gate-events.jsonl` 的 AC-180 尾部重新是 `verdict: pass`（不再是 CURRENTLY FALSE）。完成记录贴出该 GateEvent 原文（`timestamp` / `treeSha` / `verdict` / `reason`）、AC1 的 3 次直跑读数、AC2 的 grep 原文、AC3 的 trace 读数、AC4 的两次原始输出。

完成记录须写明：这次修的是**判据的量具与导航路径**——case 墙 45s→90s、文件预算 240s→340s、闸 deadline 260s→360s、把 (a)/(b) 第二次整页 `page.goto('/')` 换成复用 beforeAll 已加载 SPA 的侧栏 `New Session` 入口——不是产品保证；`criterion:` 命令与 `expect:` 全文逐字未动，`src/**` / `server/**` 零改动。并写明六条更早 done 任务的分工（Enter 提交入口、判据设计、冷启动 boot 竞态、发送后 5s 轮询、整轮预算），以及为什么它们没兜住：本轮失败运行自己的 trace 显示第二次整页加载的模块请求 `status:-1` 挂住、`PROJECT_ROW_READY_MS=20_000` 在没有客户端执行时到期、45s case 墙随即杀用例；此前无一条放大 case 墙或去掉多余的整页加载。

⛔ 不得用 `retries`、`repeat-each`、`test.skip`、`test.only`、`page.route(`、改判据命令、改任何 `expect` 或放宽判据常量换绿。若 AC1 在净检出上仍稳定红（即判据在产品面为假），停手上报置 `needs-human`，不得把量具红写成产品绿。

该轴仍暗,理由:本任务只调整 e2e 判据的量具预算与前端导航路径，未新增或移除模块、依赖或跨层引用，L_D/L_G 无可比读数。

## Touches

- e2e/resident-enter-send.spec.ts (判据文件：case 墙、SPA 导航、restoreSession 在已加载页面上的写法)
- playwright.config.ts (SPEC_BUDGET_MS 的 resident-enter-send 条目 240_000 → 340_000)
- goals/AC-180-用-enter-键发送与点发送按钮等价-未勾选知情不能发出-勾选后落成常驻.md (timeoutMs 260000 → 360000)
- tasks/gap-ac180-control-leg-second-client-load-and-case-wall.md (自触)
