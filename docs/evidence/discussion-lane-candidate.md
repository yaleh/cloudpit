# 讨论 lane 人工验收候选包

> **状态：等待用户人工验收。** 本记录只证明候选可构建、可启动、可用 MCP 浏览器完成
> 创建/冷加载/侧栏导航/真实回复；它 **不构成人工通过**。AC-478 的人工通过记录由用户在实际
> 使用后亲自写入 `docs/evidence/discussion-lane-human-acceptance.json`，执行者不得预填或代写。

- 任务: `gap-discussion-lane-final-candidate-mcp-recheck`（操作者执行）
- 生成时间: 2026-12-14T05:06:30.000Z

## 候选身份

- candidate SHA: `d62a7d859d3e6f703105bde8e507ed3289f5ba8b`
- tree SHA: `4acf8828e9e707fe362c76de2f67cc126d57a8ca`
- goal 分支: `goal/GOAL-057` @ `d62a7d859d3e6f703105bde8e507ed3289f5ba8b`（候选即 goal tip）
- /health buildSha: `d62a7d859d3e6f703105bde8e507ed3289f5ba8b`（与 candidate 一致: true）

## 隔离实例（为人工验收保留运行）

- unit: `cloudpit-acceptance-5879c1dbf57789c5.service`
- URL: http://127.0.0.1:30727（port 30727）
- pid: 2755067 / InvocationID: `da0abd4ad7a44c58832e23d0e168153a`
- cgroup: `/user.slice/user-1004.slice/user@1004.service/app.slice/cloudpit-acceptance-5879c1dbf57789c5.service`
- resources: MemoryMax=2147483648, CPUQuotaPerSecUSec=2000000, TasksMax=512
- 测试账号: `acceptance_ec3eb6fe36cb`（密码在实例状态目录的 `credentials.json`，不写入本记录）
- fixture 模型: `v4.1flash-anthropic`（session 行已写回该值）

## MCP 浏览器证据（chrome-devtools MCP，真实 Chromium）

- 标准表单登录: true；打开 fixture 项目/会话: true。
- AC3：assistant 尾部「开始讨论」创建讨论 `2f6f46e7-…`；Discussion 页、只读横幅、transcript、composer，`Edit and resend=0`，无 Fleet overview。
- AC4：冷刷新同一 app id URL 仍是 Discussion 页，不落 Fleet overview。
- AC5：Discussions 集合一行、READ-ONLY；行导航目标 `data-discussion-open-route=2f6f46e7-…`（app id）；点击行导航到该 app id；`Open → Return → Open` 可逆。
- 真实回复：`Reply with exactly: ACCEPTANCE_OK` → `ACCEPTANCE_OK`，模型 `v4.1flash-anthropic`，无 400。
- fork 抑制：发送后 `/api/projects` 不含 fork id `4d7d748a-…`；DB 只有来源 session。
- 截图与读数：`tmp/discussion-lane-mcp-acceptance/mcp-final3-{entry,direct-load,sidebar,real-reply}.png`、`readings-final.json`。

## 人工验收步骤

1. 打开 http://127.0.0.1:30727 。
2. 用 `tmp/final-state-3/credentials.json` 里的账号密码完成标准表单登录。
3. 打开 fixture 项目 → `Acceptance fixture conversation`。
4. 在 assistant 回答尾部点「开始讨论」：确认讨论页首屏有内容、只读横幅、composer 可输入、无 Edit and resend；地址栏是 application discussion id。
5. 直接刷新该地址：Discussion 页应保持，不回到 Fleet overview。
6. 回到主会话，展开侧栏「Discussions」：确认 READ-ONLY 标记；点讨论行应进入讨论 app id；`Open`/`Return` 可来回切换；普通会话列表中没有 provider fork 行。
7. 在讨论 composer 发送一句话，确认真实回复（模型 `v4.1flash-anthropic`）。
8. 全部确认无误后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`。

## 停止

```bash
WT=/data/home/yale/work/claudecodeui-worktrees/gap-discussion-lane-final-candidate-mcp-recheck
node "$WT/scripts/acceptance-instance.mjs" stop --state-dir "$WT/tmp/final-state-3" --json
```

## AC6

按人 yale 2026-12-14 的裁定接受 measured envelope：随包只读策略把写/执行工具从模型 schema
移除，`tool_use=0`，不存在「请求到达服务端被拒绝」的读数。证据见
`docs/evidence/discussion-lane-ac6-local-gateway-refusal.{json,md}`。

> 本候选包只证明自动技术验收；AC-478 的人工通过记录仍未创建，执行者不得代写 `approved:true`。
