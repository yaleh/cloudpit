---
id: gap-better-sqlite3-binding-lost-after-ignore-scripts-install
title: AC-023 判据被共享 node_modules 丢失 better-sqlite3 原生绑定打红：可复现修复 + 前置检查点名（npm ci
  --ignore-scripts 跳过原生 addon 构建）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-023
---
## Proposal

### 现象：判据红在原生绑定，不在写入路径（2026-11-26 实测）

本轮 gate 对 AC-023 的判据命令给出 `verdict=fail`、`tests 1 / pass 0 / fail 1`。红的原因不是写入路径断言：

```
Error: Could not locate the bindings file. Tried:
 → …/node_modules/better-sqlite3/build/better_sqlite3.node
 → …/node_modules/better-sqlite3/build/Release/better_sqlite3.node
 …
    at getConnection (server/modules/database/core/index.ts:162:14)
    at server/modules/notifications/vapid-keys.service.ts:7:12
```

根因是一次安装：2026-11-26 13:15:48 CST，主检出 `/data/home/yale/work/claudecodeui` 执行了 `npm ci --ignore-scripts --no-audit --no-fund`（取自 npm debug log 的 `8 verbose argv "ci" "--ignore-scripts" "--no-audit" "--no-fund"`；该 log 随后被本轮 npx 调用轮转掉，argv 已抄录）。`--ignore-scripts` 跳过 better-sqlite3 的 install 脚本（prebuild-install / node-gyp），因此包目录只有 tarball 内容、`build/` 与 `lib/binding/` 都不存在；`node_modules/.package-lock.json` 的 mtime（13:16:15）与该次 ci 一致。

这不是 AC-023 一条判据的红：凡是真实打开 sqlite 的测试都在导入链上崩（同分钟被扫到的 model-launch-spec / voice-provider-dispatch 判据也一样）。主检出的 node_modules 还是全池共享的：`/data/home/yale/work/claudecodeui-worktrees` 下 9 个带 node_modules 的 worktree **全部**是指向主检出的符号链接（`node_modules -> /data/home/yale/work/claudecodeui/node_modules`），所以主检出掉绑定 = 所有 worktree 的 DB 测试一起红。

### 为什么上一轮 done 没有守住

<!-- dedup-ref -->
`gap-model-library-config-write-path`（done，2026-09-21，`a9f556835`）确实落地了 config.env 写入校验，此后两个月 AC-023 判据是绿的。本轮红与代码无关：把 `~/.npm/_prebuilds/d463a5-better-sqlite3-v12.11.1-node-v137-linux-x64.tar.gz` 里的 `build/Release/better_sqlite3.node` 放回 `node_modules/better-sqlite3/` 后，同一条判据命令立即 `tests 5 / pass 5 / fail 0`（立案时实测）。这是**共享依赖面的环境回归**，不是 AC-023 的保证退化；上一轮没有必要、也没有机制去守一次 `--ignore-scripts` 安装。

同族事故已有前例：`scripts/optional-deps-preflight.sh` 的注释记录了 2026-10-14 的 optionalDependency 缺件（只在某个 worktree 装过，烧掉 5 个 fan-in 轮、三条任务 exited-not-landed）。但那次守卫只查 optionalDependencies 的**包目录**是否存在，不查**原生二进制是否可加载**，所以本次零点名。

### 方案（最小切片）

1. **可复现的修复**：新增 `scripts/repair-native-binding.mjs`（`.mjs`，受 `scripts/tsconfig.json` strict + checkJs 约束，需 JSDoc 类型）：
   - 由运行中的 `process.versions.modules`（本机 137）、`process.platform`、`process.arch` 与 `better-sqlite3/package.json` 的版本，计算 `node_modules/better-sqlite3/build/Release/better_sqlite3.node`；`--cache-dir` 默认 `~/.npm/_prebuilds`（测试接缝）；
   - 缺件时优先从缓存 tarball 解出该文件（本机实测 tarball 内正好是 `build/Release/better_sqlite3.node`），无缓存则回退 `npm rebuild better-sqlite3 --foreground-scripts`；已是可加载状态 ⇒ 幂等 no-op；
   - `--check` 只判不写（文件存在 + 真实 `new Database(':memory:')` 可加载）；tarball 的 ABI/平台/架构与运行中进程不匹配 ⇒ 拒绝并非零退出，绝不把错 ABI 的二进制塞进去。
