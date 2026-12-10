---
id: gap-cloudpit-service-identity-rename
title: Cloudpit 服务身份改名（不重启）：systemd unit/scope/slice/默认路径 + CLI help 去旧名
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

Cloudpit 改名审计（2026-12-10）确认：npm bin 已是 `cloudpit`，但**主服务入口和运行时身份仍有旧名**。本任务只改代码/脚本/文档，**不重启、不迁移本机 systemd**；本机迁移与清理分别由后续任务在维护窗口执行。

现状读数（均为当前树/线上实读）：

- 生产 unit：`claudecodeui-server.service`，`Description=claudecodeui server`；模板 `scripts/systemd/claudecodeui-server.service`；`scripts/install-server-unit.sh`、`scripts/serve-scoped.sh`、`scripts/restart-server-detached.sh`、`scripts/restart-when-idle.sh` 的默认 unit 均写死旧名。
- session scope 前缀：`claudecodeui-session-`（`server/modules/providers/services/claude-activity/claude-session-scope.service.ts:59`）；`scripts/soak.sh`、`scripts/soak-driver.mjs`、`scripts/isolated-instance.sh` 按字面量匹配。
- resident slice：`cloudcli-resident.slice`（同文件 `:70`）。
- CLI help 仍列 `claude-code-ui [command] [options]` 别名（`server/modules/cli/cli.service.ts:144`）。
- 默认路径：reply-suggestions 设置仍默认 `~/.config/claudecodeui/reply-suggestions.settings.json`（`reply-suggestions-settings.ts:214`）；quay entrypoint resolver 默认只读旧 `~/.config/claudecodeui/server.settings.json`（`quay-process.ts:126`），与 `settings-file.ts:122` 的新路径不一致；TTS 缓存默认 `~/.cache/claudecodeui/tts`（`server/index.ts:1232`）。
- 自报身份：ArchGuard MCP `clientInfo.name='claudecodeui-architecture-refresh'`（`refresh-duplicates.ts:349`）；VAPID subject `mailto:noreply@claudecodeui.local`（`vapid-keys.service.ts:31`）。
- 当前文档/示例/注释仍把旧 unit、旧路径写成默认（`config/*.example.json`、`docs/operations/process-isolation-and-memory-caps.md`、`docs/operations/isolated-acceptance-environment.md`、`docs/operations/reply-suggestions.md`、`scripts/workload-report/README.md`、`playwright.config.ts:4144`、`scripts/test.sh:68`）。

范围（P0 + P1 + P2 路径）：systemd 模板与脚本默认值、scope 前缀、resident slice、CLI help 别名、reply-suggestions/quay/TTS 默认路径、ArchGuard clientInfo、VAPID subject、当前文档与示例。

明确不改：`siteboon/claudecodeui` 上游归属、LICENSE/NOTICE、`cloudcli://auth/callback` 与 `app_surface=cloudcli_desktop`、`@cloudcli-ai/*`、`docker.io/cloudcliai/*`、OAuth canonical `cloudcli:*`、`KNOWLEDGE_FACT_PROJECT='claudecodeui'`、`~/.config/claudecodeui` 迁移常量、quay fleet registry id `claudecodeui`、开发目录绝对路径、历史账本（tasks/goals/adr/experiments/proposals/evidence/CHANGELOG）。

## Plan

1. **systemd 模板与脚本默认值**：`scripts/systemd/claudecodeui-server.service` 改名为 `scripts/systemd/cloudpit-server.service`，`Description=Cloudpit server`，注释同步；`install-server-unit.sh` 默认 `UNIT=cloudpit-server`，并增加「检测到旧 unit 时打印迁移步骤、不自动 disable」；`serve-scoped.sh`、`restart-server-detached.sh`、`restart-when-idle.sh`、`soak.sh`、`resident-smoke.mjs`、`mcp-smoke.mjs`、`acceptance-instance.mjs`、`serve-scoped-check.sh`、`build-skew-check.test.mjs` 同步。
2. **运行时身份**：`RESIDENT_SCOPE_PREFIX='cloudpit-session-'`，`DEFAULT_RESIDENT_SLICE_NAME='cloudpit-resident.slice'`；同步 `soak.sh`、`soak-driver.mjs`、`isolated-instance.sh` 与相关测试。
3. **默认路径**：reply-suggestions 新路径优先、旧路径只读回退；quay entrypoint resolver 新路径优先、旧路径回退；TTS cache 新路径优先、旧路径回退。三处都要有「新路径命中」和「旧路径回退」两臂测试。host drop-in 本身不在此任务改，留给任务 3。
4. **自报身份与 CLI**：ArchGuard `clientInfo.name='cloudpit-architecture-refresh'`；VAPID subject 改 `noreply@cloudpit.local`；`cli.service.ts` 删除 `claude-code-ui` 帮助别名。
5. **文档/示例/注释**：`config/server.settings.example.json`、`config/reply-suggestions.settings.example.json`、`docs/operations/process-isolation-and-memory-caps.md`、`docs/operations/isolated-acceptance-environment.md`、`docs/operations/reply-suggestions.md`、`scripts/workload-report/README.md`、`playwright.config.ts`、`scripts/test.sh` 同步；所有保留的旧路径统一标注为 legacy/迁移输入。
6. **保留不改**：上游归属、第三方契约、wire 身份、quay fleet registry id、开发目录路径、历史账本。

