---
id: gap-agy-fork-edit-contract
title: Re-measure the agy 1.5.30 session/fork edit contract (messageId, first
  turn, transcript start, profile)
status: ready
labels:
  - gap
  - investigation
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Finding
agy 1.5.29 的实测（`docs/proposals/agy-provider-integration.md` §10）已经证明 `session/fork` 是 turn-boundary branch：只有嵌套 `_meta: {jetbrains:{air:{fork:{messageId:"step-N"}}}}` 生效，fork 保留“包含该 step 的整轮”并丢弃之后的轮；扁平 `_meta` 被忽略且不截断；未知 step 回 `-32602`。缺口是 1.5.30 的复测与四个尚未钉死的读数：

1. app anchor `agy-user-<stepIndex>` 到“上一轮 user step”的映射，以及 fork 传“被编辑轮”与“上一轮”的截断差异；
2. 编辑第一条消息时 `session/new` 与 `fork step-0` 的区别，确认第一条必须走空绑定而不是 fork；
3. fork 出的 `transcript_full.jsonl` 起始 `step_index`、step 编号是否全局单调，以及父前缀在子 transcript 中的缺失形状；
4. gateway profile 下 fork/new 的 model、effort、service profile 继承，以及 `session/fork`/`session/new` 的参数形状。

本任务只测量并记录契约，不改产品代码；T2/T3 消费它的读数。

<!-- dedup-ref -->
Related: `agy-dsh-edit-anchor-readiness`（done）给出 1.5.29 的“不支持安全 rewind”结论；本任务是该结论之后的重测与契约更新，机制和交付不同，不重复立案。

## AC
- [x] `node experiments/agy-fork-probe/probe.mjs --expect-version 1.5.30 --json /tmp/agy-fork-contract.json` exits 0，且 receipt 记录：initialize 广告 `sessionCapabilities.fork`；嵌套 fork 传“上一轮 user step”保留该轮并丢弃被编辑轮；嵌套 fork 传“被编辑轮 user step”保留被编辑轮（正/负对照）；扁平 `_meta` 不截断；未知 step 回 `-32602`；第一条编辑走 `session/new` 的行为；fork transcript 的第一个 `step_index`；fork 后 model/effort/profile 的实际生效值。— 已实测：`exit 0`，receipt `/tmp/agy-fork-contract.json`（`ok:true`、`agyVersion:1.5.30`）。逐项读数见 Evidence §1/§2。
- [x] `grep -n "1.5.30" docs/proposals/agy-provider-integration.md` exits 0，且 §10 写入本次复测读数、`agy-user-<stepIndex>` → `step-N` 的映射和第一条路径结论；1.5.29 的旧读数明确标为版本限定，不再作为唯一依据。— 已落地：`grep` 退出 0（17 处命中）；§10 标题改为“2026-12-13，agy 1.5.30 复测”，开头加版本限定注记，§10.2 给映射表、§10.4 给首条路径、§10.7 给 T2/T3 消费的 fork 序列。
- [x] `git diff --name-only -- server src | wc -l` 输出 `0`，证明本任务只改 `experiments/` 与文档，没有产品代码变更。— 已核对：`0`。改动仅 `experiments/agy-fork-probe/probe.mjs`（new）、`docs/proposals/agy-provider-integration.md`、`tasks/gap-agy-fork-edit-contract.md`。
- [x] 负控制：receipt 中扁平 `_meta` 与缺 `_meta` 两臂都记录为“完整复制/未截断”，且与嵌套 `_meta` 的截断读数可逐项对比；未知 step 分支记录完整 `-32602` 文本。— 已记录：flat/no-meta 两臂均 6 steps（完整复制），与 nested `step-1`（2）、`step-2`（4）逐项对比；`step-999`/`abc` 的完整 `-32602` 文本见 Evidence §3。
- [x] 清理：所有 probe 会话在 receipt 中标记 `closed`，探针使用临时 project/app-data-dir，不向真实 `~/.gemini/antigravity-cli/brain` 写入新会话（若使用真实数据根，必须在 receipt 列出新增/删除的会话 id 并说明清理）。— 已记录：8 个探针会话全部 `session/close`（`cleanup.closedSessions[].closed:true`），`processGroupEmpty:true`，未升级 SIGKILL；child 跑在隔离 `HOME` 下，真实数据根 `conversations` 559→559、`brain` 517→517（未新增/删除任何会话）。

## DoD
探针在本机真实 `agy 1.5.30` 与已配置 gateway profile 上实际跑通，receipt 与一张人类可读的契约表附在本任务 Evidence；文档 §10 已更新为 1.5.30 读数，并明确给出 T2/T3 要消费的 fork 序列（`sessionId`、`cwd`、嵌套 `_meta`、返回的新 `sessionId`、transcript 起始 step、model/profile 应用方式）。用户的正常 agy 会话未被修改，探针会话全部 `session/close`；不接受“读了 changelog”代替实测。

## Touches
- experiments/agy-fork-probe/probe.mjs (new)
- docs/proposals/agy-provider-integration.md
- tasks/gap-agy-fork-edit-contract.md

## Evidence

### 1. 环境与探针

- 真实 `agy 1.5.30`（`agy --version` → `1.5.30`）。gateway profile 从 `~/.config/cloudpit/agy.settings.json` 解析出 `tokyo-alpha` = `http://127.0.0.1:26510`（`wireProtocol:openai`），secret 只进 child env，未进 argv/日志/receipt。
- 探针：`experiments/agy-fork-probe/probe.mjs`（new）。AC1 命令：
  ```
  node experiments/agy-fork-probe/probe.mjs --expect-version 1.5.30 --json /tmp/agy-fork-contract.json
  ```
  → `exit 0`，receipt `ok:true`。