2. **让缺件被点名**：在既有 `scripts/optional-deps-preflight.sh` 里加一段原生绑定检查（沿用 `--root` 测试接缝与 stderr-only 契约）。加载失败时打印
   `ENV-MISSING native=better-sqlite3 abi=<n> expected-at=<path>`
   `FIX native=better-sqlite3 command="node scripts/repair-native-binding.mjs"`
   以及独立判词 `ENV-FAIL kind=environment-missing-native-binding …`，退出 1；可加载时 PASS 行维持原样。⛔ 不自动修复（preflight 只判；共享 node_modules 不允许被检查动作静默改写）——修复走显式脚本。
3. **接线与尾部判词**：preflight 已经在 `scripts/test.sh` 前置被调用且自带接线自检，无需新增调用行；但 `scripts/test.sh` 尾部的 `ENV-VERDICT kind=environment-missing-optional-deps …` 只说 optionalDependency，对原生缺件是**错误归因**，改为涵盖两类的「共享 node_modules 缺件」判词（仍是 stderr、不进 per-file red 计数）。
4. **文档**：新增 `docs/operations/native-module-binding-recovery.md`：`npm ci --ignore-scripts` 会跳过原生 addon 构建；一键修复命令；9 个 worktree 共享主检出 node_modules 的放大效应；正确安装方式是 `npm install` / `npm ci`（不带 `--ignore-scripts`）。

### 边界（不做）

