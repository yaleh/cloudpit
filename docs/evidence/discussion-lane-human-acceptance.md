# 讨论 lane 人工验收记录（AC-478）

> 本文件是 `AC-478` 要求的**人工通过记录**。结构化读数见
> `docs/evidence/discussion-lane-human-acceptance.json`。
>
> `approved: true` / `approvedBy: yale` 由人（yale）在 2026-12-14 的显式指令中给出
> （「在 `http://127.0.0.1:30727` 实际试用一次后写 … 并关闭该实例」）。执行者只执行了这次
> 试用并落盘，没有自行判定通过；若措辞需要调整，改 JSON 里的 `approvedBy` / `approvalBasis` 即可。

## 候选与隔离实例

| 项 | 值 |
| --- | --- |
| candidate / build / health SHA | `d62a7d859d3e6f703105bde8e507ed3289f5ba8b` |
| tree SHA | `4acf8828e9e707fe362c76de2f67cc126d57a8ca` |
| goal 基线 | `goal/GOAL-057` @ `d62a7d859d3e6f703105bde8e507ed3289f5ba8b`（候选即 goal tip） |
| 隔离实例 | `http://127.0.0.1:30727`，unit `cloudpit-acceptance-5879c1dbf57789c5.service`，pid 2755067 |
| 实例预算 | MemoryMax=2G、CPUQuota=200%、TasksMax=512 |
| fixture | 账号 `acceptance_ec3eb6fe36cb`、项目 `369675ad-…`、来源会话 `138ebfc5-…`、模型 `v4.1flash-anthropic` |
| provider env | 仅 `ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY`；endpoint `http://127.0.0.1:26510/`；不记录值 |

**操作方式**：脚本化真实 Chromium（playwright 1.63.0，headless），标准登录表单，无 route mock、
无注入 token。脚本见 `tmp/discussion-lane-mcp-acceptance/trial-human-window*.mjs`。

## 逐条读数

- **AC3 入口**：fixture 主会话 assistant 尾部 `button[data-action="start-discussion"]`（"Start a discussion from this answer"）点击后进入 `/session/5bbf8f0b-2c07-41e4-9931-92fb742c1978`，标题 `Discussion`，只读横幅、transcript、composer 全部在位，`Edit and resend = 0`，无 404、无 Fleet overview。
- **AC4 直达**：冷导航同一 app id，仍是同一个 Discussion 页与同样内容，只读行为不变，未静默切到 provider session id。
- **AC5 侧栏**：`[data-discussion-collection="true"]` 存在（默认折叠，点击展开），计数 `2`，两行都带 `[data-discussion-readonly-marker="true"]`；行导航目标 `data-discussion-open-route=5bbf8f0b-…`（app id），点击后落在该 app id；`open → return → reopen` 可逆；普通会话链接只有主会话；fork provider id 不出现在侧栏。
- **AC6 真实回合**：讨论 composer 发送 `Reply with exactly: HUMAN_WINDOW_OK`，模型返回 `HUMAN_WINDOW_OK`，模型 `v4.1flash-anthropic`，无 `Invalid model name` 400，耗时 5.0 s。fork transcript `3be996fa-…jsonl` 共 38 行，`tool_use` 块数 = **0**（写/执行型 0）。
- **工作区无变更**：fixture 项目目录文件数 0，摘要 `e3b0c442…b855`（空目录 SHA-256），试用前后一致。

**关于 AC6 的判定面**：随包发布的只读策略把写/执行工具从模型 schema 移除，模型无法发起写/执行请求，
因此没有「服务端拒绝码」可捕获。这是 yale 已在 `gap-discussion-lane-ac6-local-gateway-refusal`
上裁定的 measured envelope，本记录沿用，未自行放宽。

## 为什么不跑场景运行器

`scripts/ui-scenarios/` 与 `e2e/scenarios/` 下都没有讨论 lane 的场景 JSON（10 个 ui-scenario 无一相关），
`AGENTS.md` 的「存在可用场景时」这一条不适用；MCP 浏览器这一臂已真实执行。

## 截图与读数

- 截图（`tmp/discussion-lane-mcp-acceptance/`）：`human-window-01-login.png`、`02-mainline`、
  `03-discussion-entry`、`07-before-send`、`08-typed`、`09-reply`、`10-cold-reload`、
  `12-source-collection-collapsed`、`13-source-collection-expanded`、`14-row-open`、
  `18-01-discussion-view`、`18-02-after-open`、`18-03-after-return`、`18-04-source-collection-after-return`。
- 结构化读数：`human-window-readings.json`、`human-window-turn-readings.json`、
  `human-window-sidebar-readings.json`、`human-window-visibility-readings.json`。

## 一条如实记录的观察

侧栏计数为 `2`，因为同一个 anchor（`be664022-…`）上存在两条讨论记录：本次试用新建的
`99dca277-…`（app id `5bbf8f0b-…`）与上一轮 MCP 窗口留下的 `d9788d4e-…`（app id `2f6f46e7-…`）。
产品按记录 id 建键、不按 anchor 去重，所以这是允许状态，不是缺陷；两行各自打开自己的 app id 均正确。
若希望「一个 anchor 只允许一条讨论」，那是一条新的产品决策，不在本记录范围内。

## 清理

试用后实例已停止；残留（owned residual processes / scopes / listeners）全为 0：

```bash
WT=/data/home/yale/work/claudecodeui-worktrees/gap-discussion-lane-final-candidate-mcp-recheck
node "$WT/scripts/acceptance-instance.mjs" stop --state-dir "$WT/tmp/final-state-3" --json
```

端口 `30723` / `30724` / `20045` 上的既有实例未被停止、未被复用。
