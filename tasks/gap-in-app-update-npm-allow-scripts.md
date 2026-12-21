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

- [ ] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/system/tests/system.service.test.ts` 退出 0，覆盖 npm>=11.5 生成含 `--allow-scripts` 的命令、更旧 npm 生成原命令。
- [ ] AC2 冒烟负控：模拟原生模块 require 失败 ⇒ 更新返回具名失败（非静默成功），测试断言错误码/消息。
- [ ] AC3 正臂：原生模块可用 ⇒ 返回成功且不误报。
- [ ] AC4 `docs/admin/upgrading.md` 的命令与代码一致；`npm run typecheck` 退出 0。

## DoD

真实执行一次安装命令构造：在 npm>=11.5 环境中生成带 `--allow-scripts` 的命令并完成一次原生模块冒烟（或桩记录）；冒烟失败路径真实返回具名错误。docs 与测试命令字符串同步更新，读数写入 Evidence。

## Touches

- tasks/gap-in-app-update-npm-allow-scripts.md
- server/modules/system/system.service.ts
- server/modules/system/tests/system.service.test.ts
- docs/admin/upgrading.md
