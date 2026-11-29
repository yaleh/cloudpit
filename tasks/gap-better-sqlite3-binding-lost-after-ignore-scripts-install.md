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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/model-config-write-path.test.ts` 退出码 0，`tests 5 / pass 5 / fail 0`（AC-023 判据在真实绑定到位后转绿；立案时已用解出的 prebuild 验证过一次）。
- [ ] 构造根假形态：把主检出 `node_modules` 顶层条目符号链接到一个临时根、唯独让 `better-sqlite3/build` 与 `lib/binding` 缺失；`bash scripts/optional-deps-preflight.sh --root <构造根>` 退出 1，stderr 逐字含 `ENV-MISSING native=better-sqlite3`、`FIX native=better-sqlite3 command=`、`ENV-FAIL kind=environment-missing-native-binding`；同一命令在真根退出 0，PASS 行与改动前逐字相同。
- [ ] `node scripts/repair-native-binding.mjs --check --root <构造根>` 在缺件时退出 1 并输出 ABI 与期望路径；`node scripts/repair-native-binding.mjs --root <构造根> --cache-dir <合成缓存>` 解出二进制后退出 0，随后 `--check` 退出 0；ABI 不匹配的 tarball 被拒绝并非零退出。整个演示不写共享主检出 node_modules：演示前后对主检出 `build/Release/better_sqlite3.node` 做 `sha256sum`，值不变。
- [ ] `node --test scripts/repair-native-binding.test.mjs` 退出码 0（覆盖路径/ABI 计算、tarball 选择与提取的幂等、错 ABI 拒绝、以及 preflight 缺件/在位两臂；脚本测试不在 `scripts/test.sh` 的派发面，故在此显式跑）。
- [ ] `bash scripts/optional-deps-preflight.sh`（真根）退出码 0；其自带接线自检仍 PASS（`scripts/test.sh` 前置调用行在位）。
- [ ] `npm run typecheck`、`npm run lint` 退出码 0（新 `.mjs` 落在 `scripts/tsconfig.json` 的 strict + checkJs 下）。
- [ ] `docs/operations/native-module-binding-recovery.md` 存在，含 `--ignore-scripts` 成因、修复命令、worktree 共享 node_modules 的放大效应。

## DoD

真实落地判据：不是"手工把 .node 拷回去了"。要求 (a) AC-023 判据命令在真实主检出上执行并退出 0；(b) 下一次 `npm ci --ignore-scripts` 之类会跳过原生构建的安装之后，suite 的前置检查**点名** better-sqlite3 缺原生绑定（包名 + ABI + 期望路径 + 一条可执行修复命令），而不是只报某文件断言失败；(c) 修复路径在构造根上端到端演示（缺件 → `ENV-MISSING` → 修复 → `--check` 绿），且演示不碰全池共享的主检出 node_modules；(d) 文档写清成因与正确安装方式，尾部判词不再把原生缺件误归因成 optionalDependency。回归：AC-023 判据、preflight 真根、typecheck、lint 全绿。

L_D 该轴仍暗，理由：本段修的是共享依赖面的可复现修复与点名，不新增领域能力。
L_G 该轴仍暗，理由：同上。

## Touches

- scripts/optional-deps-preflight.sh
- scripts/repair-native-binding.mjs (new)
- scripts/repair-native-binding.test.mjs (new)
- scripts/test.sh
- docs/operations/native-module-binding-recovery.md (new)
- tasks/gap-better-sqlite3-binding-lost-after-ignore-scripts-install.md
- server/modules/providers/tests/model-launch-spec.test.ts (collateral: 内容逐字取自 task/gap-ac-024-criterion-green-after-native-binding-repair)
- server/modules/providers/tests/model-spawn-env.test.ts (collateral: 内容逐字取自 task/gap-ac-024-criterion-green-after-native-binding-repair)