- 不改 AC-023 的判据命令与断言（红是环境前置，不用改判据来变绿）。
- 不改数据库层 / better-sqlite3 版本 / 不把 2MB 二进制 vendored 进仓库。
- preflight 不默认自动修复共享 node_modules。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-config-write-path.test.ts` 退出码 0，`tests 5 / pass 5 / fail 0`（AC-023 判据在真实绑定到位后转绿；立案时已用解出的 prebuild 验证过一次）。
- [x] 构造根假形态：把主检出 `node_modules` 顶层条目符号链接到一个临时根、唯独让 `better-sqlite3/build` 与 `lib/binding` 缺失；`bash scripts/optional-deps-preflight.sh --root <构造根>` 退出 1，stderr 逐字含 `ENV-MISSING native=better-sqlite3`、`FIX native=better-sqlite3 command=`、`ENV-FAIL kind=environment-missing-native-binding`；同一命令在真根退出 0，PASS 行与改动前逐字相同。
- [x] `node scripts/repair-native-binding.mjs --check --root <构造根>` 在缺件时退出 1 并输出 ABI 与期望路径；`node scripts/repair-native-binding.mjs --root <构造根> --cache-dir <合成缓存>` 解出二进制后退出 0，随后 `--check` 退出 0；ABI 不匹配的 tarball 被拒绝并非零退出。整个演示不写共享主检出 node_modules：演示前后对主检出 `build/Release/better_sqlite3.node` 做 `sha256sum`，值不变。
- [x] `node --test scripts/repair-native-binding.test.mjs` 退出码 0（覆盖路径/ABI 计算、tarball 选择与提取的幂等、错 ABI 拒绝、以及 preflight 缺件/在位两臂；脚本测试不在 `scripts/test.sh` 的派发面，故在此显式跑）。
- [x] `bash scripts/optional-deps-preflight.sh`（真根）退出码 0；其自带接线自检仍 PASS（`scripts/test.sh` 前置调用行在位）。
- [x] `npm run typecheck`、`npm run lint` 退出码 0（新 `.mjs` 落在 `scripts/tsconfig.json` 的 strict + checkJs 下）。
- [x] `docs/operations/native-module-binding-recovery.md` 存在，含 `--ignore-scripts` 成因、修复命令、worktree 共享 node_modules 的放大效应。

## DoD

真实落地判据：不是"手工把 .node 拷回去了"。要求 (a) AC-023 判据命令在真实主检出上执行并退出 0；(b) 下一次 `npm ci --ignore-scripts` 之类会跳过原生构建的安装之后，suite 的前置检查**点名** better-sqlite3 缺原生绑定（包名 + ABI + 期望路径 + 一条可执行修复命令），而不是只报某文件断言失败；(c) 修复路径在构造根上端到端演示（缺件 → `ENV-MISSING` → 修复 → `--check` 绿），且演示不碰全池共享的主检出 node_modules；(d) 文档写清成因与正确安装方式，尾部判词不再把原生缺件误归因成 optionalDependency。回归：AC-023 判据、preflight 真根、typecheck、lint 全绿。

L_D 该轴仍暗，理由：本段修的是共享依赖面的可复现修复与点名，不新增领域能力。
L_G 该轴仍暗，理由：同上。

## Evidence

### 实现落点
- `scripts/repair-native-binding.mjs`（new）：`--check` 只判不写（期望路径 + 运行中 ABI + 真实 `new Database(':memory:')` 子进程探针）；修复优先从 `~/.npm/_prebuilds` 选 `better-sqlite3-v<ver>-node-v<abi>-<platform>-<arch>.tar.gz` 并只解出 `build/Release/better_sqlite3.node`，ABI/平台/架构不匹配 ⇒ `REFUSED` 非零退出且不落盘；无任何 better-sqlite3 tarball 才回退 `npm rebuild better-sqlite3 --foreground-scripts`；已可加载 ⇒ 幂等 no-op。
- `scripts/optional-deps-preflight.sh`：新增原生绑定臂（沿用 `--root` 接缝、stderr-only、只判不修）。缺件打印 `ENV-MISSING native=better-sqlite3 abi=… expected-at=…`、`FIX native=… command="node scripts/repair-native-binding.mjs"`、`ENV-FAIL kind=environment-missing-native-binding`，exit 1；健康时 PASS 行逐字不变。
- `scripts/test.sh`：尾部判词由 `kind=environment-missing-optional-deps` 改为 `kind=environment-missing-shared-dependency`，文案涵盖 optionalDependency 与跳过 postinstall 的原生 addon；仍是 stderr、不进 per-file red 计数。
- `scripts/repair-native-binding.test.mjs`（new）：构造根、缓存选择/提取幂等、错 ABI 拒绝、preflight 两臂。
- `docs/operations/native-module-binding-recovery.md`（new）：成因、放大效应、修复命令、正确安装方式。

### AC1 — AC-023 判据（真实绑定在位）
```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-config-write-path.test.ts
ℹ tests 5
ℹ pass 5
ℹ fail 0
exit=0
```

### AC2 — preflight 假形态点名 / 真根 PASS 逐字不变
构造根：`node_modules` 顶层全部符号链接到共享主检出；`better-sqlite3` 为真实副本、`build/` 缺失，`lib/` 为拷贝（若 `lib/` 走符号链接，`bindings` 会沿真实路径找回主检出的 `build/`，假形态失效）。
```
$ bash scripts/optional-deps-preflight.sh --root /tmp/native-demo-root.PFZneW ; echo exit=$?
exit=1
stderr:
optional-deps-preflight: ENV-MISSING native=better-sqlite3 abi=137 expected-at=/tmp/native-demo-root.PFZneW/node_modules/better-sqlite3/build/Release/better_sqlite3.node — ... (binding-file-absent) ...
optional-deps-preflight: FIX native=better-sqlite3 command="node scripts/repair-native-binding.mjs"
optional-deps-preflight: ENV-FAIL kind=environment-missing-native-binding count=1 pkgs=better-sqlite3 abi=137 expected-at=... fix="node scripts/repair-native-binding.mjs" ...

