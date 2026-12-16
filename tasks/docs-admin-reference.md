---
id: docs-admin-reference
title: 编写 8 篇运维与参考文档并用真实命令验证
status: ready
labels:
  - docs
  - feature
  - ops
parent: null
children: []
extra: {}
depends_on:
  - docs-index
goal_ac: AC-526
---
## Proposal

README 的 Quick Start 只覆盖安装；自托管者需要部署、鉴权、数据/备份、诊断、升级与配置/Provider/API 参考。现有 `docs/operations/` 混有一次性实验记录，不能直接当运维文档。本任务写 8 篇稳定页面，每篇至少一条命令/路由在隔离实例上真实执行，并把错误命令作为负控。

## Plan

1. 读 `docs/operations/`、`.env.example`、`server/index.ts`、`server/modules/providers/provider.registry.ts`、`src/modules/settings`，提取真实配置与路由。
2. 写 5 篇 admin：deployment、auth-and-access、data-and-backup、diagnostics、upgrading。
3. 写 3 篇 reference：configuration（环境变量/设置文件）、providers（7 Provider 能力矩阵）、api（REST/WS 入口）。
4. 在隔离实例上执行每篇至少一条命令/路由；错误命令作负控，记录退出码与错误文本。
5. 在 `docs/README.md` 的 admin/reference 组链接全部 8 页；跑链接检查。

## AC

- [x] AC1：8 篇文件存在；`node -e` 文件检查退出 0；全部从 `docs/README.md` 链接。
- [x] AC2：`reference/configuration` 的环境变量表与 `.env.example` 对齐；`reference/providers` 与 provider registry / capability service 实读一致。
- [x] AC3：每篇至少 1 条命令或路由在隔离实例上真实执行，退出码/响应入 Notes；错误命令负控会失败。
- [x] AC4：部署页从空环境走到登录页；数据页列出真实目录、备份与迁移边界；诊断页指向真实日志抽屉/健康端点。
- [x] AC5：相对链接 0 死链；`git diff --name-only` 只列 8 个页面 + 任务文件。

## DoD

- 文档中的命令可复制执行；没有“应该/大概”的占位。
- 不泄露真实主机路径、token、JWT secret；示例值明确标注为占位。
- 不在本任务翻译正文。

## Touches

- docs/admin/deployment.md (new)
- docs/admin/auth-and-access.md (new)
- docs/admin/data-and-backup.md (new)
- docs/admin/diagnostics.md (new)
- docs/admin/upgrading.md (new)
- docs/reference/configuration.md (new)
- docs/reference/providers.md (new)
- docs/reference/api.md (new)
- tasks/docs-admin-reference.md

## Notes

- 现有 `docs/operations/isolated-acceptance-environment.md` 可作为“如何安全试跑”的参考，但本任务不重复其一次性证据。
- 路径引用使用相对链接；不引入外部文档站。
- 逐页命令读数（隔离实例，`env -i`，HOME/CLOUDPIT_HOME/DATABASE_PATH 均指向 worktree 内的一次性目录；端口 29641/29642/9463）：
  - deployment：`/health` 200 `{"status":"ok","installMode":"git","version":"3.1.0","buildSha":"f96efa5…"}`；空根 `/api/auth/status` 200 `{"needsSetup":true,"isAuthenticated":false}`；`/` 200 `<!doctype html>`；无 token `/api/projects` 401。
  - auth：register 200（`user.id=1`）；重复 register 403 `AUTH_USER_ALREADY_CONFIGURED`；错误密码 login 401 `AUTH_INVALID_CREDENTIALS`；login 200（token 192 字符）；`GET /api/auth/user` 200 `{user:{…}}`。
  - data：`cloudpit status` exit 0，显示解析后的 `DATABASE_PATH` `[OK] Exists`；实时根目录 `auth.db` 4,096 B、`auth.db-wal` 1,030,032 B、`auth.db-shm`、`voice-data/`、`voice-capture/`；页面中的 `VACUUM INTO` 命令 exit 0 → 385,024 B 快照，33 张表、1 个用户（证明 WAL 内容已进快照）。
  - diagnostics：`/api/diagnostics/logs/sources` 200（server/reply-suggestions/sessions/voice/other）；`/api/diagnostics/logs?source=server&limit=3` 200 `{"lines":[],"truncated":false,"window":{"maxLines":1000,"maxBytes":524288}}`；`/bundle` 200 text；无 token 401；负控 `?level=trace` 400 `INVALID_LOG_LEVEL`、`?since=notatime` 400 `INVALID_LOG_SINCE`。
  - upgrading：`node scripts/promote-dist-server.mjs recover` exit 0；`… bogus` exit 64 `promote-dist-server: unknown mode "bogus" (expected "promote" or "recover")`；`cloudpit version` exit 0 `3.1.0`；`/health` 200（`builtAt=2026-12-16T08:25:22.966Z`）。
  - configuration：`cloudpit status` exit 0，打印 installation directory、database path、`SERVER_PORT: 3001`、`CLAUDE_CLI_PATH: claude (default)`、`CONTEXT_WINDOW: 160000 (default)`、Claude projects folder、`.env` 路径。
  - providers：`/api/providers/capabilities` 200，`data.providers=["claude","cursor","codex","opencode","codebuddy","dsh","agy"]`；`/api/providers/claude/capabilities` 200；负控 `/api/providers/nope/capabilities` 400 `UNSUPPORTED_PROVIDER`。
  - api：`/api/auth/status` 200；`/api/projects` 无 token 401、带 `Authorization: Bearer …` 200；diagnostics 无 token 401。

