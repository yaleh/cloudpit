---
id: gap-discussion-lane-final-candidate-mcp-recheck
title: GOAL-057 最终候选技术复验（操作者执行）：同一 goal SHA 上跑 AC3/4/5 + 真实回复并刷新 handoff
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-discussion-lane-fork-row-after-send
  - gap-acceptance-instance-fixture-model-seeding
  - gap-discussion-lane-direct-load-project-identity
  - gap-discussion-lane-sidebar-row-navigation
goal_ac: AC-478
---
## Proposal

本任务跟踪 GOAL-057 的最终候选技术复验，由 anchor/操作者会话执行，**不派自动 worker**（worker 配置不带 MCP 浏览器工具）。依赖的四项修复均已进入 goal：fork 抑制、fixture model 注入、直接加载 projectId/path、侧栏行导航。最终候选 `d62a7d859d3e6f703105bde8e507ed3289f5ba8b` 已从该 goal tip 构建并在同一 SHA 上完成 MCP 复验。

人工裁定 AC-478 仍只由用户本人给出；本任务不写 `docs/evidence/discussion-lane-human-acceptance.json`。

## Plan

1. 从 goal tip 建隔离候选（state dir 放 worktree 内、`--fixture-model v4.1flash-anthropic`、`--provider-env-file` 指向 0600 文件），记录 candidate/build/health 三者。已完成：三者同为 `d62a7d859…`。
2. MCP 浏览器：登录 → fixture 主会话 → assistant 尾部创建讨论 → app id URL、只读横幅、transcript、composer；冷加载同一 app id 保持。已完成。
3. 侧栏：独立 Discussions 集合、READ-ONLY marker、行导航到 app id、Open/Return 可逆；真实发送后普通会话列表没有 fork provider id。已完成。
4. 在讨论 composer 发送真实提示，确认本地 gateway `v4.1flash-anthropic` 返回回复。已完成。
5. AC6 维持已裁定的 measured envelope。已记录。
6. 保存截图/readings，刷新 handoff 与候选 JSON/MD；人工记录仍不存在。已完成（docs commit `a85a95838`）。
7. 实例 30727 为人工验收保留运行；30723/30724/30725/30726/20045 均关闭；停止命令写入 handoff。

## AC

- [x] 候选 `/health.buildSha`、候选记录 SHA、构建 SHA 三者一致（`d62a7d859d3e6f703105bde8e507ed3289f5ba8b`），且 goal tip `d62a7d859…` 是该候选的祖先（候选即 goal tip）。
- [x] MCP 浏览器 AC3：fixture 主会话创建讨论 `2f6f46e7-…`，得到 app id URL、只读横幅、transcript、composer；无 Fleet overview、无 Edit and resend、恰一条新讨论记录。
- [x] MCP 浏览器 AC4：冷加载同一 app id 保持 Discussion 页与 read-only 行为，URL 不切成 provider id（`fleetOverview=false`）。
- [x] MCP 浏览器 AC5：集合与 READ-ONLY marker 可见；行导航目标 `data-discussion-open-route=2f6f46e7-…`（app id），点击行导航到该 app id；Open→Return→Open 可逆；真实发送后 `/api/projects` 无 fork id、DB 只有来源 session。
- [x] 一次真实提示经本地 gateway 得到回复：`Reply with exactly: ACCEPTANCE_OK` → `ACCEPTANCE_OK`，模型 `v4.1flash-anthropic`，无 400。
- [x] AC6 measured envelope 记录在证据中（工具不可见、`tool_use=0`、工作区无变更），见 `docs/evidence/discussion-lane-ac6-local-gateway-refusal.{json,md}`。
- [x] handoff 与候选 JSON/MD 已刷新并提交（`a85a95838`）；`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。
- [x] 30723/30724/30725/30726/20045 均关闭、无 listener；30727 为人工验收保留运行，handoff 给出停止命令与 residuals 复核方式。

## DoD

- 一个可复核的候选 SHA：AC3/4/5 与真实回复全部在同一 SHA 上通过，真实发送后 fork 不泄漏、冷加载不落 Fleet overview、侧栏行可导航到 app id。
- 用户拿到明确的 URL/账号位置与操作步骤；人工记录保持缺席，等待用户明确通过。

## Evidence

Attempt 1（candidate `32ba964e…` @ 30725，失败/中间态）：

- AC3 通过；AC4 冷刷新落 Fleet overview（`projectId=null`）；修复任务 `gap-discussion-lane-direct-load-project-identity`。
- AC5 侧栏行标签是 `<span>`、无 `data-discussion-open-route`；修复任务 `gap-discussion-lane-sidebar-row-navigation`。

Attempt 2（candidate `d62a7d859…` @ 30727，最终通过）：

- AC3：讨论 `2f6f46e7-dfae-4751-86ed-4c3d985d86ea`（记录 `d9788d4e-…`，anchor `be664022-…`，fork provider `4d7d748a-…`，readOnly）。截图 `tmp/discussion-lane-mcp-acceptance/mcp-final3-entry.png`。
- AC4：冷刷新保持 Discussion 页；`fleetOverview=false`、`readOnlyBanner=true`、`transcriptVisible=true`、`composerMounted=true`、`editAndResendCount=0`。截图 `mcp-final3-direct-load.png`。
- AC5：集合 1 行、READ-ONLY；`data-discussion-open-route=2f6f46e7-…`；点击导航到该 app id；Open→Return→Open；普通会话链接只有来源会话。截图 `mcp-final3-sidebar.png`。
- 真实回复：`ACCEPTANCE_OK`，模型 `v4.1flash-anthropic`，无 400。截图 `mcp-final3-real-reply.png`。
- fork 抑制：`/api/projects` 不含 `4d7d748a-…`；DB `sessions` 只有 `138ebfc5-…`。
- 结构化读数：`tmp/discussion-lane-mcp-acceptance/readings-final.json`；handoff/candidate JSON/MD 已刷新并提交 `a85a95838`。
- 实例：`http://127.0.0.1:30727`，unit `cloudpit-acceptance-5879c1dbf57789c5`，candidate/build/health 均为 `d62a7d859…`，为人工验收保留运行。
- 人工记录：`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只做验收构建、MCP 取证与证据文档，不改 src/server 边界或目录结构。

## Touches

- docs/evidence/discussion-lane-acceptance-handoff.md
- docs/evidence/discussion-lane-candidate.json
- docs/evidence/discussion-lane-candidate.md
- tmp/discussion-lane-mcp-acceptance/mcp-final-entry.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-direct-load.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-direct-load-failed.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-entry.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-direct-load.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-sidebar.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-real-reply.png (new)
- tmp/discussion-lane-mcp-acceptance/readings-final.json (new)
- tasks/gap-discussion-lane-final-candidate-mcp-recheck.md