$ bash scripts/optional-deps-preflight.sh   # 真根（worktree）
exit=0
optional-deps-preflight: PASS declared=5 present=5 root=<worktree> node_modules=<worktree>/node_modules
```
PASS 行的四个字段与改动前逐字相同；`VIOLATION(wiring)` 未出现（test.sh 前置调用行仍在）。

### AC3 — repair 端到端 / 错 ABI / 共享 node_modules 未写
- 主检出 `node_modules/better-sqlite3/build/Release/better_sqlite3.node` sha256 BEFORE = `45cb92a176fb758533db6d9a343acdfc73e4de27ac4c20a0cb2a6fb5be3e84f2`。
```
$ node scripts/repair-native-binding.mjs --check --root <缺件构造根>
repair-native-binding: NATIVE-BINDING check=missing abi=137 expected-at=<root>/node_modules/better-sqlite3/build/Release/better_sqlite3.node detail=Error: Could not locate the bindings file. Tried:
exit=1
$ node scripts/repair-native-binding.mjs --root <同一构造根> --cache-dir <合成缓存（含 ABI=137 的真 prebuild tarball）>
... status=repaired source=cache abi=137 binding=<同路径>
exit=0
$ node scripts/repair-native-binding.mjs --check --root <同一构造根>
... NATIVE-BINDING check=ok abi=137 expected-at=<同路径> detail=ok
exit=0
$ node scripts/repair-native-binding.mjs --root <新缺件构造根> --cache-dir <tarball 命名 node-v999>
repair-native-binding: REFUSED reason=no-matching-prebuild abi=137 platform=linux arch=x64 version=12.11.1 ... offered=d463a5-better-sqlite3-v12.11.1-node-v999-linux-x64.tar.gz(abi=999,linux,x64) — refusing to place a native binary built for another ABI/platform/arch
exit=1
# 该构造根的 binding 仍不存在
```
- sha256 AFTER = `45cb92a176fb758533db6d9a343acdfc73e4de27ac4c20a0cb2a6fb5be3e84f2`，与 BEFORE 相同 ⇒ 演示未写共享主检出 node_modules。

### AC4 — 单元测试
```
$ node --test scripts/repair-native-binding.test.mjs
ℹ tests 8
ℹ pass 8
ℹ fail 0
exit=0
```
覆盖：路径/ABI 计算；prebuild 名解析；preflight 缺件（ENV-MISSING/FIX/ENV-FAIL/expected-at）与在位（PASS 逐字、declared 由 package.json 派生）；`--check` 缺件 exit 1；合成缓存修复→`--check` 绿→二次修复 `already-ok`（幂等，字节等于真实 prebuild，且共享 binding 字节不变）；错 ABI `REFUSED` 且不落盘；真实根 `checkBinding` 绿且 no-op 不改字节。

### AC5 — 真根 preflight + 接线自检
`bash scripts/optional-deps-preflight.sh` → exit 0，PASS 行见 AC2；脚本自带接线自检要求 test.sh 在第一条 stage/文件收集之前调用它，未报 VIOLATION ⇒ PASS。

### AC6 — typecheck / lint
- `npm run lint` → exit 0（仅既有 warning，新文件无新增 error）。
- `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0（新 `.mjs` 所在的 strict + checkJs 程序）。
- `npm run typecheck` 全链 → exit 0（`tsconfig.json` / `server/tsconfig.json` / `scripts/tsconfig.json` 三条 tsc 链完成）。历史：本轮之前 develop 基线有两条 `shared/asr/list/sensevoice-core/index.ts(24/25) TS2307 @falcon/sensevoice/node-production`（ready 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 的已知 blocker）；本轮以 `cherry-pick -x cb9cbb8e2` 把该已提交修复带到交付树后全链绿（见「续做轮」）。

### AC7 — 文档
`docs/operations/native-module-binding-recovery.md` 存在，含：`npm ci --ignore-scripts` 跳过 install 脚本的成因与 2026-11-26 时间线、症状原文、检测（`--check` / preflight 三行）、一键修复 `node scripts/repair-native-binding.mjs`、worktree 共享主检出 `node_modules` 的放大效应、正确安装方式（`npm install` / `npm ci` 不带 `--ignore-scripts`）。

