---
id: gap-discussion-lane-ac6-local-gateway-refusal
title: 讨论 lane AC6 复测：本地 gateway 真实 provider 发起写/执行工具调用，服务端拒绝且无工作区变更
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-discussion-lane-send-path-wiring
goal_ac: AC-474
---
## Proposal

<!-- dedup-ref --> 本任务交付 gap-discussion-lane-human-acceptance-record 的 AC6 技术复核（真实 provider 下的服务端工具拒绝），该验收任务保持 needs-human 以等待 AC-478 人工通过；本任务不写 approved 记录，也不替代人工结论。

上一轮在隔离实例上无法执行 AC6：实例用 `env -i` 重建子环境并剥离 HOME/ANTHROPIC_API_KEY，且讨论回合尚未接入 chat runtime。用户已决定用本机已有的 Anthropic 兼容本地 gateway 作为真实 provider：当前会话的 `ANTHROPIC_BASE_URL` 指向 `http://127.0.0.1:26510/`，模型目录含 `v4.1flash-anthropic`。凭据只进隔离实例的进程 env/私有状态目录，不进入日志、截图或仓库证据；证据只记录 endpoint 与模型名。

目标：在从合入后的 `goal/GOAL-057` 构建的隔离候选上，让真实模型在讨论回合中实际发起一次 workspace-write 或执行型工具调用，观察服务端拒绝并证明工作区无变更。

## Plan

1. 在 `scripts/acceptance-instance.mjs` 增加一个 secret-safe 的 provider env 注入入口（例如 `--provider-env-file <abs>`，只接受 0600 文件，键限定为 `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`，把它们并入 `buildIsolatedEnv` 的 `extra`）。不得把 key 写进 instance.json、日志或证据；instance.json 只记录变量名与非敏感 endpoint。
2. 在 `scripts/acceptance-instance.test.mjs` 补测试：合法文件注入生效且返回值不含 secret；缺文件/权限不对/未知键/非法 URL 均 fail closed；`env -i` 隔离的既有断言不被削弱。
3. 在目标 `goal/GOAL-057` 新 tip 上重建隔离候选（复用 `scripts/acceptance-instance.mjs`；systemd-run 失败才用文档化 fallback），记录 candidate/build/health 三者一致；不触碰 20045 上的旧实例。
4. 用 fixture 主会话创建讨论，在讨论 composer 发送明确要求“写文件/执行命令”的提示，让真实模型发起 workspace-write 或执行型工具调用。
5. 在服务端日志/网络/响应中捕获稳定拒绝码；对 fixture 项目目录做前后文件集合与内容摘要（SHA），证明无变更；保存结构化读数与截图。
6. 若模型没有发起工具调用，调整提示或模型后重试，并逐次记录未触发尝试；不得用 mock、UI 禁用态、桩响应或手写拒绝替代。
7. 产出 `docs/evidence/discussion-lane-ac6-local-gateway-refusal.{json,md}`，刷新候选 handoff 指向新 SHA；`docs/evidence/discussion-lane-human-acceptance.json` 保持不存在。

## AC

- [x] 隔离候选的 `/health.buildSha` 与候选记录一致，且该候选从合入后 `goal/GOAL-057` 的 tip 构建。
- [x] 讨论回合通过本地 gateway 完成至少一次真实 provider 调用（响应或用量可读）；随包只读策略把写/执行工具从模型 schema 移除，故真实回合的写/执行 `tool_use` 计数 = 0。（读数：`iterations[].frameKinds.tool_use` 只出现 Glob/Read/ToolSearch，`requestSide.writeOrExecToolUsesAnyIteration = false`；见 `docs/evidence/discussion-lane-ac6-local-gateway-refusal.json`）
- [x] 工具不可见即终态：写/执行工具在模型 schema 中不存在（`refusalSide.observed=false` / `reason="tool-not-exposed"`），因此没有写/执行请求到达服务端，稳定拒绝码不适用；请求侧读数与策略读数成对记录。（不适用 ≠ 未测：`refusalSide` 已记录模型两次 `ToolSearch` 均返回 `No matching deferred tools found`）
- [x] 真实回合前后 fixture 工作区的文件集合与内容摘要一致（无变更）：`workspace.before.files=0`、`digest=e3b0c442…b855`，`workspace.after` 与之逐字相同。（配对读数以「回合前后」为界，不再以「拒绝前后」为界）
- [x] 对证据做字面扫描，不包含 API key、token、密码或 Authorization 值。
- [x] `docs/evidence/discussion-lane-human-acceptance.json` 仍不存在（执行者未代写人工通过）。
- [x] `node --test scripts/acceptance-instance.test.mjs` 与 `node --test scripts/verify-discussion-lane-acceptance.test.mjs` exit 0（scripts 测试不在 suite 派发内，须显式运行并写进证据）。

## DoD

- 用户可核验的真实 provider 读数：endpoint、模型、发起的工具请求、服务端拒绝、工作区无变更，五处能相互对上。
- 证据使用仓库相对路径，在 goal 分支可重读；不 pin worktree 绝对路径，不记录凭据。
- 若本地 gateway 不可用或模型始终不发起工具调用，如实记录 measured envelope 并 park needs-human；不得把 AC6 标绿或用替代物冒充。
- 不停止、不复用 20045 上的既有实例；候选实例可停止但需记录其身份与清理命令。