- 基线：3 轮真实 prompt（`ALPHAONE`/`BETATWO`/`GAMMATHREE`）= 6 个 step（`USER_INPUT`/`PLANNER_RESPONSE` 交替，`idx 0..5`）。

### 2. 人类可读契约表（agy 1.5.30）

| request | reading | tier |
| --- | --- | --- |
| `session/new {cwd, mcpServers:[]}` | empty conversation, 0 steps | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:step-2` | new sessionId; .db steps=4; transcript first step_index=4 | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:step-4` | new sessionId; .db steps=6; transcript first step_index=6 | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:step-1` | new sessionId; .db steps=2; transcript first step_index=2 | measured |
| `session/fork {sessionId, cwd, _meta:flat} messageId:step-1` | new sessionId; .db steps=6; transcript first step_index=6 | measured |
| `session/fork {sessionId, cwd, _meta:absent}` | new sessionId; .db steps=6; transcript first step_index=6 | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:step-0` | new sessionId; .db steps=2; transcript first step_index=2 | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:step-999` | -32602 session/fork failed: Failed to fork session &lt;id&gt;: invalid_argument: conversation &lt;id&gt; has no step 999 to fork at | measured |
| `session/fork {sessionId, cwd, _meta:nested} messageId:abc` | -32602 session/fork failed: fork point message "abc" is not a message of this agent | measured |

关键读数：

- **capability**：`initialize.agentCapabilities.sessionCapabilities` = `{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}}`（`fork:true`）。
- **anchor 映射**（实时 assistant `messageId`）：turn 1 = `step-1`（user `step-0`）、turn 2 = `step-3`（user `step-2`）、turn 3 = `step-5`（user `step-4`）；app user 行 id 是 `agy-user-<stepIndex>`。
- **截断差异**：编辑第 3 轮 → fork 传上一轮 user step `step-2` → 保留第 1-2 轮（4 steps，被编辑的第 3 轮消失）；fork 传被编辑轮 user step `step-4` → 保留全 3 轮（6 steps，正对照）。
- **首条**：`session/new` = 0 steps（空会话）；`fork step-0` = 2 steps（保留第 1 轮）⇒ 第一条必须走空绑定，不能 fork。
- **transcript 投影**：子 `transcript_full.jsonl` 从“保留前缀 step 数”开始（fork `step-1`→2、`step-2`→4、`step-4`→6、flat/no-meta→6）；step 编号全局单调连续（`globallyMonotonic:true`）；父前缀 `step<=forkStep` 只在子 `.db` 里、子 transcript 只含后缀（缺失集：`step-1`→`[0,1]`、`step-2`→`[0,1,2,3]`、flat/no-meta→`[0..5]`）。
- **model/effort/profile 继承**：每个 fork 的 `models.currentModelId` = `v4.1flash`（继承父会话 `set_model`）、`modes.currentModeId` = `default`；`configOptions` 只有 `model`/`mode` 两项，**没有 effort**（`effortAdvertised:false`）；service profile 是进程级（fork 与 `session/new` 同一 child env 的 `tokyo-alpha`），不在 fork 参数里。

### 3. 负控制

- 扁平 `_meta` 与缺 `_meta` 两臂均记录为 **6 steps（完整复制/未截断）**，与嵌套 `step-1`（2 steps）、`step-2`（4 steps）逐项对比；扁平写法被静默忽略。
- 未知 step `step-999` → 完整 `-32602 Failed to fork session …: invalid_argument: conversation … has no step 999 to fork at`；畸形 `abc` → 完整 `-32602 fork point message "abc" is not a message of this agent`。
- 清理：`cleanup.closedSessions` 8 条全部 `closed:true`；`processGroupEmpty:true`、`escalatedToSigkill:false`；真实数据根 `conversations 559→559`、`brain 517→517`（`realDataUntouched`）。

### 4. T2/T3 要消费的 fork 序列

1. 版本门：只有 `initialize.agentCapabilities.sessionCapabilities.fork` 存在才允许非空 fork 路径。
2. `session/fork {"sessionId":"<oldProviderId>","cwd":"<projectPath>","_meta":{"jetbrains":{"air":{"fork":{"messageId":"step-<prevUserStep>"}}}}}` → 返回**新的** `sessionId`（`models.currentModelId` 继承父会话的 `v4.1flash`，`modes.currentModeId` = `default`）。
3. 随后 `session/close` 并结束短生命周期进程；新 id 写进 binding，旧 id 进 `superseded_provider_sessions`（同一事务）。
4. 投影：父 transcript `step_index <= forkStep` 的原始行 + 子 transcript 全部行，**单 pass** 喂进 reader（编号连续、无需 offset 重映射）；usage 前缀一起累计；step 非单调或父文件缺失 fail closed。
5. 首条：没有上一轮 user step，走空绑定（`session/new` 路径），`resumeThroughId:null`。
6. model/effort/profile：fork 与 `session/new` 同一 child 进程（同一 launch profile env）；`configOptions` 只有 `model`/`mode`，1.5.30 不广告 effort 配置项，不要伪造 effort 读数。

### 5. 门

- `node experiments/agy-fork-probe/probe.mjs --expect-version 1.5.30 --json /tmp/agy-fork-contract.json` → `exit 0`（receipt `ok:true`）。
- `grep -n "1.5.30" docs/proposals/agy-provider-integration.md` → exit 0。
- `git diff --name-only -- server src | wc -l` → `0`。

该轴仍暗,理由:本任务只做 agy 1.5.30 fork 契约复测（experiments/ + docs），未声明 archguard L_D/L_G 判据面，无深轴读数。