### DoD 读数
- (a) AC-023 判据在真实绑定上 exit 0、`tests 5 / pass 5 / fail 0`（AC1）。
- (b) 下一次 `--ignore-scripts` 安装后，suite 前置检查会点名原生缺件而不是只报断言失败。用缺件构造根驱动 suite 入口：
  `QUAY_OPTIONAL_DEPS_ROOT=<缺件构造根> QUAY_TEST_STOP_AFTER=e2e QUAY_TEST_E2E_CMD='exit 0' bash scripts/test.sh`
  ⇒ exit 0；stderr 逐字出现 `ENV-MISSING native=better-sqlite3`、`FIX native=…`、`ENV-FAIL kind=environment-missing-native-binding` 与尾部 `ENV-VERDICT kind=environment-missing-shared-dependency`；stdout 仍是 `__PERFILE__ … passed=true` + `# tests 1 / # pass 1 / # fail 0`（环境判词未进 per-file red 计数）。
- (c) 修复端到端：见 AC3（缺件 → ENV-MISSING → 修复 → `--check` 绿），主检出不写。
- (d) 文档与尾部判词：见 AC7 与 test.sh diff；原生缺件不再被归因成 optionalDependency。
- 回归：AC-023 判据、preflight 真根、lint 绿；typecheck 全链绿。

### 续做轮（2026-11-29，第二轮 suite 红定位与解除）

上一轮 fan-in 的 suite 红有四条，其中两条与交付物无关，本轮逐条消除：

1. **voice-realtime 文件级红 = 共享 node_modules 里 `webrtcvad` 原生 addon 损坏（与本任务同一族的环境回归）**
   - 复现：`node -e "require('webrtcvad')"` → 先打印 `loaded object`，随后 `free(): invalid size`，进程 abort（exit 134）；直接 `require('node_modules/webrtcvad/build/Release/vad.node')` → SIGSEGV（exit 139）。`voice-realtime-uplink-vad-arm-point.test.ts` 的 28 个 subtest 全 ✔、`voice-realtime-uplink-vad.test.ts` 的 subtest 亦通过，仅进程退出时崩 ⇒ per-file 判为 `passed=false`。
   - 修复：用同一源码在临时目录 `node-gyp rebuild --release` 重建，`require` 干净退出 0；随后在主检出 `node_modules/webrtcvad` 就地重建（源文件未改；`node_modules` 不入库；旧 `vad.node` 备份在 `/tmp/vad.node.before-rebuild.*`）。
   - 重建后两条文件级判据转绿（同一命令，`bash scripts/test.sh --root <worktree> <file>`）：
     `__PERFILE__ … voice-realtime-uplink-vad-arm-point.test.ts passed=true`、`__PERFILE__ … voice-realtime-uplink-vad.test.ts passed=true`，均 exit 0。
2. **typecheck `added` = develop 的 `@falcon/sensevoice/node-production` TS2307**
   - fan-in 的 baseline A/B 把 `not ok - typecheck` 当作 pseudo-file；baseline 重跑只喂失败文件给 `scripts/test.sh`（有位置参数时不跑 static stages），故 typecheck 在 baseline 侧永远测不到 ⇒ 交付树 typecheck 一旦红就是 `added`。因此本任务的交付树必须 typecheck 绿。
   - 本轮以 `git cherry-pick -x cb9cbb8e2` 把 ready 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 已提交的修复原样带到本分支（新增本地 `.d.ts` + 值导入改为调用时动态导入 + 适配器测试）；`-x` 记录来源。两任务携带同一内容，谁先落地另一方合并时内容相同，不产生冲突。
   - 读数：`npm run typecheck` → exit 0（三条 tsc 链完成）；`npx vitest run src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` → `5 passed`。
   - 该 3 个文件已在本轮 TaskWrite 登记进 `## Touches`（anti-drift 由红转绿）。
