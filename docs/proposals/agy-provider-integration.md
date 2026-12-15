# agy provider integration — measured contract (M0)

状态：M0 契约冻结（2026-12-07）；§9 于 2026-12-08 追加 agy 1.5.26 的 native gateway auth 与跨 profile `session/load` 实测。§1–§8 保留 agy 1.5.25 的只读实测；§9 的读数版本限定为 1.5.26，且明确区分 **native CLI behavior** 与 **shipping app behavior**。每条结论都带**来源命令**与**读数**，并标注三档：

- **measured**：在本机用真实 `agy` 执行过，读数逐字记录；
- **inferred**：由 measured 帧的字段语义推出，未单独验证；
- **not-evaluated**：没有可信读数。后续任务不得把它当成已支持，除非补上实测。

fixture 与 fake harness：

| 文件 | 内容 |
| --- | --- |
| `server/modules/providers/tests/fixtures/agy-acp-frames.jsonl` | 六类 ACP 帧的真实样本（19 条记录，带 `class`/`provenance`/`sourceCommand`） |
| `server/modules/providers/tests/fixtures/agy-headless-events.jsonl` | headless `init` / `step_update` / `result` 真实样本与两条错误分支 |
| `server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl` | `transcript_full.jsonl` 行样本（6 行） |
| `server/modules/providers/tests/fixtures/agy-summaries-metadata.json` | `conversation_summaries.db` 的 schema、列与样本行 |
| `server/modules/providers/tests/fixtures/fake-agy.mjs` | 无依赖 fake `agy`：`--version`、`acp`、headless stream-json |
| `server/modules/providers/tests/helpers/fake-agy-executable.ts` | 临时 PATH/HOME 沙箱与 fake ACP transport |
| `server/modules/providers/tests/agy-contract.test.ts` | 逐字段断言、缺失字段假形态、版本守卫、fake 两轮与错误分支 |

`agy-contract.test.ts` 不读取真实 `~/.gemini/antigravity-cli`，也不要求本机安装 agy：
所有子进程都在 `mkdtemp` 的 HOME/PATH 下运行 fake。

---

## 1. 版本与实测环境

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| CLI 版本 | `1.5.25` | `agy --version`（2026-12-07，二进制 `/home/yale/.local/bin/agy`） | measured |
| native gateway auth / 跨 profile load 版本 | `1.5.26` | `agy --version`（2026-12-08，同一二进制；§9） | measured |
| 2026-12-04 对照版本 | `1.5.22` | `agy --version`（会话 `1882522c`） | measured |
| ACP `agentInfo` | `{"name":"Antigravity ACP Server","version":"1.5.25"}` | `agy acp` + `initialize`（见下） | measured |
| 模型目录 | 4 项：`gemini-4-hydrogen-high` / `-xhigh` / `-medium` / `-low` | `agy models` → `Fetching available models...` 后每行 `modelId<TAB>name` | measured |
| 子命令 | `acp`、`agent`、`agents`、`changelog`、`conversations`、`help`、`install`、`mcp`、`mic-serve` | `agy help` | measured |
| 会话数据根 | `~/.gemini/antigravity-cli/`（`conversation_summaries.db`、`brain/<id>/.system_generated/logs/transcript_full.jsonl`、`conversations/<id>.db`） | `ls -la ~/.gemini/antigravity-cli` | measured |

证据会话：2026-12-07 `684c1742-56d9-4937-8e62-03cfbe9ba8cf`，2026-12-04
`1882522c-2148-476e-951a-2ce6f379044e`。

---

## 2. ACP 传输

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 启动 | `agy acp`，stdio | `agy acp --help`（`--stdio Use stdio JSON-RPC transport (default)`） | measured |
| 编码 | 每行一个 JSON 对象（NDJSON），JSON-RPC 2.0 | 探针按 `\n` 切分并 `JSON.parse` 全部成功 | measured |
| 进程模型 | 单进程可服务多个 session；`--process-per-session` 为可选隔离 | `agy acp --help` | measured（flag 存在）/ not-evaluated（行为未跑） |
| 客户端能力声明 | `{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true/false}}` | `node probe.mjs`（spawn `agy acp --dangerously-skip-permissions`） | measured |

`--dangerously-skip-permissions` 会让工具调用不再发权限请求；默认（无该 flag）会发
`session/request_permission`，见 §2.5。

### 2.1 `initialize`（request + result）