## AC

- [ ] AC1 unit 模板与默认值：`scripts/systemd/cloudpit-server.service` 存在且 `Description` 含 `Cloudpit`；`install-server-unit.sh`、`serve-scoped.sh`、`restart-server-detached.sh`、`restart-when-idle.sh` 的默认 unit 为 `cloudpit-server`；仓库内不再引用旧模板文件名。
- [ ] AC2 运行时身份：`RESIDENT_SCOPE_PREFIX === 'cloudpit-session-'`、`DEFAULT_RESIDENT_SLICE_NAME === 'cloudpit-resident.slice'`；`soak.sh`、`soak-driver.mjs`、`isolated-instance.sh` 与相关测试按新前缀/新 slice 匹配；非历史、非迁移面的旧前缀 grep 为零命中。
- [ ] AC3 默认路径：reply-suggestions 默认 `~/.config/cloudpit/reply-suggestions.settings.json` 且旧路径仍可读；quay resolver 新路径优先、旧路径回退；TTS cache 新路径优先、旧路径回退；三处测试都覆盖新/旧两臂。
- [ ] AC4 自报身份/CLI：ArchGuard `clientInfo.name` 与 VAPID subject 为新名；`cloudpit help` 输出不再含 `claude-code-ui` 别名。
- [ ] AC5 文档/示例：`config/*.example.json`、`docs/operations/*`、`scripts/workload-report/README.md`、`playwright.config.ts`、`scripts/test.sh` 不再把旧 unit/旧路径写成当前默认；保留处明确标注为 legacy/upstream。
- [ ] AC6 定向测试：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-session-scope.test.ts server/modules/session-hosts/tests/process-containment.test.ts server/modules/quay/tests/quay-entrypoint-resolver.test.ts server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts` 退出 0；`node --test scripts/serve-scoped-check.test.mjs scripts/isolated-instance.test.mjs scripts/build-skew-check.test.mjs` 退出 0。
- [ ] AC7 静态检查：`npm run typecheck` 与 `npm run lint` 退出 0；`node scripts/brand-allowlist-check.mjs` 仍退出 0（新增检查器在任务 2）。
- [ ] AC8 anti-drift：`git diff --name-only develop...HEAD` 只列 Touches 文件；不重启/不停止生产 unit，不改本机 systemd 状态。

## DoD

- 贴出 unit 模板 diff、四个脚本默认值 grep、scope/slice 常量 grep 与新测试末行。
- 贴出 reply-suggestions/quay/TTS 三处「新路径命中 + 旧路径回退」的测试读数。
- 贴出 `cloudpit help` 输出中不再含 `claude-code-ui` 的读数。
- 贴出 `npm run typecheck`、`npm run lint`、`node scripts/brand-allowlist-check.mjs` 的退出码与末行。
- 贴出 `git diff --name-only develop...HEAD` 与 Touches 对照。
- 明确写出：本任务未重启生产服务；本机迁移由后续任务在维护窗口执行。

## Touches

- scripts/systemd/cloudpit-server.service (renamed from claudecodeui-server.service)
- scripts/install-server-unit.sh
- scripts/serve-scoped.sh
- scripts/serve-scoped-check.sh
- scripts/restart-server-detached.sh
- scripts/restart-when-idle.sh
- scripts/soak.sh
- scripts/soak-driver.mjs
- scripts/isolated-instance.sh
- scripts/isolated-instance.test.mjs
- scripts/resident-smoke.mjs
- scripts/mcp-smoke.mjs
- scripts/acceptance-instance.mjs
- scripts/acceptance-instance.test.mjs
- scripts/verify-acceptance-instance.test.mjs
- scripts/build-skew-check.test.mjs
- server/modules/providers/services/claude-activity/claude-session-scope.service.ts
- server/modules/providers/tests/claude-session-scope.test.ts
- server/modules/session-hosts/tests/process-containment.test.ts
- server/modules/session-hosts/tests/resident-server-restart.test.ts
- server/modules/cli/cli.service.ts
- server/modules/reply-suggestions/reply-suggestions-settings.ts
- server/modules/reply-suggestions/tests/reply-suggestions-settings.test.ts
- server/modules/quay/quay-process.ts
- server/modules/quay/tests/quay-entrypoint-resolver.test.ts
- server/index.ts
- server/modules/architecture/refresh-duplicates.ts
- server/modules/notifications/vapid-keys.service.ts
- config/server.settings.example.json
- config/reply-suggestions.settings.example.json
- docs/operations/process-isolation-and-memory-caps.md
- docs/operations/isolated-acceptance-environment.md
- docs/operations/reply-suggestions.md
- scripts/workload-report/README.md
- playwright.config.ts
- scripts/test.sh
- tasks/gap-cloudpit-service-identity-rename.md