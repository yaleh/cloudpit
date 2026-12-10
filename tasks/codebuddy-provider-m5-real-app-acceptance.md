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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` exit 0；该测试需要已登录的真实 codebuddy 与隔离实例的运行地址（待外部）。
- [ ] 隔离实例截图存 `tmp/`，覆盖：会话创建后的 id 与 lifecycle、allow 轮、reject 轮、session/load 恢复后的一轮、刷新后的设置页。
- [ ] 三方读数一致：界面显示的会话 id、数据库中该会话记录的 native id、`~/.codebuddy/projects/<slug>/<sid>.jsonl` 文件名，三者相同。
- [ ] reject 轮的界面文案明确指向被拒绝的工具，而不是「已取消」；正文仍完整可见。
- [ ] 断言 supportsFiles、supportsEffort 仍为 false 且测试里带 not-evaluated 注解；若有人把它们改成 true 而没有对应读数，测试红。
- [ ] 验收前后 `ps -eo pid,cmd | grep 'codebuddy --acp'` 在关闭应用 3 s 后为空。
- [ ] `npm run typecheck` 与针对改动文件的 `npm run lint` 均 exit 0。

## DoD
一个不熟悉本仓库的人按任务里的命令与截图能复现整条链路：隔离实例起来、选中 codebuddy、跑通含工具的一轮、拒绝一次工具、恢复历史、刷新不丢设置；同时能读到四条明确的缺口列表，知道哪些能力还不能对外承诺。仅「fake 全绿」或「测试文件存在」不算达成，本判据的核心是真实对象被真实操作过。

## Touches
- tasks/codebuddy-provider-m5-real-app-acceptance.md
- server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts (new)
- docs/proposals/codebuddy-provider-integration.md
