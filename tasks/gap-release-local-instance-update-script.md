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

- [x] AC1 `node --test scripts/release/tests/update-local-instance.test.mjs` 退出 0，覆盖脏树拒绝（非零、列出文件）与 `--allow-dirty` 继续。
- [x] AC2 lockfile 未变时跳过 `npm ci`，变化时执行；测试用桩断言调用序列。
- [x] AC3 健康轮询：version 与 buildSha 匹配时退出 0；不匹配/超时时非零并打印最后一次读数。测试覆盖两臂。
- [x] AC4 `package.json` 有入口；`docs/admin/upgrading.md` 记录命令；`npm run typecheck`（scripts tsconfig）退出 0。

## DoD

真实（或临时桩环境）跑一次升级：列出/拒绝脏树、pull/build、restart、健康轮询到 version+buildSha 匹配；超时负控真实打印最后读数。文档与脚本入口更新，读数写入 Evidence。

## Touches

- tasks/gap-release-local-instance-update-script.md
- scripts/release/update-local-instance.mjs (new)
- scripts/release/tests/update-local-instance.test.mjs (new)
- docs/admin/upgrading.md
- package.json

## Evidence

实现提交 `6a4bde4b9 feat(release): add local instance update script`（worktree `task/gap-release-local-instance-update-script`）。

- AC1 `node --test scripts/release/tests/update-local-instance.test.mjs` → tests 9, pass 9, fail 0（含 dirty 拒绝 + `--allow-dirty` 两臂）。
- AC2 测试断言调用序列：lockfile 未变时 `npm ci` 不出现（`package-lock.json unchanged; skipping npm ci`），变化时 `git diff … -- package-lock.json` < `npm ci` < `npm run build`。
- AC3 健康匹配退出 0；version 匹配但 buildSha 不匹配 → 非零；超时 → 非零并打印 `last reading: {...}`。
- AC4 `package.json` 新增 `"release:update-local": "node scripts/release/update-local-instance.mjs"`；`docs/admin/upgrading.md` 的 “Automated local update” 节记录命令与前置；`npm run typecheck` 退出 0（root + server + scripts 三个 tsconfig），`npx tsc --noEmit -p scripts/tsconfig.json` 退出 0；`npx oxlint` 两个新文件无 finding；`node scripts/docs-check.mjs --scope links` ok（88 markdown files）。

DoD 真实运行（临时桩环境，不在共享检出上执行）：临时 bare origin + 两次提交（3.3.2 → 3.3.3，含 `package-lock.json` 变更）、PATH 上的 `npm`/`systemctl` 桩、真实 HTTP `/health` 服务器。

- 成功臂：`git pull --ff-only: ok` → `package-lock.json changed; running npm ci` → `npm run build` → `systemctl --user restart cloudpit-server.service` → `health matches: version=3.3.3 buildSha=65deb0ff1b62b299755deb7bb6d8f6d84a7106b8`，exit 0；桩日志 `npm ci` / `npm run build` / `systemctl --user restart …` 各一次。
- 脏树臂：`?? scratch-dirty.txt` → `working tree is dirty (1 path(s)); refusing to update:` 并逐条列出，exit 1；`--allow-dirty` 后 `continuing because --allow-dirty` 且后续 `package-lock.json unchanged; skipping npm ci`，exit 0。
- 超时负控：`/stale` 返回 `{"status":"ok","version":"0.0.1","buildSha":"stale-sha"}` → `health did not match within 300ms; last reading: {"status":"ok","version":"0.0.1","buildSha":"stale-sha"}`，exit 1；服务器停掉后探针失败同样 exit 1 并打印 `health did not answer within 200ms`。

已知 develop 红（与本任务无关）：`node scripts/docs-check.mjs` 全量在 `docs/user/screenshots.md:55` 报 `../screenshots/provider-sessions.png` missing-image-file，本任务未触碰截图文件；`--scope links` 通过。

该轴仍暗,理由:本任务只新增 scripts/release 运维脚本与文档，不在 server/src/shared 的架构扫描面内，L_D/L_G 架构图无承载读数。
