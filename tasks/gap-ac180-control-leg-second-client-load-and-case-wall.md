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

- **假形态承重**：临时把 `src/modules/chat/hooks/useChatComposerState.ts` 的 Enter 处理改成直接调底层 `handleSubmit`（即 AC 原文点名的假形态：绕过记录常驻意图的提交入口），(a) 必须在 `lifecycleMode in createBody` 或 `createdMode === 'resident'` 具名断言处 `EXIT=1`；还原后同一命令 `EXIT=0`。若变异后仍绿，说明判据空转，本任务不算完成。（2026-12-20 勘误：该臂已被 `9ddf7c1bb` 抽空——意图搬到 hook 选项 `newSessionLifecycleMode`，直调 `handleSubmit` 与表单提交读到同一个值；改用 AC4 现在的等价臂。）
- **导航真复用 SPA**：一次 `--trace on` 的运行里，文档型导航（`_resourceType: document`，URL = 客户端根）恰好 1 次（beforeAll 的冷加载）；(a)、(b) 两条腿的页面切换不再产生文档请求，且 (b) 的 `POST /api/providers/sessions` 请求体仍带 `lifecycleMode: "per-run"`。

## Plan

1. **基线**：记 `uptime` load1、`git rev-parse 'HEAD^{tree}'`、`grep '"item_id":"AC-180"' .quay/gate-events.jsonl | tail -3`；确认失败是 `Test timeout of 45000ms exceeded`（(b) 腿）而不是 AC-180 断言红。
2. **改导航**：`openResidentComposer` 加「已在应用内则走 SPA」的分支；`restoreSession` 对已加载页面改用 `page.evaluate` 写同样键。保留冷页 `page.goto('/')` 作为唯一文档加载。
3. **放大 case 墙**：`test.describe.configure({ timeout: 90_000 })`，并把上方 55s/60s 的注释依据改成已声明的 340s 文件预算与 360000ms 闸。
4. **同步文件/闸预算**：`playwright.config.ts` 的 `SPEC_BUDGET_MS` 与 AC-180 记录的 `timeoutMs` 按 Proposal 第 3 条改，注释写明本轮失败读数与算术。
5. **直跑**：连续 ≥3 次 `npx playwright test e2e/resident-enter-send.spec.ts`，每次记 `EXIT`、`2 passed (…)`、整轮 wall、跑前 load1、`session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；输出不得含 `Test timeout of`。
6. **SPA 正读**：一次 `npx playwright test e2e/resident-enter-send.spec.ts --trace on`，(b) 腿通过；从 trace 的 `*-trace.network` 数文档型 `GET <clientBaseURL>/` 次数 == 1，并读 (b) 的 creation POST 请求体。
7. **假形态正控（等价臂）**：临时删除 `src/modules/chat/ChatInterface.tsx` 的 `newSessionLifecycleMode: lifecycleModeForCreate(),` 一行（当前 :899）⇒ (b) 在 `createdMode` 处红（`Expected: "per-run" / Received: "resident"`）、(a) 仍绿；从 HEAD 还原该文件后复绿，`git diff -- src/** | wc -c` == 0。
8. **契约面**：`npm run typecheck`、`npm run lint` exit 0；`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-…md` 与本任务文件。

## AC

- [x] AC1 直跑稳定绿：连续 3 次 `npx playwright test e2e/resident-enter-send.spec.ts` 均 `EXIT=0` 且输出含 `2 passed`；每次贴跑前 `uptime` load1、整轮 wall、`session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；3 次输出均不含 `Test timeout of`，最大 wall < `340_000`。
- [x] AC2 预算已放大且可读：`grep -n "test.describe.configure({ timeout: 90_000 })" e2e/resident-enter-send.spec.ts` 命中 1 行；`grep -n "'resident-enter-send.spec.ts': 340_000" playwright.config.ts` 命中 1 行；`grep -n '^timeoutMs: 360000$' goals/AC-180-*.md` 命中 1 行；`grep -n 'SINGLE_SPEC_CEILING_MS = 55_000' playwright.config.ts` 仍命中。
- [x] AC3 两条腿复用已加载 SPA（无多余文档加载）：一次 `--trace on` 的运行里，对客户端根的文档型请求（`_resourceType: document`）恰好 1 次；同 trace 中 (b) 的 `POST /api/providers/sessions` 请求体含 `"lifecycleMode":"per-run"` 且响应 201；整次运行 `EXIT=0`、`2 passed`。
- [x] AC4 假形态仍红（承重；2026-12-20 人 yale 授权改写为等价臂）：临时删除 `src/modules/chat/ChatInterface.tsx` 中传给 composer hook 的 `newSessionLifecycleMode: lifecycleModeForCreate(),` 一行（当前 :899；`9ddf7c1bb` 后唯一承载「新会话常驻意图」的注入点）后复跑，(b) 必须在 `createdMode` 处红（`Expected: "per-run" / Received: "resident"`，`1 passed / 1 failed`），(a) 仍绿（resident）；从 HEAD 还原该文件后同一命令 `EXIT=0`、`2 passed`；贴两次原始输出，且 `git diff -- src/** | wc -c` == 0。⛔ 原文「直接调底层 `handleSubmit`」臂已因架构搬迁而空转（见「实测记录」），不再作为承重臂；该 AC 的原意（绕过记录常驻意图的入口必须红）不变，只把变异点换到当前承载意图的唯一位置。
- [x] AC5 判定面未弱化、diff 范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-…md` 与本任务文件；`git diff … -- src/** server/** | wc -c` == 0；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`npm run typecheck` 与 `npm run lint` exit 0。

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


## 实测记录（2026-12-19，worker；AC4 未满足 → needs-human）

WT=/data/home/yale/work/claudecodeui-worktrees/gap-ac180-control-leg-second-client-load-and-case-wall；实现提交 `e5f2318d6`（test(e2e): reuse the loaded SPA for the AC-180 legs and raise its case wall）。

- AC1（连续 4 次直跑，取后 3 次）：跑前 load1 35.16 / 33.80 / 33.56；整轮 wall 13710 / 14757 / 14665 ms；`2 passed (12.8s / 13.8s / 13.7s)`；均 EXIT=0、无 `Test timeout of`；每轮 `session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；最大 wall 14757 < 340000。（第 1 次：load1 35.03，`2 passed (18.0s)`，EXIT=0。）
- AC2：`grep -n "test.describe.configure({ timeout: 90_000 })" e2e/resident-enter-send.spec.ts` ⇒ `575:test.describe.configure({ timeout: 90_000 });`；`grep -n "'resident-enter-send.spec.ts': 340_000" playwright.config.ts` ⇒ `935`；`grep -n '^timeoutMs: 360000$' goals/AC-180-*.md` ⇒ `8`；`grep -n 'SINGLE_SPEC_CEILING_MS = 55_000' playwright.config.ts` ⇒ `440`。
- AC3（`npx playwright test e2e/resident-enter-send.spec.ts --trace on`，EXIT=0，`2 passed (14.1s)`）：客户端根（`http://127.0.0.1:31729/`，Accept: text/html）的文档型请求去重后恰好 1 次（`2026-12-19T20:30:15.745Z`，即 beforeAll 的冷加载；本版 trace 快照不带 `_resourceType`，按 Accept text/html + pageref 判定）；`(b)` 的 `POST /api/providers/sessions` 于 `20:30:26.506Z` 响应 201，请求体含 `"lifecycleMode":"per-run"`；`(a)` 同端点请求体无 lifecycleMode。
- AC4（未满足）：把 `src/modules/chat-composer/hooks/useChatComposerState.ts` 的 Enter 分支改为 `submitComposer()`（直调底层 `handleSubmit`）后复跑，EXIT=0、`2 passed (15.0s)`，(a)(b) 均绿——该假形态在现结构下不改变 createBody/createdMode。机制：`9ddf7c1bb`（2026-10-31）把常驻意图搬进 hook 选项 `newSessionLifecycleMode`（`useChatComposerState.ts:182,775`；由 `ChatInterface.tsx:899` 的 `lifecycleModeForCreate()` 在 render 时求值），form 提交与直调 handleSubmit 读到同一个值。从 HEAD 还原后复绿：EXIT=0、`2 passed (15.4s)`，`git diff -- src/** | wc -c` = 0。
- 等效负控（已实测，供人工改写 AC4 用）：删除 `ChatInterface.tsx:899` 的 `newSessionLifecycleMode: lifecycleModeForCreate(),` ⇒ EXIT=1、1 passed / 1 failed；(a) 仍绿（resident）；(b) 在 `createdMode` 处红：`Expected: "per-run" / Received: "resident"`。⇒ 意图路径只在 (b) 可观测，不在 (a)。
- AC5：`git diff --name-only $(git merge-base develop HEAD)` 仅 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-用-enter-键发送与点发送按钮等价-未勾选知情不能发出-勾选后落成常驻.md`、`tasks/gap-ac180-control-leg-second-client-load-and-case-wall.md`；`git diff … -- src/** server/** | wc -c` = 0；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` = 0；`npm run typecheck`、`npm run lint` exit 0。
- 未落地：worktree 保留；本任务未由执行者置 done（AC4 未满足），待人工裁定 AC4 与新架构的对应关系。

## AC4 裁定（2026-12-20，人 yale 授权改写）

- **为什么改写**：AC4 原文的假形态是「把 Enter 处理改成直调底层 `handleSubmit`」。`9ddf7c1bb`（2026-10-31）把常驻意图搬进 hook 选项 `newSessionLifecycleMode`（由 `src/modules/chat/ChatInterface.tsx:899` 的 `lifecycleModeForCreate()` 在 render 时求值），表单提交与直调 `handleSubmit` 读到同一个值 ⇒ 该变异不再改变 `createBody`/`createdMode`，2026-12-19 实测 EXIT=0、`2 passed`。原文路径 `src/modules/chat/hooks/useChatComposerState.ts` 也已过期（实际为 `src/modules/chat-composer/hooks/useChatComposerState.ts`）。
- **等价臂（已实测，2026-12-19 worker 读数）**：删除 `ChatInterface.tsx:899` 的 `newSessionLifecycleMode: lifecycleModeForCreate(),` ⇒ `EXIT=1`、`1 passed / 1 failed`；(b) 在 `createdMode` 处红（`Expected: "per-run" / Received: "resident"`），(a) 仍绿（resident）；从 HEAD 还原后 `EXIT=0`、`2 passed`。
- **裁定**：AC4 改写为上述等价臂；AC1/AC2/AC3/AC5 与 DoD 逐字不变，`criterion:` 命令与 `expect:` 全文未动，`src/**` / `server/**` 零改动。实现提交 `e5f2318d6` 保留在 worktree，等待重派验证与落地。

## 续做验证（2026-12-20，重派 worker；develop 已合入分支）

WT 同前；合并提交 `002118dcd`（merge develop；冲突只在任务文件，按 per-hunk union 取 develop 的 AC4 改写与 AC4 裁定段、保留本分支的实测记录）。所有读数均在本合并后的树上采集，HEAD^{tree}=`6d29e66bcc8fe3731e011792547c923179802658`。

- AC1（post-merge 连续 3 次直跑）：跑前 load1 26.44 / 26.94 / 28.73；整轮 wall 14053 / 14299 / 15072 ms；`2 passed (13.1s / 13.4s / 14.1s)`；均 EXIT=0、输出无 `Test timeout of`；每轮 `session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`；最大 wall 15072 < 340000。
- AC2：`grep -n "test.describe.configure({ timeout: 90_000 })" e2e/resident-enter-send.spec.ts` ⇒ `575`；`grep -n "'resident-enter-send.spec.ts': 340_000" playwright.config.ts` ⇒ `964`（develop 合并后行号由 935 前移到 964，值未变）；`grep -n '^timeoutMs: 360000$' goals/AC-180-*.md` ⇒ `8`；`grep -n 'SINGLE_SPEC_CEILING_MS = 55_000' playwright.config.ts` ⇒ `440`。
- AC3（`npx playwright test e2e/resident-enter-send.spec.ts --trace on`，EXIT=0，`2 passed (14.3s)`，wall 15384 ms，data-dir `quay-e2e-ehB6vV`）：`2-trace.network` 1812 条 resource-snapshot 中 `_resourceType === "document"` 恰好 1 条——`2026-12-20T13:04:03.898Z GET http://127.0.0.1:9605/ status=200`（beforeAll 冷加载）；两条腿的 SPA 切换未再产生文档请求；(b) 的 `POST /api/providers/sessions` 响应 201、请求体 `"lifecycleMode":"per-run"`（`initialMessage:"enter key per-run control"`）；(a) 同端点响应 201 且请求体无 `lifecycleMode`（`initialMessage:"enter key resident probe"`）。
- AC4（承重等价臂，post-merge 两次原始输出）：
  - 变异：删除 `src/modules/chat/ChatInterface.tsx:899` 的 `newSessionLifecycleMode: lifecycleModeForCreate(),` 后复跑 ⇒ `EXIT=1`、`1 passed / 1 failed (36.6s)`；(a) `✓` 仍绿（`session.lifecycle_mode=resident`）；(b) `✘` 在 `createdMode` 处红——`control.lifecycle_mode=resident`、`Expected: "per-run" / Received: "resident"`（断言文案 "a session created with the switch off must read per-run …"）。变异期间 `git diff -- src/** | wc -c` = 604。
  - 还原：`git checkout -- src/modules/chat/ChatInterface.tsx` ⇒ `git diff -- src/** | wc -c` = 0；复跑 `EXIT=0`、`2 passed (15.9s)`，`session.lifecycle_mode=resident`、`host.resident.bindsSession=true`、`control.lifecycle_mode=per-run`。
- AC5：`git diff --name-only $(git merge-base develop HEAD)` 仅 `e2e/resident-enter-send.spec.ts`、`playwright.config.ts`、`goals/AC-180-用-enter-键发送与点发送按钮等价-未勾选知情不能发出-勾选后落成常驻.md`（任务文件与 develop 同文，故不入 diff）；`… -- src/** server/** | wc -c` = 0；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` = 0；`npm run typecheck` EXIT=0、`npm run lint` EXIT=0（仅 warning）。
- 裸文件名扫描：`registry-bare-filename-scan.js --check` 在本树 exit 1，原因是 canary `supervisor-bus-identity.sh` 在本 checkout 无引用（非 quay 源码树）、carrier `plugin/scripts/quay-deliver.ts` 不存在，属 not-applicable；未在本树造 carrier。
- anti-drift：`anti-drift-touches-check.js` ⇒ `ANTI-DRIFT OK … 3 actual file(s), all within declared Touches (4 glob(s))`，exit 0。
- 留待 driver：fan-in 全量 suite 与 `.quay/gate-events.jsonl` 的 AC-180 尾部重判（DoD 由 driver 的 goal gate 执行）。

## Blocker

**2026-12-19T20:42:50.968Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 4/5，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：24dec059-f727-43c9-9f87-762ef5fe1b31
