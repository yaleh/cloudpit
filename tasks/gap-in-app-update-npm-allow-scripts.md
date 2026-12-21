---
id: gap-in-app-update-npm-allow-scripts
title: in-app update 在 npm 11 脚本策略下需 --allow-scripts 或显式失败
status: ready
labels:
  - gap
  - defect
  - P2
parent: null
children: []
extra:
  schema: execution
  priority: P2
---
## Proposal

`server/modules/system/system.service.ts:39` 运行裸 `npm install -g @yalehwang/cloudpit@latest`；npm 11+ 跳过原生 addon 安装脚本（今天观测到 7 个包被跳过），在没有 prebuild 的平台上更新会报成功而 node-pty/better-sqlite3/bcrypt 不可用。`docs/admin/upgrading.md` 记录了同一条裸命令。

Proposal：在 npm >= 11.5 支持时加 `--allow-scripts=<包列表>`，否则安装后跑原生模块冒烟并以具名失败返回；保持更旧 npm 可用。同步更新 docs 表格与钉住的测试命令字符串。

<!-- dedup-ref --> 机制去重：开放集合无 npm 脚本策略/in-app update 任务；store 对 `allow-scripts` 零命中。独立立案。

## Plan

1. `server/modules/system/system.service.ts`：探测 npm 版本；>=11.5 加 `--allow-scripts=node-pty,better-sqlite3,bcrypt`（或等价列表）；更旧走原命令；安装后原生模块冒烟（require/version），失败返回具名错误。
2. `server/modules/system/tests/system.service.test.ts`：更新钉住的命令字符串；覆盖新旧 npm 两臂与冒烟失败臂。
3. `docs/admin/upgrading.md`：更新命令表与原生依赖说明。

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/system/tests/system.service.test.ts` 退出 0，覆盖 npm>=11.5 生成含 `--allow-scripts` 的命令、更旧 npm 生成原命令。
- [x] AC2 冒烟负控：模拟原生模块 require 失败 ⇒ 更新返回具名失败（非静默成功），测试断言错误码/消息。
- [x] AC3 正臂：原生模块可用 ⇒ 返回成功且不误报。
- [x] AC4 `docs/admin/upgrading.md` 的命令与代码一致；`npm run typecheck` 退出 0。

## DoD

真实执行一次安装命令构造：在 npm>=11.5 环境中生成带 `--allow-scripts` 的命令并完成一次原生模块冒烟（或桩记录）；冒烟失败路径真实返回具名错误。docs 与测试命令字符串同步更新，读数写入 Evidence。

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/system/tests/system.service.test.ts` → exit 0; tests 16 / pass 16 / fail 0. Names the npm>=11.5 arm (`--allow-scripts`) and the older-npm arm (original command).
- AC2: test `a skipped native addon build returns a named failure instead of silent success` — smoke exit 1 ⇒ `success:false`, `errorCode=native-module-verification-failed`, error matches /Native module verification failed/.
- AC3: test `native modules that load after the install return success` — smoke exit 0 ⇒ `success:true`, output retained.
- AC4: `npm run typecheck` → exit 0. Docs table/prose list `npm install -g @yalehwang/cloudpit@latest --allow-scripts=node-pty,better-sqlite3,bcrypt` (npm 11.5+) and the bare command (older npm), matching `buildNpmInstallCommand` byte-for-byte.
- DoD construction, real npm 11.19.0: `buildNpmInstallCommand(parseNpmVersion('11.19.0'))` → `npm install -g @yalehwang/cloudpit@latest --allow-scripts=node-pty,better-sqlite3,bcrypt`; `nativeModuleSmokeCommand()` → `NODE_PATH="$(npm root -g)" node -e "for (const name of ['node-pty','better-sqlite3','bcrypt']) require(name)"`.
- DoD smoke positive (real shell, temp global root exposing the 3 addons): `{success:true, output:"[stub] global install skipped", message:"Update completed. Please restart the server to apply changes."}`.
- DoD smoke negative (real shell, empty global root): `{success:false, errorCode:"native-module-verification-failed", error:"Native module verification failed after the update: node-pty, better-sqlite3 or bcrypt could not be loaded"}` with stderr `Error: Cannot find module 'node-pty'` (MODULE_NOT_FOUND). Only the network/global install itself was stubbed.
- Commit: d65734ead
- L_G server-import-cycle-budget: cycles=0 (cycleGroups G1/G2/G3 empty; fileEdges static=1301 dynamic=3, nodeCount=141); test exit 0.

## Touches

- tasks/gap-in-app-update-npm-allow-scripts.md
- server/modules/system/system.service.ts
- server/modules/system/tests/system.service.test.ts
- docs/admin/upgrading.md
