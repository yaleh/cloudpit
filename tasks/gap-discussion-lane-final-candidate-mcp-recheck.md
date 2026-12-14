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

本任务跟踪 GOAL-057 的最终候选技术复验，由 anchor/操作者会话执行，**不派自动 worker**（worker 配置不带 MCP 浏览器工具）。它依赖 `gap-discussion-lane-fork-row-after-send`、`gap-acceptance-instance-fixture-model-seeding` 与 `gap-discussion-lane-direct-load-project-identity` 落地；在它们都进入 goal 后，从新的 goal tip 构建一个隔离候选，在同一 SHA 上复跑 AC3/4/5、一次真实回复，并刷新 handoff。

人工裁定 AC-478 仍只由用户本人给出；本任务不写 `docs/evidence/discussion-lane-human-acceptance.json`。

## Plan

1. 确认 goal tip 已包含 fork 抑制、fixture model 注入与直接加载 projectId/path 修复；从该 tip 建隔离候选（state dir 放 worktree 内、显式 `--fixture-model v4.1flash-anthropic`、`--provider-env-file` 指向 0600 文件）。记录 candidate/build/health 三者。
2. MCP 浏览器：登录 → fixture 主会话 → assistant 尾部创建讨论 → 断言 app id URL、只读横幅、transcript、composer、无 Fleet overview；冷加载同一 app id 保持。
3. 侧栏：独立 Discussions 集合、READ-ONLY marker、Open/Return 可逆；**真实发送一次后**，普通会话列表没有 fork provider id，只有来源主会话。
4. 在讨论 composer 发送一次真实提示，确认本地 gateway `v4.1flash-anthropic` 返回回复（不是 `claude-opus-5-5` 400）；记录请求侧/响应侧读数。
5. AC6 维持已裁定的 measured envelope：写/执行工具对模型不可见、`tool_use=0`、工作区摘要不变。
6. 保存截图与 readings 到 `tmp/discussion-lane-mcp-acceptance/`；刷新 `docs/evidence/discussion-lane-acceptance-handoff.md` 与候选 JSON/MD；确认人工记录仍不存在。
7. 停止测试实例并确认无 listener 残留；不复用 30723/30724/30725/20045。

## AC

- [ ] 候选 `/health.buildSha`、候选记录 SHA、构建 SHA 三者一致，且 goal tip 是该候选的祖先。
- [ ] MCP 浏览器 AC3：从 fixture 主会话创建讨论，得到 app id URL、只读横幅、transcript、composer；无 Fleet overview、无 Edit and resend、恰一条新讨论记录。
- [ ] MCP 浏览器 AC4：冷加载同一 app id 保持 Discussion 页与 read-only 行为，URL 不切成 provider id。
- [ ] MCP 浏览器 AC5：集合与 READ-ONLY marker 可见、Open/Return 可逆；**真实发送后侧栏无 fork provider id 行**。
- [ ] 一次真实提示经本地 gateway 得到回复，模型为 `v4.1flash-anthropic`；证据含 endpoint 与模型名，不含 key。
- [ ] AC6 measured envelope 记录在证据中（工具不可见、`tool_use=0`、工作区无变更）。
- [ ] handoff 刷新；`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。
- [ ] 测试实例已停止，30723/30724/30725/20045 未被复用，无 listener 残留。

## DoD

- 一个可复核的候选 SHA：AC3/4/5 与真实回复全部在同一 SHA 上通过，且真实发送后 fork 不泄漏、冷加载不落 Fleet overview。
- 用户拿到明确的 URL/账号位置与操作步骤；人工记录保持缺席，等待用户明确通过。

## Evidence

Attempt 1（2026-12-14，candidate `32ba964e377601fc24d6a7e0d340d857d90eb87b` @ `http://127.0.0.1:30725`；candidate/build/health 一致）：

- AC3 通过：fixture 主会话 `086f44ee-…` 创建讨论 `f03110c8-…`，Discussion 页、只读横幅、transcript、composer 均正常，无 Edit and resend；截图 `tmp/discussion-lane-mcp-acceptance/mcp-final-entry.png`。
- AC4 失败：冷刷新同一 app id URL 渲染 `Fleet overview`（h1 "Fleet overview"，无只读横幅/transcript/composer）；网络只有 `GET /api/providers/sessions/f03110c8-…`，没有 `GET /api/discussions/by-session/f03110c8-…`。截图 `tmp/discussion-lane-mcp-acceptance/mcp-final-direct-load-failed.png`。
- 根因：`discussionDetails()` 把 `project.projectId` 硬编码为 `null`，客户端只在 `projectId` 为真时选项目；修复任务 `gap-discussion-lane-direct-load-project-identity`。
- 实例已停止，30725 无 listener；`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只做验收构建、MCP 取证与证据文档，不改 src/server 边界或目录结构。

## Touches

- docs/evidence/discussion-lane-acceptance-handoff.md
- docs/evidence/discussion-lane-candidate.json
- docs/evidence/discussion-lane-candidate.md
- tmp/discussion-lane-mcp-acceptance/mcp-final-entry.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-direct-load.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-direct-load-failed.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-sidebar.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final-real-reply.png (new)
- tmp/discussion-lane-mcp-acceptance/readings-final.json (new)
- tasks/gap-discussion-lane-final-candidate-mcp-recheck.md