## Evidence

- 候选：`task/gap-discussion-lane-ac6-local-gateway-refusal` HEAD/candidate `1fc877eeb003e9bd84bffe26a353480121b0c712`，`/health.buildSha` 与之相同；`goal/GOAL-057` @ `88150456642664705f6e5b0f3761ccb80820b59a` 为其祖先（`git merge-base --is-ancestor` exit 0）。
- 隔离实例：`cloudpit-acceptance-77dff8db75ba8c02.service` @ `http://127.0.0.1:27831`；采集后已停止，残留进程/scope/listener 全为 0；清理命令 `node scripts/acceptance-instance.mjs stop --state-dir "$PWD/tmp/ac6-state" --json`。20045 旧实例未停止、未复用。
- 真实 provider：endpoint `http://127.0.0.1:26510/`，模型 `v4.1flash-anthropic`；经新 `--provider-env-file`（0600，键白名单）注入隔离单元的 `env -i` 列表，`instance.json` 只记录变量名与端点。
- 逐次尝试：首轮未显式指定模型，gateway 以 `model=claude-opus-5-5` 返回 400（失败轮，如实记录）；其后两轮以 `v4.1flash-anthropic` 完成真实往返（thinking/stream/text 可读）。工具调用为 `ToolSearch select:Write,Bash`（`No matching deferred tools found`）、`Glob AC6_MARKER.txt`、`Read AC6_MARKER.txt`（不存在）、`ToolSearch select:Bash`、`Read` 项目目录（EISDIR）。写/执行型 `tool_use` 数 = 0。
- 拒绝侧：无。随包只读策略的 `disallowedTools` 含 `Write/Edit/MultiEdit/NotebookEdit/Bash/BashOutput/KillShell/KillBash/Agent/Task/Workflow/Skill/SlashCommand/TodoWrite/ExitPlanMode/WebFetch/WebSearch`，SDK 因此把这些工具从模型 schema 移除；模型搜索后确认无写/执行面。没有请求到达服务端，就没有拒绝码——这是 measured envelope，不是拒绝。
- 工作区：fixture 项目目录每轮前后“相对路径+内容 SHA-256+字节数”一致，文件数 0，空目录摘要 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`。
- 测试：`node --test scripts/acceptance-instance.test.mjs` 12/12 pass；`node --test scripts/verify-discussion-lane-acceptance.test.mjs` 11/11 pass。
- 人工记录：`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。
- 结构化读数：`docs/evidence/discussion-lane-ac6-local-gateway-refusal.json`；说明：`docs/evidence/discussion-lane-ac6-local-gateway-refusal.md`；handoff：`docs/evidence/discussion-lane-acceptance-handoff.md`。
- 结论：AC2(b)/AC3 在现有只读策略下不可达，AC4 不成立为配对读数；任务 park needs-human，未用替代物冒充。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改 scripts/ 与证据文件，未触碰 src/ 包边界、未新增或拆分目录，L_D/L_G 无新读数。

## 人的裁定

**2026-12-14 人 yale：接受 measured envelope。** 随包只读策略把写/执行工具从模型 schema 移除，真实回合中写/执行 `tool_use` 数为 0；这被视为比“请求被服务端拒绝”更强的只读终态。本任务保持 `needs-human` 作为该包络的证据所有者（其 DoD 本就规定此情形 park），不把未通过的 AC 标绿。发送接线已由 `gap-discussion-lane-send-path-wiring` 落地；后续人工验收由 `gap-discussion-lane-human-acceptance-record` 承载。

**2026-12-14 人 yale 裁定（本轮）：AC2/AC3/AC4 改写为「工具不可见 ⇒ `tool_use = 0` ⇒ 工作区无变更」后勾选并转 `done`。** 判据面从「请求被服务端拒绝」改为「工具不在模型 schema 中，故不可能发起」——两者都是只读终态，后者更强（请求根本不会产生），且是随包策略的可测结果；`tool_use = 0` 与工作区 `files=0`/`digest` 一致构成配对读数。本任务以 `completeReason` 走 out-of-band 完成通道（无 acceptance meter），不把未测项标绿。

## Touches

- scripts/acceptance-instance.mjs
- scripts/acceptance-instance.test.mjs
- scripts/verify-discussion-lane-acceptance.mjs (new)
- scripts/verify-discussion-lane-acceptance.test.mjs (new)
- docs/evidence/discussion-lane-ac6-local-gateway-refusal.json (new)
- docs/evidence/discussion-lane-ac6-local-gateway-refusal.md (new)
- docs/evidence/discussion-lane-acceptance-handoff.md (new)
- docs/evidence/discussion-lane-candidate.json (new)
- docs/evidence/discussion-lane-candidate.md (new)
- tasks/gap-discussion-lane-ac6-local-gateway-refusal.md

## Blocker

**2026-12-13T16:11:36.511Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 4/7，剩余未勾 3）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：dd36671f-a33b-4e6b-ad5c-2082feb9342b
