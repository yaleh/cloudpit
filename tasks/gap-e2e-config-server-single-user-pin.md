---
id: gap-e2e-config-server-single-user-pin
title: e2e 的 config 自有 webServer 未命名单用户逃生闸：SHARED_INSTANCE 缺省翻成多用户后整批 e2e 判据死在
  boot（AC-106 判据复绿）
status: ready
labels:
  - gap
  - defect
  - e2e
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-106
---
## Proposal

<!-- dedup-ref --> 机制去重（2026-12-21 立案时实测）：`grep -l '^goal_ac: *AC-106' tasks/*.md` 只命中 `gap-transcript-follow-on-content-resize`（**done**，它的产物 `e2e/transcript-follow.spec.ts` 就在盘上，其断言与实现未回退）；`node …/task-granularity-advice.js --touches playwright.config.ts --touches scripts/e2e-server-env.mjs --touches scripts/e2e-server-env.test.mjs` → `peers: []`、`mentions: []`，没有在飞任务改这个写面。相关但不同机制：`gap-shared-instance-multiuser-default-flip`（done）做了默认翻转、`gap-shared-instance-default-flip-rollout` / `gap-shared-instance-default-rollback-criterion`（needs-human）只做人工 rollout 证据与 AC-562 判据——本任务补的是那次翻转漏掉的一个 harness 入口，不重做翻转本身，也不改任何产品代码。

### 触发（本轮现场读数）

AC-106 的注册判据 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` 在 2026-12-21T15:20:41Z、15:21:50Z、15:27:41Z 三次 exit 1，红因**不是**用例断言，而是：

```
Error: Process from config.webServer was not able to start. Exit code: 1
```

该 run 的 data-dir（`~/.cache/quay-e2e-tmp/quay-e2e-*/server.stderr.log`）写着原因：

```
Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.
    at resolveSharedInstanceSessionSecret …
    at createSharedInstanceServices …
    at mountSharedInstanceRestGate …
    at server/main.ts …
