---
id: gap-release-local-instance-update-script
title: 本机实例升级脚本（pull/build/restart/poll health）
status: ready
labels:
  - gap
  - P2
parent: null
children: []
extra:
  schema: execution
  priority: P2
---
## Proposal

更新本机 :3001 服务全手动（pull、build、systemctl restart、curl /health），今天 restart 命令被中断两次；共享检出还带无关 WIP。

Proposal：`scripts/release/update-local-instance.mjs`：列出或拒绝脏树；`git pull --ff-only`；仅 lockfile 变化时 `npm ci`；`npm run build`；`systemctl --user restart cloudpit-server.service`；然后轮询 `/health` 直到 version == package.json 且 buildSha == `dist-server/build-info.json`（或超时并打印最后一次读数）。文档记录命令。

<!-- dedup-ref --> 机制去重：开放集合无本机升级脚本；相关 done 任务机制不同。独立立案。

## Plan

1. `scripts/release/update-local-instance.mjs`：dirty 检查（`--allow-dirty` 才继续，否则列出并退出非零）；`git pull --ff-only`；lockfile 变化才 `npm ci`；`npm run build`；`systemctl --user restart cloudpit-server.service`；轮询 `/health` 比对 version/buildSha，带超时与最后读数。
2. `scripts/release/tests/update-local-instance.test.mjs`：注入命令/HTTP 桩，覆盖脏树拒绝、无 lockfile 变化跳过 npm ci、健康轮询成功与超时两条路径。
3. `docs/admin/upgrading.md` 记录命令与前置；`package.json` 增加脚本入口。

## AC

- [ ] AC1 `node --test scripts/release/tests/update-local-instance.test.mjs` 退出 0，覆盖脏树拒绝（非零、列出文件）与 `--allow-dirty` 继续。
- [ ] AC2 lockfile 未变时跳过 `npm ci`，变化时执行；测试用桩断言调用序列。
- [ ] AC3 健康轮询：version 与 buildSha 匹配时退出 0；不匹配/超时时非零并打印最后一次读数。测试覆盖两臂。
- [ ] AC4 `package.json` 有入口；`docs/admin/upgrading.md` 记录命令；`npm run typecheck`（scripts tsconfig）退出 0。

## DoD

真实（或临时桩环境）跑一次升级：列出/拒绝脏树、pull/build、restart、健康轮询到 version+buildSha 匹配；超时负控真实打印最后读数。文档与脚本入口更新，读数写入 Evidence。

## Touches

- tasks/gap-release-local-instance-update-script.md
- scripts/release/update-local-instance.mjs (new)
- scripts/release/tests/update-local-instance.test.mjs (new)
- docs/admin/upgrading.md
- package.json
