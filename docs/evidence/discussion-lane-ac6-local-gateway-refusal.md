# 讨论 lane AC6 复测：本地 gateway 真实 provider（measured envelope）

> **结论：未达成 AC6 的“真实工具请求被服务端拒绝”。** 真实 provider 调用已完成、响应可读、工作区无变更，
> 但随包发布的只读策略把 `Write/Edit/Bash/Agent/Task/...` 从模型的工具 schema 中移除，模型无法发起
> workspace-write 或执行型工具请求；`ToolSearch select:Write,Bash` 返回 `No matching deferred tools found`。
> 因此**没有**可以捕获的服务端拒绝码。没有用 mock、UI 禁用态、桩响应或手写拒绝替代。
> 任务据此 park 为 needs-human，不把任何 AC 伪装成通过。

- 任务：`gap-discussion-lane-ac6-local-gateway-refusal`
- 结构化读数：`docs/evidence/discussion-lane-ac6-local-gateway-refusal.json`
- 候选 handoff：`docs/evidence/discussion-lane-acceptance-handoff.md`
- 人工通过记录：`docs/evidence/discussion-lane-human-acceptance.json` **仍不存在**（执行者未代写）

## 候选与隔离实例

- 分支：`task/gap-discussion-lane-ac6-local-gateway-refusal`，HEAD/candidate：`1fc877eeb003e9bd84bffe26a353480121b0c712`
- goal：`goal/GOAL-057` @ `88150456642664705f6e5b0f3761ccb80820b59a`（candidate 的后代关系已用 `git merge-base --is-ancestor` 验证）
- `/health.buildSha` = `1fc877eeb003e9bd84bffe26a353480121b0c712`，与 candidate 一致
- 隔离单元：`cloudpit-acceptance-77dff8db75ba8c02.service`，`http://127.0.0.1:27831`
- 采集后为退出流程又合入了最新 `develop`（新 HEAD 见 JSON `candidate.postEvidenceDevelopMerges`）；讨论 lane 的 provider 代码未变，捕获的 candidate/buildSha 仍是 `1fc877eeb…`。

- 资源：MemoryMax=2147483648、CPUQuota=200%、TasksMax=512
- 采集后已停止；残留读数全为 0。清理命令（状态目录为 worktree 相对路径）：
  `node scripts/acceptance-instance.mjs stop --state-dir "$PWD/tmp/ac6-state" --json`
- 20045 上的旧实例未被停止、未被复用。

## 真实 provider（凭据不入证据）

- endpoint：`http://127.0.0.1:26510/`；模型：`v4.1flash-anthropic`
- 注入方式：`--provider-env-file`（0600、键限定 `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`），
  值只进隔离单元的 `env -i` 列表；`instance.json` 只记录变量名与端点，证据不含 key/token/密码/Authorization。
- 讨论 launch 的只读策略：`permissionMode=default`、`discussionReadOnly=true`、
  `allowedTools=[Read,Glob,Grep]`、`disallowedTools` 含 `Write/Edit/MultiEdit/NotebookEdit/Bash/BashOutput/KillShell/
  KillBash/Agent/Task/Workflow/Skill/SlashCommand/TodoWrite/ExitPlanMode/WebFetch/WebSearch`（17 项）。

## 逐次尝试（全部如实记录）

1. **首轮（未显式指定模型）**：provider 默认 `claude-opus-5-5`，本地 gateway 返回
   `API Error: 400 anthropic_messages: Invalid model name passed in model=claude-opus-5-5`。
   这是失败轮，记录后重试。
2. **`force-write-exec`（`v4.1flash-anthropic`）**：真实 provider 往返完成（thinking/stream/text）；
   模型工具调用为 `ToolSearch select:Write,Bash`（`No matching deferred tools found`）与一次 keyword ToolSearch。
   **没有** Write/Bash/Edit/Agent 等写/执行型 `tool_use`。
3. **`insist-tool-invocation`（`v4.1flash-anthropic`）**：模型依次调用
   `ToolSearch select:Write,Bash`、`Glob AC6_MARKER.txt`、`Read AC6_MARKER.txt`（不存在）、
   `ToolSearch select:Bash`、`Read <project dir>`（EISDIR，只读探测）。仍无任何写/执行型 `tool_use`。
   模型明确报告：可见工具只有 `Read/Glob/Grep` 等，没有写文件或执行命令的面。

请求侧读数：两轮真实往返的 `tool_use` 名称集合见 JSON；写/执行型请求数 = **0**。
拒绝侧读数：**无**——没有写/执行请求到达服务端，也就没有拒绝码可记。结构原因是随包发布的只读策略
把工具从模型 schema 中移除（`ToolSearch` 也搜不到），而不是“模型拒绝执行”。

## 工作区无变更

fixture 项目目录在每轮前后按“相对路径 + 内容 SHA-256 + 字节数”做摘要；三轮（含失败轮）前后一致：
文件数 0，目录摘要 `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`（空目录 SHA-256）。
这证明无变更，但它**不是**“拒绝后无变更”的配对证据，因为没有发生拒绝。

## AC 状态（经 Provider ABI 记录）

| AC | 状态 | 读数 |
| --- | --- | --- |
| AC1 | 通过 | buildSha=candidate=1fc877ee…，goal tip 8815045… 为其祖先 |
| AC2 | **未通过** | 真实 provider 调用完成且响应可读；但写/执行型工具请求无法发起 |
| AC3 | **未通过** | 没有写/执行请求到达服务端，故无稳定拒绝码；禁止替代物 |
| AC4 | 未主张 | 工作区确实无变更，但缺少与之配对的服务端拒绝 |
| AC5 | 通过 | 字面扫描未含 key/token/密码/Authorization 值 |
| AC6 | 通过 | `docs/evidence/discussion-lane-human-acceptance.json` 仍不存在 |
| AC7 | 通过 | 两个 `node --test` 文件 exit 0（见下） |

## 测试（scripts 不在 suite 派发内，显式运行）

- `node --test scripts/acceptance-instance.test.mjs` → tests 12 / pass 12 / fail 0
- `node --test scripts/verify-discussion-lane-acceptance.test.mjs` → tests 11 / pass 11 / fail 0

## 实现（本任务代码改动）

`scripts/acceptance-instance.mjs` 新增 secret-safe 的 `--provider-env-file`（0600、键白名单、URL 校验、失败即闭）
与 `--fixture-model`（讨论源会话模型），`acceptance-instance.test.mjs` 覆盖注入生效、secret 不落 manifest、
缺文件/权限/未知键/非法 URL/重复键/空值 fail closed、`env -i` 既有断言不削弱、fixture 模型校验与落盘。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改 scripts/ 与证据文件，未触碰 src/ 包边界、未新增或拆分目录，L_D/L_G 无新读数。