```

进程在 bind 端口之前就退出。同一窗口内 AC-173（15:20:30Z、15:21:53Z）以同一形状失败，23:20–23:23 的一批 run 全部留下同一条 `SHARED_INSTANCE_SESSION_SECRET_MISSING`。

### 根因

`f1b3e67b4 feat(auth): make multi-user the shared-instance default`（ADR-008 §1）把 `SHARED_INSTANCE` 的**缺省**从单用户翻成多用户（`server/modules/auth/shared-instance/mode.ts` 的 `resolveSharedInstanceMode`：unset/空/未知 ⇒ `enabled: true, source: 'default'`）。同一提交为其它 harness 补了显式的逃生闸——

- `scripts/test.sh:134` 的 `export SHARED_INSTANCE=0`（fan-in harness）
- `scripts/server-suite.sh:80` 的 `export SHARED_INSTANCE=0`（`npm run test:server`）
- `scripts/acceptance-instance.mjs:435` 的 `SHARED_INSTANCE: '0'`

——但 `playwright.config.ts` **自己那两个 webServer 的 `env`** 没补。非语音选择下 config 的 server `cwd` 是 `CONFIG_DIR`（`envFreeServerRoot` 只对语音选择换成无 `.env` 的 shadow 根），而本仓 `.env` 里没有 `SHARED_INSTANCE`，于是该键在 server 进程里是 **unset** ⇒ 多用户 ⇒ 缺 secret 即 fail-closed。重装浏览器、加超时、重跑都治不了这个红。

### 为什么上一轮的修复没有失效（这一条决定本任务的范围）

AC-106 的**产品行为**没有回退，判据尾变假的红是 harness 起不来。本轮配对读数（同一棵树、同一条命令）：

| 臂 | 命令 | 读数 |
|---|---|---|
| 显式单用户 | `SHARED_INSTANCE=0 npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` | exit 0，`1 passed (18.8s)`，`boot: both webServers answered at 3812ms` |
| 出厂缺省 | `env -u SHARED_INSTANCE npx playwright test … -g "AC-106"` | exit 1，`Process from config.webServer was not able to start` |

`gap-transcript-follow-on-content-resize`（done、`goal_ac: AC-106`）的落地在 2026-12-19 仍是绿（gate-events `pass`，treeSha 68be31d34）；红是 12-21 那次默认翻转之后才出现的。所以本任务**不改** `e2e/transcript-follow.spec.ts`、不改产品的 follow 实现、不改 AC 判据文字。

### 方案

在 config 自有的 server webServer 的 `env` 里**无条件**命名单用户逃生闸，并把这份声明放进一个小模块里只写一次：

1. 新增 `scripts/e2e-server-env.mjs`：导出冻结的 `E2E_CONFIG_SERVER_ENV = { SHARED_INSTANCE: '0' }`，以及 `assertSingleUserEscapeHatch(env)`——值必须是**非空**字符串 `'0'`，否则抛出带修复提示的错误。`playwright.config.ts` 在自己的 `env` 组装处 spread 它，并在求值时对同一份对象调用该断言。
2. **无条件、字面量**：不要写成 `...(sel ? { SHARED_INSTANCE: '0' } : {})`，也不要读 `process.env`。Playwright 把 webServer 的 `env` merge 到调用者进程 env 之上，只有常量才能盖掉 anchor/部署会话导出的 `SHARED_INSTANCE=1`——与 config 里 `RESIDENT_RUN_IS_TURN` 已写明的同一条纪律（那条注释记载过判据在验证者自己环境里被 ambient 值打红的实测）。
3. **值非空是硬要求**：`server/load-env.ts:43` 只对 FALSY 键做 `.env` 回填（`if (key && valueParts.length > 0 && !process.env[key])`），写 `''` 会被 checkout 的 `.env` 替换、问题复发。这条由第 1 步的断言在 config 求值时就抓住，而不是靠 review。
4. 不影响需要多用户的判据：这些 spec 本来就自己 spawn 服务器、显式写 `SHARED_INSTANCE=1` 并把父进程的同名键擦掉（`e2e/mcp-settings.spec.ts:338`、`e2e/shared-instance-account-logout.spec.ts:125/193`、`e2e/settings-sidebar-reachability.spec.ts:90/422`、`e2e/shared-instance-ws-session-recovery.spec.ts`、`e2e/shared-instance-ui-rest-residuals.spec.ts`）。config 自有的服务器按 ADR-008 的「逃生闸必须被点名」跑单用户，与三个 harness 的既有做法一致。
5. 新增 `scripts/e2e-server-env.test.mjs` 作快速回归：pin 存在且为非空 `'0'`；把 `process.env.SHARED_INSTANCE` 设成 `'1'` 后动态 import，导出值仍是 `'0'`（挡回 `?? process.env.SHARED_INSTANCE` 的写法）；`assertSingleUserEscapeHatch` 对 `''` 与 `'1'` 都抛出。注意 `scripts/` 是 **checkJs strict**（`scripts/tsconfig.json` 的 `include: ["**/*.mjs"]`），新模块与测试都要带 JSDoc 类型并通过 `npx tsc --noEmit -p scripts/tsconfig.json`。

## Touches

- tasks/gap-e2e-config-server-single-user-pin.md
- playwright.config.ts
- scripts/e2e-server-env.mjs (new)
- scripts/e2e-server-env.test.mjs (new)

## AC

- [ ] AC1 `env -u SHARED_INSTANCE npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` exit 0，输出含 `1 passed` 与 `boot: both webServers answered`（注册判据逐字命令，clean shell 复现驱动/门的执行环境）
- [ ] AC2 `SHARED_INSTANCE=1 npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` exit 0——调用者环境里的多用户导出被 config 的 pin 盖掉，不被 server 继承
- [ ] AC3 取假形态（真跑、留输出、必须还原）：把 `scripts/e2e-server-env.mjs` 的 pin 临时改成 `SHARED_INSTANCE: '1'`（不补 secret），AC1 的命令 exit 1，且该 run data-dir 的 `server.stderr.log` 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；还原后 AC1 复绿。两次读数与 data-dir 路径逐字记入 Evidence
- [ ] AC4 `node --test scripts/e2e-server-env.test.mjs` exit 0，三条断言齐备：(i) pin 存在且为非空 `'0'`；(ii) `process.env.SHARED_INSTANCE='1'` 下动态 import 到的导出值仍为 `'0'`；(iii) `assertSingleUserEscapeHatch({ SHARED_INSTANCE: '' })` 与 `{ SHARED_INSTANCE: '1' }` 都抛错
- [ ] AC5 `npx tsc --noEmit -p scripts/tsconfig.json` exit 0（新模块与测试在 checkJs strict 下通过）
- [ ] AC6 `env -u SHARED_INSTANCE npx playwright test e2e/transcript-follow.spec.ts -g "AC-107"` exit 0——同一 spec 的另一条独立判据共用同一个 config webServer，证明修的是 harness 的 server 环境而不是 AC-106 这一条用例

## DoD

- [ ] 真实落地：在本任务 worktree 上真起过一次 playwright（真 server 进程、真 Vite、真 Chromium），AC1 与 AC6 的读数来自那次运行本身，不是只跑单测、只 grep 配置或只读 `--list`；那次运行的 `1 passed` 行与 boot 行逐字进 Evidence
- [ ] 负控如实记录且已还原：AC3 的变异只存在于两次读数之间，提交里不含该变异，最终树上 `grep -c "SHARED_INSTANCE: '0'" scripts/e2e-server-env.mjs` = 1
- [ ] 无运行残留：e2e 的 data-dir 保留（Playwright 自己的保留策略），不留 orphan 的 server/vite/chromium（以 `/proc/*/cwd` 指向本次 data-dir 的进程数为 0 收尾）

## 实测读数（立案时，2026-12-21T23:24–23:28+08:00，主检出 `/data/home/yale/work/claudecodeui`，HEAD 799831674）

- `SHARED_INSTANCE=0 npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → exit 0，`1 passed (18.8s)`；`[e2e] boot: both webServers answered at 3812ms`；`[e2e] server=9133 client=16653`。
- `env -u SHARED_INSTANCE npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → exit 1，`Error: Process from config.webServer was not able to start. Exit code: 1`（该 run data-dir `quay-e2e-ngiwuV/server.stderr.log` 即上面的 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 栈）。
- 同窗口的 driver 侧读数：`AC-106` 15:20:41Z / 15:21:50Z / 15:27:41Z 三次 `fail`，reason 逐字含 `Process from config.webServer was not able to start. Exit code: 1`；`AC-173` 15:20:30Z / 15:21:53Z 同形。
- 最后一次 AC-106 绿：2026-12-19T09:27:16Z `pass`（treeSha `68be31d342b53b555b14d49260f37d360abde0b7`）。AC-107 最后一次绿同为 2026-12-19T09:33:48Z。
- 盘上仍有 7 个 12-21 23:20–23:28 的 data-dir 带这条 stderr，可作 blast radius 的旁证。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只给 e2e 的 webServer 环境补一个显式环境变量、并新增一个零依赖的小模块与其单测，不新增包、目录或模块间依赖边（`scripts/` 内部叶子，config 单向 import），L_G/L_D 与 architecture-ratchet 读数不变。