request（客户端 → agent）：

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":false}}}
```

result 的关键字段（1.5.25 逐字读数）：

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `result.protocolVersion` | `1` | measured |
| `result.agentInfo` | `{"name":"Antigravity ACP Server","version":"1.5.25"}` | measured |
| `result.authMethods[]` | 4 项：`oauth-personal`、`oauth-business`、`gemini-api-key`、`agent-platform`，每项含 `id`/`name`/`description`；1.5.26 仍**不列出** `gateway`（见 §9：可显式调用但不在 discovery 面） | measured |
| `result.agentCapabilities.loadSession` | `true` | measured |
| `result.agentCapabilities.sessionCapabilities` | `resume`、`close`、`load`、`list`、`additionalDirectories`、`fork` 均存在（空对象） | measured |
| `result.agentCapabilities.session_capabilities` | 同上的 snake_case 别名，两套键同时出现 | measured |
| `result.agentCapabilities.promptCapabilities` | `{"image":true,"audio":false,"embeddedContext":true}` | measured |
| `result.agentCapabilities._meta.antigravity` | `{"tier":true,"systemPrompt":{"append":true},"autoReview":true}` | measured |

来源命令：`node /tmp/agy-acp-probe/probe2.mjs`（spawn `agy acp`，`initialize` id=1）。
fixture：`acp-initialize-request`、`acp-initialize-result`。

### 2.2 `session/new`

request：

```json
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/tmp","mcpServers":[]}}
```

result 的关键字段：

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `result.sessionId` | UUID，例如 `848a50e5-942c-4d9d-9a7d-19afebfc145f` | measured |
| `result.models.availableModels[]` | 4 项 `{"modelId","name"}`，与 `agy models` 一致 | measured |
| `result.models.currentModelId` | `gemini-4-hydrogen-high`（默认） | measured |
| `result.modes.currentModeId` | `default` | measured |
| `result.modes.availableModes[]` | `default`、`accept-edits`、`plan`，每项 `{"id","name","description"}` | measured |
| `result.configOptions[]` | `model`、`thought_level`、`mode`，每项 `{"id","name","category","type","currentValue","options":[{value,name}]}` | measured |
| `result._meta.antigravity.tier` | `{"name":"Antigravity Starter Quota","id":"g1-plus-tier","upgradeUri":"https://antigravity.google/g1-upgrade"}` | measured（当前账号档位） |

来源命令：`node /tmp/agy-acp-probe/probe2.mjs`（`session/new`）。
fixture：`acp-session-new-request`、`acp-session-new-result`（result 在采集时被 1800 字符截断，
`configOptions.mode.options` 尾段按同帧 `modes.availableModes` 补全，已在 `provenance` 注明）。

### 2.3 `session/prompt`

request：

```json
{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"4da04057-6188-426a-9655-273e5a10e484","prompt":[{"type":"text","text":"Reply with exactly ACP_OK"}]}}
```

result 的关键字段：

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `result.stopReason` | `end_turn` | measured |
| `result.usage` | `{"inputTokens":12108,"outputTokens":28,"cachedReadTokens":0,"cachedWriteTokens":0,"thoughtTokens":24,"totalTokens":12136}` | measured |
| 轮内的流式输出 | 不走 result，走 `session/update` 通知（见 §2.4） | measured |

来源命令：`node /tmp/agy-acp-probe/probe.mjs`（`session/prompt`）。
fixture：`acp-session-prompt-request`、`acp-session-prompt-result`。

多轮：同一 `sessionId` 的第二条 `session/prompt` 在 1.5.25 上**未单独实测**（M2 的
fake + 真实两臂要求补）。headless 多轮已实测（§3.2），ACP 多轮属于 not-evaluated。

### 2.4 `session/update`（agent → client，通知）

外层固定：

```json
{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"<uuid>","update":{...}}}
```

`update.sessionUpdate` 的 measured 取值与字段：

| `sessionUpdate` | 字段读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| `available_commands_update` | `availableCommands:[{name,description}]`，实测含 `goal`、`compact`、`schedule`、`browser`、`plan`、`grill-me`、`learn`、`agy-customizations`、`antigravity-guide`（采集在 1000 字符处截断，成员形状确定） | `probe.mjs` | measured |
| `usage_update` | `{"used":0或者累计值,"size":1048576}`；轮前 `used=0`，轮后为累计上下文（如 `12136`） | `probe.mjs` | measured |
| `session_info_update` | `{"title":"<agent 生成标题>"}`，例如 `Simple Response Test` | `probe.mjs` | measured |
| `agent_message_chunk` | `{"content":{"type":"text","text":"ACP_OK"}}`，可多次分片 | `probe.mjs` | measured |
| `agent_thought_chunk` | `{"content":{"type":"text","text":"..."}}`，思考文本，可缺席 | `probe3.mjs` | measured |
| `current_mode_update` | `{"currentModeId":"accept-edits"}` | `probe2.mjs`（`session/set_mode` 后） | measured |
| `config_option_update` | `{"configOptions":[...]}`，与 `session/new` 同形 | `probe2.mjs` | measured（截断样本未入 fixture） |
| `tool_call` | `{"toolCallId","name","args",…,"status":"in_progress","kind":"edit|execute","title","locations"[],"rawInput"}` | `probe2.mjs` / `probe4.mjs` | measured |
| `tool_call_update` | 同上再带 `rawOutput` 与 `content[]`；`write_file` 完成时 `content` 为 `[{"type":"diff","path","newText"}]`，`run_command` 完成时 `rawOutput={"output","exit_code"}` 且 `content[0].type="content"` | `probe2.mjs` / `probe4.mjs` | measured |
| `user_message_chunk` | `{"content":{"type":"text","text":"..."}}`，`session/load` 回放历史时出现 | `probe2.mjs`（`session/load`） | measured |

fixture 覆盖每个 measured 变体（`acp-session-update-*`）。

### 2.5 `session/request_permission`（request + reply）

默认模式下执行 `run_command` 时，agent 在 `tool_call` 进入 pending 后发起：

```json
{"jsonrpc":"2.0","id":4,"method":"session/request_permission","params":{
  "sessionId":"f5cccaa5-ca45-4bb9-94f8-d77d7e1318a0",
  "toolCall":{"sessionUpdate":"tool_call","toolCallId":"call_188363534476799679","name":"run_command",
    "args":{"CommandLine":"echo AGY_CMD_PROBE","WaitMsBeforeAsync":5000,"toolSummary":"Echo probe command"},
    "status":"pending","kind":"execute","title":"echo AGY_CMD_PROBE","rawInput":{...}},
  "options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"deny","name":"Deny","kind":"reject_once"}]}}
```

客户端回复（实测 allow）：

```json
{"jsonrpc":"2.0","id":4,"result":{"outcome":{"outcome":"selected","optionId":"allow"}}}
```

| 读数 | 值 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 触发条件 | 默认模式 + 工具需要授权（实测 `run_command`）；`--dangerously-skip-permissions` 下不触发 | `probe4.mjs` | measured |
| `options` | 恰为 `allow`(allow_once) 与 `deny`(reject_once) | `probe4.mjs` | measured |
| allow 后效果 | 命令真实执行，后续 `tool_call_update.status="completed"`、`rawOutput.output` 含输出 | `probe4.mjs` | measured |
| deny 后效果 | 只有 fake 覆盖；真实 agy 的 deny 行为未测 | — | not-evaluated（M3 必须补） |
| 无人值守（无浏览器/无用户轮） | 未测 | — | not-evaluated（M3） |
| 请求的 JSON-RPC id | 探针只打印 `params`，帧级 id 未逐字记录；fixture 以 `4` 重建 | `probe4.mjs` | measured（params）/ inferred（id 值） |

fixture：`acp-session-request-permission`、`acp-session-request-permission-reply`。

### 2.6 其它 measured 但不在六类契约内的动词

| 动词 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| `session/list` | `result.sessions:[{sessionId,cwd,title,updatedAt}]`，按时间倒序 | `probe2.mjs` | measured |
| `session/load` | 回放历史 `user_message_chunk` / `tool_call`，并以与新会话相同的 `models`/`modes`/`configOptions` result 结束 | `probe2.mjs` | measured |
| `session/set_model` | `result:{}`；随后发 `config_option_update` | `probe2.mjs` | measured |
| `session/set_mode` | `result:{}`；随后发 `current_mode_update`（`accept-edits`） | `probe2.mjs` | measured |
| `session/close` | `result:{}` | `probe2.mjs` | measured |
| `session/cancel` | 发出后 **没有 JSON-RPC 响应**（探针超时）；进程仍存活直到 SIGTERM，`exit 0` | `probe3.mjs` | measured（无响应）/ not-evaluated（cancel 后下一轮） |
| `session/fork` | 1.5.24/1.5.25 请求超时、无响应；1.5.30 复测有响应（turn-boundary branch，嵌套 `_meta` 生效），见 §10 | `probe2.mjs` / `experiments/agy-fork-probe/probe.mjs` | measured（1.5.30） |
| `session/resume` | 请求超时，无响应（`session/load` 可用） | `probe3.mjs` | not-evaluated |

后续 M2 不得仅凭 `agentCapabilities` 就声明 resident/cancel 能力：`session/cancel` 的下一轮
存活与 `session/close` 的进程组无残留必须用真实 `agy acp` 两臂补测。

---

## 3. headless stream-json

启动（2026-12-07 实测）：

```bash
agy --disable-slash-commands --output-format stream-json --model gemini-4-hydrogen-low \
  --print 'Say exactly: AGY_STREAM_OK'
```

三条 `event` 类型是契约面：`init`、`step_update`、`result`。每行一个 JSON 对象。

### 3.1 `init`

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `event` | `"init"` | measured |
| `conversation_id` | UUID；同一进程多轮不变 | measured |
| `init.model` | `gemini-4-hydrogen-low`（来自 `--model`） | measured |
| `init.cwd` | 进程 cwd（实测 `/tmp`） | measured |
| `init.tools[]` | 58 个工具名字符串（`run_command`、`view_file`、`write_to_file`、`browser_*` 等） | measured |
| `init.permission_mode` | `request-review`（默认）；`--dangerously-skip-permissions` 时为 `always-proceed` | measured |

来源：上面的 `--print` 命令；`probe` 工具调用读数为
`{"event":"init","conversation_id":"2c11220e-…","init":{…}}`。fixture：`headless-init`。

### 3.2 `step_update`

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `step_update.conversation_id` | 同 `init` | measured |
| `step_update.step_index` | 整数；用户输入为 `0`，agent 文本步为 `1`，工具步顺延 | measured |
| `step_update.state` | `ACTIVE` / `DONE` | measured |
| `step_update.step_type` | `user_input` / `agent_response` / `tool` | measured |
| `text_delta` | `agent_response` 的增量文本（可多片，如 `"AGY_STREAM_O"` 后 `"K"`） | measured |
| `duration_seconds` | DONE 时的秒数（如 `2.418618561`） | measured |
| `usage` | DONE 时 `{"input_tokens","output_tokens","thinking_tokens","cache_read_tokens","total_tokens"}` | measured |
| `tool_name` / `tool_info` | 工具步：`tool_name`、`tool_info.name`、`tool_info.parameters`、`tool_info.output` | measured |

fixture：`headless-step-update-*`。

### 3.3 `result`

| 字段 | 读数 | 档位 |
| --- | --- | --- |
| `event` | `"result"` | measured |
| `result.conversation_id` | 同 `init` | measured |
| `result.status` | `SUCCESS` / `ERROR` | measured |
| `result.response` | 最终文本（含结尾 `\n`） | measured |
| `result.duration_seconds` | 秒 | measured |
| `result.num_turns` | 第 1 轮 `1`，同进程第 2 轮 `2` | measured |
| `result.usage` | 与 step_update 同形的累计 token | measured |
| `result.error` + `finished_reason:"error"` | 仅 ERROR 分支；`stderr` 同步打印 `error: ...` | measured |
| `result.denied_actions` | 默认权限模式软拒绝时出现，如 `[{"action":"command","display_name":"Bash"}]`；见 §3.5 | measured（2026-12-08，1.5.25） |

fixture：`headless-result`、`headless-stream-input-result`、`headless-error-missing-event`、
`headless-error-missing-message`。

### 3.4 多轮输入（`event=user`）

实测输入形状：

```json
{"event":"user","message":{"role":"user","content":[{"type":"text","text":"Reply with exactly MT_ONE"}]}}
```

| 读数 | 值 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 同一进程两轮 | 两行输入 → 两个 `result`，`conversation_id` 不变，`num_turns` 依次 `1`、`2` | `node multiturn.mjs`：`agy --disable-slash-commands --input-format stream-json --output-format stream-json` | measured |
| 跨进程恢复（`--conversation`） | 两个独立进程带同一 `--conversation <id>`：第二个进程的 `init` 与 `result` 的 `conversation_id` 与第一个相同，`num_turns` 为 `2`，`step_index` 接着递增（0–2 → 3–5） | `agy --disable-slash-commands --output-format stream-json --conversation 2c772e7f-… -p 'Reply with exactly M5_SECOND_TURN'`（2026-12-08，1.5.25） | measured |
| 输入字段要求 | `event` 必须存在；`event:"user"` 必须带 `message` | §3.5 的错误分支 | measured |
| `event:"user_message"` | 不被支持：stderr `warning: ignoring unsupported stream input message event "user_message"`，进程 exit 0，无 `result` | `agy ... --input-format stream-json` | measured |
| 缺 `event` | exit 1，`result.status="ERROR"`，`error` 为 `stream input message is missing the "event" field` | 同上 | measured |
| 缺 `message` | exit 1，`result.status="ERROR"`，`error` 为 `stream input "user" message is missing the "message" field` | 同上 | measured |
| 之后能否恢复/继续 | 错误后进程退出，未测恢复 | — | not-evaluated |

### 3.5 headless 的权限边界

| 项目 | 读数 | 档位 |
| --- | --- | --- |
| 默认模式（`request-review`）遇到需要授权的工具 | **软拒绝，且进程 exit 0**：`tool` 步 `state:"ERROR"`、`tool_info.error.type="TOOL_ERROR"`、`message` 以 `permission check failed … user denied permission to run command` 开头；`result.status="SUCCESS"`、`response=""`、`denied_actions:[{"action":"command","display_name":"Bash"}]`；stderr 打印 `jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. …`（2026-12-08，1.5.25：`agy --disable-slash-commands --output-format stream-json -p 'Run exactly this command using run_command: echo AGY_M5_SOFT_DENY_PROBE'`）。因此 **不能从 `status` 读成功**；per-run runtime 把 `denied_actions` 非空视为该轮失败并展示 stderr | measured |
| `--dangerously-skip-permissions` | `read_file` 工具真实执行，`result.status=SUCCESS` | measured |
| 附件/图片输入 | 未测；per-run runtime 在任何附件存在时显式拒绝该轮，不静默丢弃 | not-evaluated |

---

## 4. `transcript_full.jsonl`

位置：`~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl`。

每行一个步骤（NDJSON）。`transcript.jsonl` 是紧凑版；`transcript_full.jsonl` 含完整
`content` / `tool_calls`。

| `type` | 必填字段（实测） | 来源 | 档位 |
| --- | --- | --- | --- |
| `USER_INPUT` | `step_index`、`source:"USER_EXPLICIT"`、`type`、`status`、`created_at`、`content` | `1882522c`（1.5.22）与 `684c1742`（1.5.25） | measured |
| `PLANNER_RESPONSE`（仅文本） | 再加 `model`、`input_tokens`、`cache_read_tokens`、`output_tokens`、`content` | 同上 | measured |
| `PLANNER_RESPONSE`（带工具） | 用 `tool_calls:[{name,args}]` 代替 `content`；args 形如 `{"CommandLine","WaitMsBeforeAsync","toolSummary"}`（`run_command`）或 `{"Path"}`（`read_file`） | `684c1742`（1.5.25） | measured |
| `GENERIC` | `step_index`、`source:"MODEL"`、`status`、`created_at`、`content`（工具输出全文） | `684c1742`（1.5.25） | measured |

`created_at` 为 UTC ISO-8601（`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$`）。
`USER_INPUT.content` 实测包裹 `<USER_REQUEST>…</USER_REQUEST>`、
`<ADDITIONAL_METADATA>`、`<USER_SETTINGS_CHANGE>`；下游解析应容忍这些标签而不是依赖固定整串。

fixture 的 6 行：前 2 行来自 2026-12-04（agy 1.5.22），后 4 行来自 2026-12-07（agy 1.5.25）；
两天的行形状一致，1.5.25 的读数满足本契约，1.5.22 行作为形状稳定性对照。

来源命令：

```bash
F=~/.gemini/antigravity-cli/brain/75dee170-4c4e-4ce4-b047-92600ef52564/.system_generated/logs/transcript_full.jsonl
sed -n '1,4p' "$F"
```

---

## 5. `conversation_summaries.db`

位置：`~/.gemini/antigravity-cli/conversation_summaries.db`（SQLite 3，read-only 可读）。

主表 `conversation_summaries` 的实测列（21 列）：

`conversation_id`、`title`、`preview`、`step_count`、`last_modified_time`、
`workspace_uris`（JSON 数组字符串，如 `["file:///tmp/agy-acp-probe/ws2"]`）、`status`
（如 `CASCADE_RUN_STATUS_IDLE`）、`source`、`project_id`、`agent_name`、
`parent_conversation_id`、`nesting_depth`、`battle_id`、`winning_conversation_id`、
`not_fully_idle`、`killed`、`last_user_input_time`、`last_user_input_step_index`、
`app_data_dir`（实测 `antigravity-cli`）、`raw_summary`（BLOB，protobuf）、`group_id`。

辅助表/索引：`search_schema_version`、`conversations_fts`（FTS5，14 列，`unicode61
remove_diacritics 2`，prefix `1 2 3`）、`conversation_parents`。

来源命令：

```bash
node -e "const Database=require('better-sqlite3');const db=new Database(process.env.HOME+'/.gemini/antigravity-cli/conversation_summaries.db',{readonly:true});console.log(db.prepare('select name,sql from sqlite_master where type=\'table\'').all());console.log(db.prepare('select * from conversation_summaries order by last_modified_time desc limit 3').all())"
```

读数：`conversation_summaries` 56 行（2026-12-07 采集），`raw_summary` 为 protobuf BLOB；
`conversations/<id>.db` 的 `steps.step_payload` 也是 protobuf，**不在本契约内**。

| 项目 | 档位 | 说明 |
| --- | --- | --- |
| 主表列名与类型 | measured | fixture `agy-summaries-metadata.json` |
| `workspace_uris` 是 JSON 字符串 | measured | 需 `JSON.parse` 后得到数组 |
| FTS5 表存在与列 | measured | 只记录 schema，未验证索引更新行为 |
| `raw_summary` / `steps.step_payload` 解码 | not-evaluated | 用户裁定历史正文只用 transcript；不解析 conversations DB 的 protobuf |
| DB 在运行中的写入时序/锁 | not-evaluated | M1 读取时需处理 WAL/locked |

---

## 6. 能力矩阵（供 M1–M5 引用）

| 能力 | 结论 | 依据 |
| --- | --- | --- |
| ACP 单轮文本 | measured | §2.1–2.4 |
| ACP 工具调用 + allow | measured | §2.4–2.5 |
| ACP 权限 deny / 无人值守 | not-evaluated | §2.5 |
| ACP 同 session 多轮 | not-evaluated | §2.3 |
| ACP cancel / close 语义 | cancel 无响应 measured；下一轮与进程组无残留 not-evaluated | §2.6 |
| ACP fork / resume | not-evaluated | §2.6 |
| headless 单轮 `--print` | measured | §3.1–3.3 |
| headless 多轮 `event=user` | measured | §3.4 |
| headless 跨进程恢复 `--conversation` | measured | §3.4 |
| headless 软拒绝（auto-deny，exit 0） | measured；`denied_actions` 是唯一可靠信号 | §3.5 |
| transcript_full 历史读取 | measured（行形状） | §4 |
| conversation_summaries 元数据 | measured（schema/列） | §5 |
| conversations DB protobuf | not-evaluated，且属非目标 | §5 |
| Gemini-compatible 自定义端点 | 2026-12-04 在 1.5.22 上单轮可用；1.5.25 未复测 | M4 的 not-evaluated 缺口 |
| ACP native gateway auth（显式 `authenticate {methodId:"gateway"}`） | measured（1.5.26 native CLI）；**app 未实现** | §9.1 |
| gateway 的 service-specific 模型目录与 `session/set_model` | measured（1.5.26 native CLI）；**app 未实现** | §9.2 |
| 跨 profile `session/load` restore（Google↔gateway） | measured（1.5.26 native CLI）；**app 未实现，且必须 fail closed** | §9.3 |

---

## 7. fake harness 的边界

`fake-agy.mjs` 只实现上表 **measured** 的动词：

- 支持：`--version`、`acp`（`initialize`、`session/new`、`session/prompt`、
  `session/load`、`session/set_model`、`session/set_mode`、`session/close`、
  `session/request_permission`）、headless `init` / `step_update` / `result`。
  M5 起 headless 还支持 `--conversation <id>` 恢复、`tool` 步（`FAKE_AGY_TOOL`）与
  实测软拒绝分支（`FAKE_AGY_SOFT_DENY`），以及仅供 abort 判据使用的挂起臂
  `FAKE_AGY_SLOW`。
- 刻意不实现：`session/cancel`、`session/fork`、`session/resume` —— 真实语义未测，
  fake 返回 JSON-RPC `-32601`，避免把猜测固化成“契约”。
- fake 的 `session/request_permission` 支持 allow 与 deny 两条臂，但 **deny 在真实 agy 上
  未测**，测试只把它当作 fake 行为，不作为产品能力证据。
- 所有子进程使用 `mkdtemp` 的 HOME 与只含 fake `agy` + node 的 PATH；本机没装 agy 也能跑。

运行方式：

```bash
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-contract.test.ts
```

测试同时断言：六类 ACP 帧的逐字段形状、三类 headless 事件、缺失字段的假形态变红、
版本守卫可读且拒绝非 1.5.25、fake 两轮同 conversation、两条输入错误分支。

---

## 8. A 决策落地：agy resident-only（2026-12-08）

人裁定 **A**：agy 彻底 resident-only，移除 per-run headless 实现，并放弃 custom model。
依据是 `gap-agy-resident-custom-model-experiment` 的五臂隔离实验：

- **未启用 native gateway auth 的 plain `agy acp`**（1.5.25 实测；1.5.26 的 plain 路由同）
  不接受 `--model` / `--settings`，`settings.json` 顶层 `model` 对 ACP `session/new` 无效；
  该路由只 advertising 内置模型，`session/set_model` 对 custom id（`v41`、
  `gemini-api://v4.1flash`、`v4.1flash`）返回 `-32602 Unknown model ID`。
- 只有已移除的 headless per-run 路径的 `--model v41` 能选中 custom model；per-run 与
  常驻 ACP 持有同一 conversation 会形成第二进程，因此一并移除。
- 结论（**版本与路由限定**）：在未启用 native gateway auth 的 plain `agy acp`——即当前
  app 的 spawn 路径——custom model 没有可选路径，picker/模型库/端点编辑器都不再提供它，
  避免制造必然失败的 turn。agy 1.5.26 的 native gateway auth 能在显式
  `authenticate({methodId:"gateway"})` 后选择网关模型（§9）；**当前 app 未实现该路由**，
  因此本节的 app 侧结论不变，且 §9 不构成对 A 决策的推翻。

落地后的产品事实：

| 方面 | 结论 |
| --- | --- |
| capability | `lifecycleModes: ['resident']`，`defaultLifecycleMode: 'resident'`，`supportsCustomModels: false` |
| 新会话 | 一律 resident；显式 `per-run` 创建返回 409 `LIFECYCLE_MODE_NOT_SUPPORTED` |
| 旧会话 | DB migration `migrateAgySessionsToResident` 把 `provider='agy' AND lifecycle_mode='per-run'` 改为 `resident`；首个 turn 用 `session/load` 恢复原 conversation，失败则新建 |
| per-run dispatch | 已删除 headless runtime；若仍有调用到达 runtime facet，返回 409 `AGY_RESIDENT_ONLY` |
| picker / 模型库 | `AgyProviderModels` 过滤 settings.json / 投影后 `agy models` 里的 custom 条目；默认始终是内置模型；provider_models 对 agy 的 create/duplicate/update 返回 409 `MODEL_CUSTOM_UNSUPPORTED`（delete 保留为清理路径） |
| resident 旧模型选择 | 未知/自定义 id 在 `session/set_model` 前回退到内置默认，并发 `status: model_fallback` warning；turn 不失败 |
| Shell | descriptor `residentShellClosed: true`；`AgyShellProvider` 只起裸 `agy`，不再 `--conversation` |
| custom endpoint | 仍保存并投影 `modelProvider` / `baseUrl` / `GEMINI_API_KEY` / `secret`，可把内置模型路由到网关；面板不再有 custom model 编辑器，遗留 `customModels` 对象只读回写、不参与选择 |

测试入口：

```bash
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-resident-only.test.ts
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-resident-acp.test.ts
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-custom-endpoint.test.ts
```

§3 的 headless stream-json 仍是**历史实测记录**（M0/M5 的 CLI 契约与 `fake-agy.mjs`
样本），但不再是产品支持路径；任何「plain 路由下 agy 可选 custom model」的说法都已作废。
唯一例外是 §9 的 native gateway auth（1.5.26 CLI 实测），它**不是**当前 app 的行为。

---

## 9. ACP native gateway 认证与跨 profile `session/load`（agy 1.5.26 实测）

状态：**native CLI behavior measured**（2026-12-08，agy 1.5.26）；shipping app implements named gateway profiles and explicit authentication.
resident app 已不再用 `agy acp --dangerously-skip-permissions` 启动：该 flag 会让 agent 不再发
`session/request_permission`（§2.5），使 composer 的 Default/Plan 选项形同虚设。启动现在是裸
`agy acp`；resident 默认模式为 `acceptEdits`，每轮 `session/prompt` 前按
`turn.options.permissionMode` 发 `session/set_mode`（`default`→`default`、`acceptEdits`→`accept-edits`、
`plan`→`plan`），同一模式不重复发送，显式 `default` 真的 Ask。gateway profile 仍独立决定 child
env、显式 `authenticate` 与模型目录。
当前实现从 session row 解析 profile，在 `session/new` / `session/load` 前认证，并持久化 profile binding。
`session/prompt` 只在整轮结束时返回，所以默认不是「一个固定超时」而是**空闲看门狗 + 绝对上限**：
每收到一帧 `session/update` 就重置空闲窗口（默认 120000ms，`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS`），
总时长另受绝对上限约束（默认 7200000ms，`AGY_ACP_PROMPT_CEILING_MS`）。沉默到空闲窗口即判定 agent
已死并回复 `AGY_ACP_REQUEST_TIMEOUT`；绝对上限是「永远在说话的死进程」的最后防线。显式固定窗口仍可用
`AGY_ACP_PROMPT_TIMEOUT_MS`（或调用方 `timeoutMs`）指定，此时不启用看门狗。任何超时都会发
`session/cancel`。§8 的 A 决策（resident-only、no per-run、不创建 app 自定义模型行）**不变**。

### 9.1 显式 `authenticate({methodId: "gateway"})`

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| discovery | `1.5.26 initialize` 的 `authMethods` 仍只有 `oauth-personal`/`oauth-business`/`gemini-api-key`/`agent-platform`，**不含 `gateway`** | `/tmp/agy-contract-probe/neg.mjs`（spawn `agy acp`，真实 1.5.26） | measured |
| 显式调用 | `authenticate {"methodId":"gateway"}` 可成功；客户端必须自己调用，不能从 `authMethods` 发现 | `/tmp/agy-contract-probe/probe.mjs` | measured |
| 开关 | 需要 `AGY_ACP_ENABLE_GATEWAY_AUTH=1`；缺失时返回 `-32602 Unsupported auth method: "gateway"` | `/tmp/agy-contract-probe/neg.mjs` | measured |
| 参数来源 | child env `AGY_LLM_GATEWAY_URL` / `AGY_LLM_GATEWAY_API_KEY` / `AGY_LLM_GATEWAY_WIRE_PROTOCOL`；request 也可带 `_meta.gateway.baseUrl` + `headers` | `probe.mjs`（env 臂） | measured（env）/ measured（`_meta.gateway`，前序会话） |
| wire protocol | 必须 `openai`；`genai` 在 LiteLLM 网关上 400 | 前序 2026-12-08 会话 | measured |
| secret 边界 | 产品实现只走 child env：secret 不得进入 argv、ACP request body、日志或 session 行 | 契约要求（非 native 读数） | required |

### 9.2 service-specific 模型目录与 `session/set_model`

- gateway `authenticate` 成功后，`session/new` 的 `models.availableModels` 不再只有内置 4
  项，而是网关 `/v1/models` 的 **service-specific catalog**。本机实测 19 项，含
  `v4.1flash`；`currentModelId` 默认为 `qwen3.8-omni-flash`，因此必须显式
  `session/set_model {sessionId, modelId:"v4.1flash"}`。
- 实测：`session/set_model {modelId:"v4.1flash"}` 返回 `{}`，随后文本轮得到
  `GATEWAY_PONG`；`run_command` `pwd` 完整往返（`tool_call` → `tool_call_update` completed，
  `rawOutput.output` 含真实路径，最终答复非空）。
- **反向对照**：未 authenticate 的 plain 路由仍是内置 4 项 catalog，`set_model` 对 custom
  id 返回 `-32602 Unknown model ID`（§8）。两条路由不可互相推断：plain 路由的内置限制
  ≠ ACP 永远不能选择网关模型。

### 9.3 跨 profile `session/load` restore（native measured）

2026-12-08 在 agy 1.5.26 上实测两个方向，使用**同一 agy data root**、同一
`provider_session_id`：

| 方向 | 读数 | 档位 |
| --- | --- | --- |
| Google `oauth-personal` 创建 → gateway 加载 | `session/load` 回放 user（含 marker 7391）、assistant 文本与 `run_command` tool_call；随后 catalog 为 19 项、`set_model v4.1flash` 成功；follow-up 回答 `7391` | measured |
| gateway 创建 → Google `oauth-personal` 加载 | `session/load` 回放 user（marker 4826）、assistant 文本与 `run_command` tool_call；catalog 回到内置 4 项（`gemini-4-hydrogen-high`）；follow-up 回答 `4826` | measured |

实测会话：`5ad1a4ee-484d-4894-82d0-21097d715667`（A）与
`80e72af8-0ca0-442f-9c6a-c0f4551552f9`（B）；探针
`/tmp/agy-contract-probe/probe.mjs`，临时 HOME + 复制的 OAuth token，用户正常 agy 数据未被修改。

语义边界：

- 上述表格是 **native ACP behavior evidence**；shipping app 的 profile binding、显式认证与
  fail-closed restore 已由 `gap-agy-gateway-acp-binding` 落地。
- app 在 `session/load` 失败时保留原 `provider_session_id` 与应用历史并暴露错误，
  **不得**清 id 后静默 `session/new`（`gap-agy-gateway-acp-binding` 的契约）。
- conversation 数据在 profile 切换间不变（同一 data root），restore 不依赖网关或 Google
  凭据本身，只依赖 conversation 数据与错误的处理方式。

### 9.4 provider capability 与 resident lifecycle 的区分

| 维度 | 结论 |
| --- | --- |
| native ACP gateway auth（1.5.26 CLI） | measured；需 `AGY_ACP_ENABLE_GATEWAY_AUTH=1` + 显式 `authenticate`；catalog 为 service-specific |
| shipping app capability row | **不变**：`lifecycleModes: ["resident"]`、`defaultLifecycleMode: "resident"`、`supportsCustomModels: false` |
| resident lifecycle / 进程所有权 | **不变**：一个 resident ACP process；无 per-run；gateway auth 不是生命周期模式，也不改变进程所有权 |
| 实现状态 | named gateway profile、child-only env、显式认证、profile-bound catalog/restore 已实现；resident launch 为裸 `agy acp`（已移除 `--dangerously-skip-permissions`），模式经每轮 `session/set_mode` 生效，resident 默认 `acceptEdits`；prompt 默认由空闲看门狗（`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS`，默认 120000ms）+ 绝对上限（`AGY_ACP_PROMPT_CEILING_MS`，默认 7200000ms）看守，一个固定窗口仍可由 `AGY_ACP_PROMPT_TIMEOUT_MS` 指定 |

### 9.5 回归 pin

`server/modules/providers/tests/agy-gateway-auth-contract.test.ts` 用 fake ACP transport
（无真实凭据）钉住：`gateway` 不在 `authMethods` 却可显式 authenticate、service-specific
catalog 与 `set_model`、以及 provider capability 与 resident lifecycle 的区分；同时钉住
本文档包含上述 native 读数并明确标注 app 未实现。

`server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` 在真实 `AgyAcpConnection` 上钉住
prompt 等待规则：持续推 `session/update` 的长轮不会因空闲窗口到期而失败；沉默的轮在空闲窗口后以
`AGY_ACP_REQUEST_TIMEOUT` 失败并发 `session/cancel`；永不结束的轮由绝对上限止住；显式固定窗口优先。

运行方式：

```bash
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-gateway-auth-contract.test.ts
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts
```

## 10. 编辑锚点 / 回退机制实测（2026-12-13，agy 1.5.30 复测）

目的：回答 `agy-dsh-edit-anchor-readiness` 的 AC1——agy 是否存在可定位到 user
message 的回退/截断机制，并判断能否把 `supportsMessageEditing` 翻 true。本节的
1.5.30 复测（`gap-agy-fork-edit-contract`）把 1.5.29 的结论升级为受版本钉住的契约，
供 T2（`gap-agy-edit-first-message`）/T3（`gap-agy-edit-fork-projection`）消费。

> **版本限定。** 下面 §10 旧读数（2026-12-12，`agy 1.5.29`）只对 1.5.29 成立，
> **不再作为唯一依据**；2026-12-13 的 `agy 1.5.30` 复测（本节的读数与表格）是当前
> 契约。两版结论一致（存在 turn-boundary fork，但不存在可安全 reload 的 user-message
> 级 rewind），差异只在具体数字与新增的四个读数。
>
> **2026-12-15 追加（agy 1.5.31 布局复测）。** CLI 自更新到 1.5.31 后，
> `gap-agy-1-5-31-measured-layout-fork-acceptance` 在隔离 HOME 上重跑了真实两轮会话
> 与 private-store fork，并逐项对照私有存储布局：`transcript_full`/`transcript` 的行
> key 集（`step_index/source/type/status/created_at/content/model/input_tokens/
> cache_read_tokens/output_tokens`，`thinking`/`tool_calls` 仅存在时出现）、`steps`
> 的 11 列、`parent_references`/`gen_metadata` 的 `idx,data`、chunks 的
> `%08d.jsonl` 命名与拼接一致、`conversation_summaries` 的 21 列、`conversations_fts`
> 的 15 列与 `search_schema_version=3`——均与 1.5.30 契约一致。版本门因此由单个
> `'1.5.30'` 改为显式实测集 `SUPPORTED_AGY_VERSIONS = ['1.5.30','1.5.31']`；未实测
> 构建（1.5.29、合成 9.9.9）仍被拒。上面 1.5.30 的读数与日期标注保留为历史记录。

环境与路由：真实 `agy 1.5.30`（`agy --version` → `1.5.30`）。真实轮次走本机已配置
的 gateway profile（`--profiles-file ~/.config/cloudpit/agy.settings.json` 解析出
`tokyo-alpha` = `http://127.0.0.1:26510`，`AGY_ACP_ENABLE_GATEWAY_AUTH=1`、
`AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`，secret 只进 child env），显式
`authenticate {methodId:"gateway"}` 后 `session/set_model {modelId:"v4.1flash"}`。所有
一次性会话都在 probe 结束后 `session/close`，child 跑在隔离 `HOME` 下；真实数据根
`conversations` 559→559、`brain` 517→517（未新增/删除任何会话）。

探针：`experiments/agy-fork-probe/probe.mjs`（new）。AC1 命令
`node experiments/agy-fork-probe/probe.mjs --expect-version 1.5.30 --json /tmp/agy-fork-contract.json`
→ `exit 0`；receipt 见本任务 Evidence。

### 10.1 `initialize` 声明了 fork（1.5.30）

`initialize` 的 `agentCapabilities.sessionCapabilities` 逐字读数：

```json
{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}}
```

`agentInfo.version` = `1.5.30`。1.5.29 起 `session/fork` 会把 step-keyed
`messageId` 附在 `agent_message_chunk` / `agent_thought_chunk` 上，并在
`session/fork` 中消费 `_meta.jetbrains.air.fork`（`messageId`）；1.5.30 复测与
1.5.29 逐字一致（`fork` 仍是空对象 capability，只有嵌套 `_meta` 生效）。

### 10.2 实时帧的 messageId 与 app anchor 映射（1.5.30）

三轮真实 prompt（`ALPHAONE` / `BETATWO` / `GAMMATHREE`）的逐字帧：

```json
{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ALPHAONE"},"messageId":"step-1"}
{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"BETATWO"},"messageId":"step-3"}
{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"GAMMATHREE"},"messageId":"step-5"}
```

`messageId` 在 update 顶层，不是 `_meta`；编号是 provider step index。它不是 user
行上的 id：app 的 user 行归一化 id 是 `agy-user-<stepIndex>`（`agy-transcript-normalize.ts:112,128`），
实时 user 帧不带 `messageId`。第 k 轮 user 的 step 是 `2*(k-1)`，assistant 是
`2*(k-1)+1`，因此 app anchor 到 provider step 的映射是：

| app user turn | app anchor | provider user step | provider assistant step |
| --- | --- | --- | --- |
| 1 | `agy-user-0` | `step-0` | `step-1` |
| 2 | `agy-user-2` | `step-2` | `step-3` |
| 3 | `agy-user-4` | `step-4` | `step-5` |

即编辑第 k 轮要 fork 在第 k-1 轮的 user step `step-2*(k-2)`（第 1 轮没有上一轮，
走空绑定路径）。

### 10.3 `session/fork` 的形状与截断读数（1.5.30）

`session/fork` 成功返回 `{sessionId, models, modes, configOptions}`（与
`session/new` 同形状）。嵌套 `_meta` 是唯一被消费的形状；扁平写法被忽略（不报错、
也不截断）。基线是 3 轮 = 6 个 step（`USER_INPUT`/`PLANNER_RESPONSE` 交替，step
`0..5`）：

| 请求 | 读数（fork 后纯 `.db` 步数） | 档位 |
| --- | --- | --- |
| `session/fork {sessionId, cwd}`（无 `_meta`） | 新 sessionId；steps=6（完整复制，**未**截断） | measured |
| `_meta: {"jetbrains.air.fork": {messageId:"step-1"}}`（扁平） | 新 sessionId；steps=6（**未**截断） | measured |
| `_meta: {jetbrains:{air:{fork:{messageId:"step-1"}}}}`（第 1 轮 assistant） | 新 sessionId；steps=2（只保留第 1 轮） | measured |
| 同上 `messageId:"step-2"`（第 2 轮 user，= 编辑第 3 轮时的上一轮） | 新 sessionId；steps=4（保留第 1-2 轮，**丢弃被编辑的第 3 轮**） | measured |
| 同上 `messageId:"step-4"`（第 3 轮 user，= 被编辑轮，正对照） | 新 sessionId；steps=6（"turn containing that message" = 第 3 轮，**整轮保留**） | measured |
| 同上 `messageId:"step-0"`（第 1 轮 user） | 新 sessionId；steps=2（保留第 1 轮，**不是**空会话） | measured |
| 同上 `messageId:"step-999"` | `-32602` `Failed to fork session …: invalid_argument: conversation … has no step 999 to fork at` | measured |
| 同上 `messageId:"abc"` | `-32602` `fork point message "abc" is not a message of this agent` | measured |
| `session/new {cwd, mcpServers:[]}`（对照） | 新 sessionId；steps=0（空会话） | measured |

截断语义：**fork 保留"包含该 step 的整轮"及其之前的所有轮**，丢弃之后的轮。因此
"传上一轮 user step" 得到"保留到上一轮"（编辑第 3 轮 → 传 `step-2` → 只留第 1-2
轮），"传被编辑轮 user step" 得到"保留被编辑轮"（传 `step-4` → 留全 3 轮）。

### 10.4 第一条消息：必须走 `session/new`，不能 fork

`session/new` 开出的会话是 **0 step 的空会话**；`session/fork step-0` 保留第 1 轮
（2 steps）。因此编辑第一条消息**必须**走空绑定（`session/new` 或 T2 的
`detachForEdit` → 下一次 run 无绑定走 `session/new`），fork 无法产生空会话，不能
用来实现首条编辑。

### 10.5 fork 出的 transcript 起始 step 与前缀缺失形状（1.5.30）

- **起始 `step_index`**：子 `transcript_full.jsonl` 从"保留前缀的 step 数"开始（即
  父会话的最后一步 + 1）。fork at `step-1` → 从 2 开始；fork at `step-2` → 从 4；
  fork at `step-4` → 从 6；flat/无 `_meta` 完整复制 → 从 6。
- **step 编号全局单调连续**：fork 后在新会话上继续 prompt，新轮的 step 编号紧接着
  保留前缀（`retainedCount, retainedCount+1, …`），**不重启为 0**，也不与保留前缀
  冲突。三臂实测 `globallyMonotonic=true`。
- **父前缀缺失形状**：保留前缀（`step <= forkStep`）只存在于子会话的 per-conversation
  `.db` 里，子 `transcript_full.jsonl` 只含 `step > forkStep` 的**后缀**。fork at
  `step-1` → 缺失 `[0,1]`；fork at `step-2` → 缺失 `[0,1,2,3]`；flat/无 `_meta`
  完整复制 → 缺失 `[0..5]`。

对 T3 的含义：投影可以**单次遍历**把"父 transcript 中 `step_index <= forkStep` 的
原始行" + "子 transcript 全部行"喂进同一个 reader，因为编号连续、无需 offset 重映射；
但仍须断言 step 唯一且单调，否则 fail closed（不能把半截历史当完整历史）。

### 10.6 为什么它仍不能作为 app 的 edit anchor 翻 true（1.5.30 不变）

1. **fork point 不是 app 的 anchor。** 可用的 id 是 provider step（`step-N`），由实时
   assistant chunk 发出；app 持久化的 user 行没有这个字段。把
   `agy-user-<stepIndex>` 映射到"上一轮 user step"（§10.2 的表格）在原理上可行，
   但需要新增 `resolveEditAnchor`/`rewindSession` 和写入 `transcriptAnchorId`，这不是
   当前接线。
2. **fork 出来的 transcript 读面缺前缀。** §10.5：子 `transcript_full.jsonl` 只含
   fork 之后的后缀，保留前缀只在子 `.db` 里。app 的 history 读的是
   `transcript_full.jsonl`，且 M1 明确**从不读取** per-conversation SQLite
   （`agy-session-synchronizer.provider.ts` 的边界声明）。因此 fork 后直接 reload，
   被保留的前缀会消失，`fetchHistory` 只剩新轮——必须由 T3 的投影补上。
3. **补写前缀是越过读面边界的私有格式写入。** 1.5.29 实测可以先把旧 transcript 的
   `step_index < edited` 行写进新 session 的 `transcript_full.jsonl`，再让新轮追加；
   但这要求 app 写 agy 的私有日志目录，并把 `step-N` 编号当作契约；它既未证明可跨
   版本安全，也与 M1 的"只读 `transcript_full.jsonl`、从不打开 SQLite/私有结构"
   边界冲突。T3 的投影**只读**，不写私有日志。
4. **没有 app facet。** `AgySessionsProvider` 没有 `resolveEditAnchor`/`rewindSession`，
   `AgyProvider` 没有 `fork` facet；`providerRewindsForEdit` 为 false，
   `chat.edit-send` 会回 `EDIT_NOT_SUPPORTED`。

结论（1.5.30）：agy 存在 **turn-boundary fork**，但在 1.5.29 当时的现有 app 读面下
**没有可安全 reload 的用户消息级 rewind**。该历史结论随后被分两阶段推翻：Phase 1
（`gap-agy-edit-first-message`）把首条 message 的编辑落成空绑定路径，
`supportsMessageEditing` 对首条翻 **true**；Phase 2（`gap-agy-edit-fork-projection`，
见 §10.9）补齐 fork facet + read-side 前缀投影，把编辑泛化到任意 user 行。最小安全
切片正是本节列的三件事：app anchor/fork facet、受版本钉住的 transcript projection
判据、真实 reload（保留前缀仍在、被编辑行及其后消失）——并且**不**补写 agy 私有日志，
投影只读父 transcript + 子 transcript。

### 10.7 T2/T3 要消费的 fork 序列（1.5.30）

1. **版本门**：只有 `initialize.agentCapabilities.sessionCapabilities.fork` 存在时才
   允许非空 fork 路径；缺失时 `resolveEditAnchor` 返回不支持，UI 保持 as-new。
2. **fork 请求**（短生命周期进程，profile/model/secret 只进 child env，cwd 用
   session 的 project path）：
   ```json
   {"sessionId":"<oldProviderId>","cwd":"<projectPath>",
    "_meta":{"jetbrains":{"air":{"fork":{"messageId":"step-<prevUserStep>"}}}}}
   ```
   返回**新的** `sessionId`（`models.currentModelId` 继承父会话的 `v4.1flash`，
   `modes.currentModeId` = `default`）。
3. **随后 `session/close` 并结束进程**；新 `sessionId` 写进 binding，旧 id 进
   `superseded_provider_sessions`（T3 的 `replaceBinding` 同事务）。
4. **投影**：父 transcript 中 `step_index <= forkStep` 的原始行 + 子 transcript 全部
   行，**单 pass** 喂进 reader（§10.5：编号连续）；usage 前缀一起累计；step 非单调
   或父文件缺失 fail closed。
5. **首条**：没有上一轮 user step，走空绑定（§10.4 的 `session/new` 路径），`resumeThroughId`
   为 `null`。
6. **model / effort / service profile 继承**：fork 与 `session/new` 在同一个 child
   进程（同一个 launch profile env）下运行，service profile 是进程级（不在 fork
   参数里）；`configOptions` 实测只有 `model` / `mode` 两项，**1.5.30 不广告 effort
   配置项**，不要伪造 effort 读数（gateway 路线的档位由 model id 承载）。

### 10.8 负控制（1.5.30）

- **扁平 `_meta` 与缺 `_meta` 都记录为"完整复制/未截断"**：两臂都是 6 steps，与嵌套
  `step-1`（2 steps）、`step-2`（4 steps）逐项对比；扁平写法被静默忽略，既不报错也
  不截断。
- **未知 step**：`step-999` → `-32602` `Failed to fork session …: invalid_argument:
  conversation … has no step 999 to fork at`（完整文本）；畸形 `abc` → `-32602`
  `fork point message "abc" is not a message of this agent`。
- **清理**：8 个探针会话全部 `session/close`，进程组空（`processGroupEmpty=true`，
  未升级 SIGKILL）；真实数据根 `conversations` 559→559、`brain` 517→517，未向真实
  `~/.gemini/antigravity-cli` 写入新会话。
- **capability↔facet 闸门（不变）**：`provider-capability-truth-drift.test.ts` 断言任何
  `supportsMessageEditing:true` 的 provider 必须有 `resolveEditAnchor`，且没有
  `rewindSession` 时必须是被实测的 resume-anchor consumer（当前只有 Claude）。
  agy 由 Phase 2 同时提供 `resolveEditAnchor` 与 `rewindSession`，闸门继续成立。

### 10.9 Phase 2 实现结论（2026-12-13）

`gap-agy-edit-fork-projection` 按 §10.7 的序列落地，**仍保持
`supportsSessionForking:false`**（用户可见的分支按钮是另一个面）：

1. **anchor 映射**：`AgySessionsProvider.resolveEditAnchor` 对任意 `agy-user-<step>`
   找到前一条 typed prompt，返回 `step-<prevUserStep>`；首条返回
   `resumeThroughId:null`（空绑定，不 fork）。入站 `SYSTEM_MESSAGE` 行不是 anchor。
2. **版本门**：非首条 anchor 先探测 `initialize.agentCapabilities.sessionCapabilities.fork`；
   缺失/探测失败时整个答案返回 `null`，gateway 报 `EDIT_NOT_SUPPORTED` 且不启动 run、
   不发 `session/fork`。探测结果按 service 实例缓存（是安装版本的属性，不是每会话查询）。
3. **fork**：`agy-edit-fork.service.ts` 用 session 的 service profile 启动短生命周期
   `agy acp`（gateway/oauth 认证、URL/secret 只进 child env、cwd = project path），
   `session/fork {sessionId, cwd, _meta:{jetbrains:{air:{fork:{messageId}}}}}`
   返回新 id 后 `session/close` 并结束进程。model 由 fork 继承父会话（不重设）；1.5.30
   不广告 effort 配置项，不伪造 effort 读数。
4. **原子换绑**：`sessionBindingService.replaceBinding({…, forkSource})` 在同一事务里
   把旧 provider id 记入 `superseded_provider_sessions`、写
   `session_edit_fork_sources(session_id, parent_provider_session_id, parent_jsonl_path,
   fork_message_id)`、移动 binding。fork 的 `-32602`/超时/profile/auth 失败都在任何
   绑定变更之前抛出，旧 binding 原样保留。
5. **投影**：`readAgySessionTranscript` 在传入 prefix source 时，把父 transcript 中
   "包含 fork 点的整轮"（对 user-step fork 即 `step_index <= forkStep+1`）的原始行与
   子 transcript 全部行喂进**同一个** reader pass（turn/block 游标与 usage 聚合共用一次
   遍历）；usage 因此含父前缀。子 transcript 从 0 重新编号时按 `prefixMax+1` 重映射并
   断言唯一；父文件缺失、fork 点不在父文件、或 step 非严格单调整体 fail closed
   （可读 `AppError`，`fetchHistory` 向上抛而不是只显示新轮）。子 transcript 尚未产生
   （fork 后、替换轮之前）时按"仅前缀"渲染。
6. **一次 fork 上限**：本实现是**单层**投影；已 fork 的会话对非首条 anchor 返回
   `null`（unsupported），避免第二次 fork 静默丢掉更早的前缀。重复 `chat.edit-send`
   因此不会产生第二次 `session/fork`。
7. **读取边界不变**：投影只读父/子 `transcript_full.jsonl`，不打开 per-conversation
   SQLite，也不写 agy 私有日志。

判据：`agy-edit-fork.test.ts`（fork/版本门/失败不换绑/迁移幂等）、
`agy-transcript-projection.test.ts`（单 pass 投影、跨边界 turn/block/tool 配对、usage
前缀、父缺失/重叠 fail closed）、`chat-edit-send.test.ts`（truncation→fork→新 id 上发
prompt；fork 失败无 prompt；无 fork 能力 EDIT_NOT_SUPPORTED）。