## Evidence

AC1 — 分支上的 `node -e` 文件+链接检查：`pages=8 missing=0 links=40 dead=0`，exit 0；8 页全部出现在 `docs/README.md` 的 admin/reference 两组链接中。
AC2 — configuration 页主表逐行对应 `.env.example` 的 15 项（SERVER_PORT、VITE_PORT、HOST、CLAUDE_CLI_PATH、DATABASE_PATH、CONTEXT_WINDOW、VITE_CONTEXT_WINDOW、VOICE_CLIENT_MODEL_DIR、VOICE_REALTIME_* 5 项、VOICE_SPEAKER_* 2 项）；第二张表明确标注为“服务端读取但未列在 .env.example”的变量，不与主表冲突。providers 页矩阵逐字段取自 `provider-capabilities.service.ts`，并与隔离实例实读一致：7 个 id 的顺序与集合完全相同；claude 行 `permissionModes=[default,auto,acceptEdits,bypassPermissions,plan]`、`defaultPermissionMode=default`、`effortLevels=[low,medium,high,xhigh,max]`、`lifecycleModes=[per-run,resident]`、`defaultLifecycleMode=resident`。
AC3 — 每页至少一条真实读数（详见 Notes 的逐页列表），全部来自隔离实例或隔离 HOME 的 CLI；错误命令负控均失败：重复注册 403、错误密码 401、无 token 401、非法 level/since 400、未知 provider 400、promote 未知模式 exit 64。
AC4 — 空根隔离启动即部署页的首次启动路径：`/health` 200、`/api/auth/status` `needsSetup:true`、`/` 200 返回 `<!doctype html>`（SPA 的 setup/login 屏），随后注册把 `needsSetup` 翻为 false。数据页路径与 `server/shared/data/data-root.ts` 及实时目录一致；备份命令已执行；迁移边界读自 `data-root-migration.ts` 与 v3.0 release notes。诊断页指向真实的 Settings → Diagnostics & Logs 标签、`LogDrawerHost`/`LogDrawer` 的 5 个 source tab，以及 5 个已实读的 `/api/diagnostics` 路由。
AC5 — 相对链接检查 exit 0（`links=40 dead=0`）；`git diff --name-only develop...HEAD` 恰好列出 8 个页面（任务文件通过 ABI 写入，不在分支 diff 中）。
dead-set 读数：插件包自带的 `registry-bare-filename-scan.js --check` 在本 worktree 与 develop 主检出上均为 exit 1（`known-sample supervisor-bus-identity.sh not found`）——这是该扫描器在本仓库（无 `plugin/scripts/registry-bare-filename-scan.ts`、无 quay 的 sample carrier）上的既有 canary 失配，与本任务 diff 无关；`worker-driver` 的机械 fan-in 对该形状的树记录 dead-set-check = not-applicable。
该轴仍暗,理由:docs-only change adds no module, import edge, or exported symbol, so there is no architecture reading (L_D/L_G) to measure.
