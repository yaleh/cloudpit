---
id: codebuddy-provider-m5-real-app-acceptance
title: codebuddy provider M5：真实 app 隔离验收 + not-evaluated 缺口如实保留
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m4-frontend-capabilities
goal_ac: AC-492
---
## Proposal
本任务收尾：在隔离实例里对一个已登录的真实 codebuddy 做端到端验收，并把仍然 not-evaluated 的缺口如实保留，而不是在收尾时把它们写成「已支持」。验收对象是 proposal §9.3 的清单，顺序与 AGENTS.md 的 UI 验证条款一致：先跑机械检查，再走真实交互并截图。

必须显式保持 not-evaluated 的四条（proposal §9.2）：文件/资源类附件（`type:"resource"` 等 block 未测，`supportsFiles` 仍 false）；`thought_level` 与 `--effort` 的语义映射（两侧词表不同已测，但「设 high 真的花更多 reasoning token」未测，这是 `supportsEffort` 仍为 false 的唯一原因）；`kind:"accept"` 与 `allow_always` 是否真的把工具加入会话级白名单（只测了单次的 allow 与 reject）；同步器对 `memory/`、`tool-results/` 的排除是否足以避免误收。

本任务有外部前置：需要一个已登录的 codebuddy 账号与真实凭据文件。没有它则该判据无法完成，这一点必须在任务里写明，不允许用 fake 通过后宣称验收完成。