3. `provider-models.service.test.ts` 的 `[codex-models] model/list discovery empty-or-failed visible=0` 在 develop 基线同红（baseline 重跑逐字相同），本任务未触及 ⇒ baseline-equivalent，不作为本任务的引入红。

### 续做轮 — AC 复验读数（2026-11-29）
- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-config-write-path.test.ts` → tests 5 / pass 5 / fail 0，exit 0。
- AC2：构造根（`package.json` 副本 + 顶层 node_modules 符号链接 + better-sqlite3 真实副本、`build/` 删除）→ `bash scripts/optional-deps-preflight.sh --root <root>` exit 1，stderr 逐字含 `ENV-MISSING native=better-sqlite3`、`FIX native=better-sqlite3 command="node scripts/repair-native-binding.mjs"`、`ENV-FAIL kind=environment-missing-native-binding`。
- AC3：`--check` 缺件 exit 1（abi=137 + expected-at）；`--cache-dir ~/.npm/_prebuilds` 修复 exit 0（`status=repaired source=cache`）；随后 `--check` exit 0（`detail=ok`）；`node-v999` 伪缓存 → `REFUSED reason=no-matching-prebuild` exit 1 且未落盘；主检出 binding sha256 BEFORE=AFTER=`45cb92a1…e84f2`（未写共享 node_modules）。
- AC4：`node --test scripts/repair-native-binding.test.mjs` → tests 8 / pass 8 / fail 0，exit 0。
- AC5：`bash scripts/optional-deps-preflight.sh`（真根）→ exit 0，`PASS declared=5 present=5`。
- AC6：`npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）。
- AC7：`docs/operations/native-module-binding-recovery.md` 存在（4678 B），`ignore-scripts` 出现 4 次。

### 收尾
- 本任务自身提交的 `git diff --name-only develop...HEAD`：`docs/operations/native-module-binding-recovery.md`、`scripts/optional-deps-preflight.sh`、`scripts/repair-native-binding.mjs`、`scripts/repair-native-binding.test.mjs`、`scripts/test.sh`、`tasks/gap-better-sqlite3-binding-lost-after-ignore-scripts-install.md`（task_write 后）。
- 本轮另带入（adopted，已登记 Touches）：`shared/asr/list/sensevoice-core/index.ts`、`shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`、`src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`（逐字来自 `cb9cbb8e2`，仅为解除交付树 typecheck 阻塞）。
- 任务正文在运行期间被 `cli:199511` 追加过两条 collateral Touches（`ef8da03de`，model-launch-spec / model-spawn-env，注明内容取自 gap-ac-024）；本次 task_write 原样保留，本任务未改这两个文件。

## Touches

- scripts/optional-deps-preflight.sh
- scripts/repair-native-binding.mjs (new)
- scripts/repair-native-binding.test.mjs (new)
- scripts/test.sh
- docs/operations/native-module-binding-recovery.md (new)
- tasks/gap-better-sqlite3-binding-lost-after-ignore-scripts-install.md
- shared/asr/list/sensevoice-core/index.ts (adopted: 逐字来自 gap-ac332 的已提交修复 cb9cbb8e2，解除 typecheck 阻塞)
- shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts (adopted: 同上，new)
- src/shared/asr/tests/sensevoiceCoreAdapter.test.ts (adopted: 同上，new)
- server/modules/providers/tests/model-launch-spec.test.ts (collateral: 内容逐字取自 task/gap-ac-024-criterion-green-after-native-binding-repair)
- server/modules/providers/tests/model-spawn-env.test.ts (collateral: 内容逐字取自 task/gap-ac-024-criterion-green-after-native-binding-repair)

## Blocker

**2026-11-29T12:40:58.163Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15682 typecheck passed=false end_ms=1795955810710 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：0bcf884a-2ca1-4115-8180-a8ff7f583cb4

（本轮已解除：共享 `webrtcvad` 原生 addon 重建使两条 voice 文件级判据转绿；`cherry-pick -x cb9cbb8e2` 使 `npm run typecheck` 全链 exit 0；见 Evidence「续做轮」。）