## Plan
1. 用独立 HOME 与非生产端口起真实前后端，**不动生产服务**，也**不改** `~/.codebuddy/settings.json` 的 trustedDirectories（它已把本项目列为可信，改它会影响用户日常会话）。
2. 配好 codebuddy provider，建会话并核对 app id 与 native id 两列、lifecycle 为 resident。
3. 跑一轮含 Bash 工具加权限 allow；再跑一轮 reject，确认界面把「工具被拒」与「会话被取消」区分开。
4. session/load 恢复：确认历史能读回且下一轮能继续；刷新页面后设置与模型选择仍在。
5. 截图存 `tmp/`，并把数据库读数与转写读数与界面三方对齐。
6. 在任务 Evidence 里逐条贴出 not-evaluated 缺口，明确它们仍是缺口。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` exit 0；该测试需要已登录的真实 codebuddy 与隔离实例的运行地址（待外部）。
- [x] 隔离实例截图存 `tmp/`，覆盖：会话创建后的 id 与 lifecycle、allow 轮、reject 轮、session/load 恢复后的一轮、刷新后的设置页。
- [x] 三方读数一致：界面显示的会话 id、数据库中该会话记录的 native id、`~/.codebuddy/projects/<slug>/<sid>.jsonl` 文件名，三者相同。
- [x] reject 轮的界面文案明确指向被拒绝的工具，而不是「已取消」；正文仍完整可见。
- [x] 断言 supportsFiles、supportsEffort 仍为 false 且测试里带 not-evaluated 注解；若有人把它们改成 true 而没有对应读数，测试红。
- [x] 验收前后 `ps -eo pid,cmd | grep 'codebuddy --acp'` 在关闭应用 3 s 后为空。
- [x] `npm run typecheck` 与针对改动文件的 `npm run lint` 均 exit 0。

## DoD
一个不熟悉本仓库的人按任务里的命令与截图能复现整条链路：隔离实例起来、选中 codebuddy、跑通含工具的一轮、拒绝一次工具、恢复历史、刷新不丢设置；同时能读到四条明确的缺口列表，知道哪些能力还不能对外承诺。仅「fake 全绿」或「测试文件存在」不算达成，本判据的核心是真实对象被真实操作过。

## Touches
- tasks/codebuddy-provider-m5-real-app-acceptance.md
- server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts (new)
- docs/proposals/codebuddy-provider-integration.md
- server/modules/providers/provider.routes.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts

## Evidence
- AC1：`CODEBUDDY_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` → 4/4 pass，exit 0（arm a/b/c/d）。同一文件不带 opt-in 的原始命令 exit 0（3 pass + 1 显式 skip，skip 文案写明「not-evaluated (待外部)」）。外部前置实测：真实 `codebuddy 2.190.0` + 未过期凭据；凭据是**复制**进隔离 HOME，真实 `~/.codebuddy/settings.json` 未改。
- 隔离实例：`<worktree>/tmp/codebuddy-real-app-acceptance/run-1796894958018`，独立 HOME/CLOUDPIT_HOME/DATABASE_PATH/XDG，端口 `2867`（OS 分配、非生产）；实例 `/health` 的 `buildSha=0e1a434ceb46fa0f1a7d37b8f0367e4b68e811f2` = 被测 commit，测试里断言 health.buildSha == worktree HEAD，防止陈旧构建冒充。
- AC2 截图（`tmp/codebuddy-real-app-acceptance/screenshots/`）：`run-1796894958018-01-session-created-id-and-lifecycle.png`（侧栏菜单：Copy CodeBuddy session ID + Close resident mode）、`-02-allow-round.png`、`-03-reject-round.png`、`-04-session-load-round.png`、`-05-settings-after-refresh.png`。原始读数在 `tmp/codebuddy-real-app-acceptance/evidence.json`。
- AC3 三方一致：UI 复制出的 id = 孤立 DB 的 `provider_session_id` = jsonl 文件名 = `01a25f49-4fba-7626-ad99-b55a7135d911`；同步器把同一路径写进 `sessions.jsonl_path`（31 行转写，slug 来自**会话项目目录**）。DB：session `f2b7a8a6-3fa4-4e46-bdb1-525a1252b22d`，`lifecycle_mode=resident`，`model=hy4std`。
- AC4：reject 轮的界面行是 `touch <marker>` + `Error` + `Permission denied for tool: Bash`，不是「已取消」；随后一轮 `AFTER_REJECT_*` 正文完整可见，`session/load` 后一轮 `AFTER_LOAD_*` 正常返回且 native id 不变；刷新后历史仍可见、composer 仍为 CodeBuddy。
- AC5：`supportsFiles=false`、`supportsEffort=false`；测试 arm (a) 带 not-evaluated 注解并断言为 false，改成 true 即红。
- AC6：关闭实例 3 s 后本 run 的两个 resident ACP pid（`853397`、`870722`）均消失；`preRunAcpPids=[]`、`postRunAcpPids=[]`。
- AC7：合并 develop 后的树 `npm run typecheck` exit 0；改动文件的 `npx oxlint` exit 0。
- 验收期间发现并修复的两个接线缺口：HTTP provider 门不接受 `codebuddy`（真实 app 无法建会话行，400 UNSUPPORTED_PROVIDER）；resident host 用服务器 cwd 启动 `codebuddy --acp`，转写落到安装目录 slug、`jsonl_path` 为 null（改为用会话项目目录作子进程 cwd）。二文件已进 Touches。
- 仍是 not-evaluated（不得当成已支持）：文件/资源附件（`supportsFiles` false）；`thought_level`/`--effort` 真实 reasoning 花费（`supportsEffort` false）；`allow_always`/`kind:"accept"` 会话级白名单（只测单次 allow/reject）；同步器对 `memory/`、`tool-results/` 的排除（本轮无端到端读数）；**运行期模型目录**：`session/new` 的 `models.availableModels` 未被记录，composer 无模型列表（本次新增缺口，未修复也未冒充）。
- 该轴仍暗,理由:本次只补 HTTP provider 枚举与 spawn cwd 透传，未改架构分层/依赖图，无可测的 L_D/L_G 读数

## Blocker

**2026-12-10T09:50:58.049Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/providers/provider.routes.ts 1217→1222 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：821c285a-356b-4791-b911-bb18eac6a167
