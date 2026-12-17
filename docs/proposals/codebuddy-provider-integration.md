# codebuddy 集成调查与方案 — 只读实测（2026-12-10）

状态：**调查、已落地读数与后续提案**。初稿未改动仓库代码；§11 记录随后已落地的契约与真实 App 读数，§11.7 补记 2026-12-12 的跨会话消息原语实验。本文按 `docs/coding-agent-integration-guide.md` 的十步路径组织，
结构对齐 `docs/proposals/agy-provider-integration.md`。每条结论标注三档：

- **measured**：在本机真实 `codebuddy` 上执行过，读数逐字记录，附来源命令与探针日志路径；
- **inferred**：由 measured 帧的字段语义推出，未单独验证；
- **not-evaluated**：没有可信读数。后续任务不得把它当成已支持。

> [!IMPORTANT]
> 本文分两部分：**§1–§6 是检查结果**（只写读数），**§7–§9 是集成方案**（提案，未落地）。
> 方案里的每一个能力声明都能回指到前面某条 measured，或者被显式标成 not-evaluated。

探针与原始输出全部在
`/home/yale/.gemini/antigravity-cli/brain/e5a8918f-0a5c-4610-8c4f-fd154afd7338/scratch/`
（下称 `scratch/`），脚本为 `probe7.py`、`probe9.py`、`probe10.py`、`probe11.py`、`probe12.py`、`probe13.py`，
以及本轮新增的 `probe14.py`（reject 后下一轮 + `set_mode`）、`probe15.py`（真实图片轮）、
`probe16.py`（帧序与 `user_message_chunk` 出现位置）、`probe17.py`（`-p` 的信号中断与 `--resume-create-missing`）、
`probe18.py`（`usageByCategory` 全量）、`probe19.py`（`--allowedTools` 是否确定性，5/5 + 2/2 + 2/2），日志为同名 `.log`。
**调查开始前**，仓库内 `grep -rIl codebuddy docs server src scripts` **无任何匹配**——
codebuddy 在本项目里零存在；本次调查只新增本文这一个文件，未动任何源代码。

---

## 1. 安装与身份（measured）

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 可执行文件 | `/home/yale/.nvm/versions/node/v24.21.0/bin/codebuddy` | `which codebuddy` | measured |
| CLI 版本 | `2.190.0` | `codebuddy --version` | measured |
| npm 包 | `@tencent-ai/codebuddy-code` v`2.190.0`，描述 “Use CodeBuddy, Tencent's AI assistant, right from your terminal” | `npm view @tencent-ai/codebuddy-code version description` | measured |
| 包 exports | `.`, `./testing`, `./server`, `./src/node/multitask`, `./node/*` | 同上 `exports` 字段 | measured |
| 数据根 | `~/.codebuddy/`，含 `projects/`、`sessions/`、`shell-snapshots/`、`history.jsonl`、`settings.json`、`plugins/`、`file-history/`、`local_storage/`、`logs/`、`traces/`、`channels/`、`diagnostics/`、`app/` | `ls -la ~/.codebuddy` | measured |
| 用户设置 | `{"trustedDirectories": ["/data/home/yale/work/claudecodeui/**"]}` | `cat ~/.codebuddy/settings.json` | measured |
| 血缘 | Claude Code 形态的 fork：目录布局、`settings.json`、`projects/<slug>/<sessionId>.jsonl`、`history.jsonl` 与 `~/.claude/` 一一对应 | `ls -la ~/.claude ~/.codebuddy` 对比 | inferred（布局同构，未见上游声明） |
| 活进程注册表 | `~/.codebuddy/sessions/<pid>.json` = `{pid, lastHeartbeat, sessionId, cwd, startedAt, kind:"interactive", processIdentity:{procStart, procStartTicks}, url:"http://127.0.0.1:32371", endpoint, mode:"local", version, os, arch, hostname, updatedAt}` | `cat ~/.codebuddy/sessions/*.json` | measured |

最后一行值得单独记一笔：CLI 在**运行中**会把 `url: http://127.0.0.1:<port>` 写进注册表，即存在第二个控制面
（本地 HTTP）。**未探测**，本方案也不依赖它；只记录为后续可能的 not-evaluated 入口。

### 1.1 登录与凭据（measured，`IProviderAuth` 需要的面）

| 项目 | 读数 | 来源 | 档位 |
| --- | --- | --- | --- |
| 凭据文件 | `~/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info` | `find ~/.local/share/CodeBuddyExtension -type f` | measured |
| 该路径确属 CLI | bundle 内 `productCredentials:{action:FILE_ACTION_ASK,paths:[…,"~/.local/share/CodeBuddyExtension/Data/Public/auth/"]}`；另两个平台为 macOS `~/Library/Application Support/…`、Windows `~/AppData/Local/…` | `grep -o 'productCredentials:{…}' dist/codebuddy.js` | measured |
| 文件形状 | `{account:{uid,nickname,uin,type,lastLogin,phoneNumber,idp,sso:{domain},…}, auth:{accessToken,refreshToken,tokenType:"Bearer",sessionState,domain:"www.codebuddy.cn",expiresAt,refreshExpiresAt,lastRefreshTime}, accounts:[…]}` | 逐字读键名（未引用 token 值） | measured |
| 有效性判据 | `auth.accessToken` 非空且 `auth.expiresAt` 在未来；本次读数 `expiresAt`=2027-01-07、`refreshExpiresAt`=2027-01-09 | 同上 | measured |
| 未登录时 ACP | `initialize` 照常成功并**仍声明 `loadSession:true`**；`session/new`/`session/load`/`session/resume` 一律回 `{"code":-32000,"message":"Authentication required","data":{"category":"auth"}}` | `HOME=/tmp/cbhome-auth python3 acp.py` | measured |
| 未登录时 headless | **`exit 0`**、stdout 为空、stderr 一行 `Authentication required. Please use /login command to sign in to your account` | 同 HOME 下 `-p 'hi' --output-format text/json` | measured |
| 因果验证 | 把该凭据文件复制进隔离 HOME 的同一路径后，未登录状态立刻变成可对话（`result:"AUTH-COPY-OK"`）；副本随后已删除 | `/tmp/cbhome-auth/c.json` | measured |

三条后果：

1. `IProviderAuth.getStatus()` **不必启动 CLI**：读上述文件即可判 `installed` / `authenticated` / `method`（`"oauth"`）/
   `email`（用 `account.nickname`）。这与 agy 读 `~/.gemini/antigravity-cli/antigravity-oauth-token` 同形。
2. **握手会撒谎**：未登录时 `initialize` 仍回 `loadSession:true`。所以 §8 的 fake 必须能复现“`initialize` 成功、
   后续方法 `-32000`”，否则测试会在未登录时把 codebuddy 判成可用。
3. **per-run 无法用退出码发现未登录**（`exit 0`）。若保留 per-run，未登录必须在启动前由文件判定，不能等进程返回。

子命令面（`codebuddy --help`，measured）与本方案相关的部分：`-p/--print`、`--output-format {text,json,stream-json}`、
`--input-format {text,stream-json}`、`-r/--resume [sessionId]`、`-c/--continue`、`--fork-session`、
`--session-id <uuid>`、`--resume-create-missing`、`--model`、`--effort {minimal,low,medium,high,xhigh,max}`、
`--permission-mode`、`--permission-mode-before-plan`、`--subagent-permission-mode`、
`--allowedTools` / `--disallowedTools`、`--tools`、`-y/--dangerously-skip-permissions`、
`--mcp-config` / `--strict-mcp-config`、`--acp`、`--acp-transport {stdio,streamable-http}`、`--serve`、
`--auth {password,none}`（仅 `--serve`）、`--port` / `--host` / `--base-path`、`--sandbox [url]`、
`--max-turns`、`--settings`、`--no-session-persistence`。
**没有 `auth` 子命令**：`codebuddy auth --help` 直接打印全局帮助（measured）；登录只能在交互式 TUI 里 `/login`。
子命令只有 `mcp`、`doctor`、`update` 等极少几个。

---

## 2. ACP 传输（`codebuddy --acp`，NDJSON over stdio）

### 2.1 `initialize`

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,
 "clientCapabilities":{"fs":{"readTextFile":true,"writeTextFile":true},"terminal":true}}}
```

result（`scratch/cap.json` 的 `init` 键，逐字）：

```json
{"protocolVersion":1,
 "agentCapabilities":{"promptCapabilities":{"image":true,"embeddedContext":true},
  "mcpCapabilities":{"http":true,"sse":true},"loadSession":true,"delegateToolsSupport":true,
  "mainAgentSupport":false,"multitaskSupport":true,"toolModeSupport":false,
  "codeModeSupport":false,"metaPromptSupport":true},
 "authMethods":[{"id":"iOA","name":"Login with iOA","description":null},
  {"id":"external","name":"Login with Google/Github","description":null},
  {"id":"internal","name":"Login with WeChat","description":null},
  {"id":"selfhosted","name":"Login with Enterprise Domain","description":null}]}
```

三档已齐：`promptCapabilities.image:true` 是握手声明；§2.2 的每模型 `_meta.supportsImages` **17/17 全为 `true`**；
并且**真实图片轮已跑通**（下一段）。所以 §6 把 `supportsImages` 从 `false` 改为 **`true`**。
`loadSession:true` 有 §2.7 的实测支撑。
`authMethods` 四个 id 说明登录是**产品内网/微信/企业域名**四选一，与 agy 的 Google gateway 完全不同。
**该握手在未登录时也照常返回 `loadSession:true`**（§1.1），所以握手不能当可用性证据。

**图片投递已跑通（`probe15.log`，measured）**：把一张 40×40 纯红 PNG（sha1 `558de2fcd2fd`，104 B）以
`{type:"image", mimeType:"image/png", data:<base64>}` 作为 `session/prompt` 的一个 content block 发出去：

- **仅图片、不带任何文字** → `stopReason:"end_turn"`、`outcome:"SUCCESS"`，模型自己回：
  `图片内容是一个 40×40 的纯红色方块，没有其他文字或界面内容。`
- **图片 + 问颜色** → 逐字回 `Red`。

两个臂都能证明图片内容**真的进了模型**（不是被静默丢弃、也不是只看文件名）。附带两条：
**codebuddy 会先发一次 `session/request_permission`（`codebuddy.ai/toolName:"ViewImage"`）
再读图**——即看图本身就是一个可被拒的工具调用；在 `probe16` 里我 reject 了 `ViewImage`，
那一轮 `cancelled`、正文为空。所以图片路径既依赖 §6 的权限通道，也会占用一次权限交互。

### 2.2 `session/new`

request：`{"sessionId": …, "cwd": …, "mcpServers": []}`；result 键（逐字）
**`['sessionId','models','modes','configOptions','multitaskOn']`**，`multitaskOn: false`（measured）。

- `models.availableModels` 17 项，`currentModelId: "hy4std"`（名称 “Hy4”）：
  `hy4std, hy4flash-free, hy4flash, minimax-m4, deepseek-v4.1-flash, glm-5.4, glm-5.3, glm-5.3-flash,
  glm-5.2, space-bunny, minimax-m3.1-flash, kimi-k3.1-pro, kimi-k3-1, kimi-k2.8-preview, deepseek-v4-pro,
  step-5, mimo-v2.6-pro`
- 每项带 `_meta:{supportsImages,supportsReasoning,maxInputTokens,credits,effortOptions[]}`（`/tmp/cbsid/acp5.py`）：
  `supportsImages` 与 `supportsReasoning` **17/17 全 `true`**；`maxInputTokens` 为 `960000`（三个 `hy4*`）或
  `1000000`（其余 14 项）；`effortOptions` 是**每模型不同的词表**，17 个模型共 5 种组合（括号内为个数）：
  `[high]`×3（`hy4std`/`hy4flash-free`/`hy4flash`）、
  `[low,high,max]`×6（`deepseek-v4.1-flash`/`glm-5.4`/`glm-5.3`/`glm-5.3-flash`/`kimi-k3.1-pro`/`kimi-k2.8-preview`）、
  `[low,medium,high,xhigh]`×4（`glm-5.2`/`kimi-k3-1`/`deepseek-v4-pro`/`mimo-v2.6-pro`）、
  `[low,medium,high]`×1（`step-5`）、`[low,medium,high,xhigh,max]`×3（`minimax-m4`/`space-bunny`/`minimax-m3.1-flash`）。
- **`session/new` 忽略客户端传入的 `sessionId`**：请求带 `{"sessionId":"cb-acp-fixed-1"}` 时，result 仍回自己的
  `01a25e4d-…`（`/tmp/cbsid/acp3.py`）。即 resident 的 native id **只能由 agent 决定**；而 headless 可以用
  `--session-id <id>` 指定（§3.1）。这是 resident 与 per-run 的又一条不对称。
- `modes.availableModes` 7 项（`currentModeId: "default"`）：
  `default`(Always Ask) / `acceptEdits` / `plan` / `auto` / `dontAsk` / `bypassPermissions` / `fullAccess`
- **`session/set_mode` 存在，而且会校验**（`probe16.log`，measured）：
  `{sessionId, modeId:"plan"}` → `result:{}` **加一帧 `current_mode_update{currentModeId:"plan"}`**；
  参数名写成 `mode` 会 `-32602 Invalid params`（`data.modeId._errors:["Invalid input: expected string, received undefined"]`）；
  非法值 `no-such-mode` → `-32603 Internal error`、`data.details:"Invalid mode: no-such-mode"`，**当前值不变**。
  这与 `set_model` 的“任意 id 都回显成功”正好相反：**mode 走白名单校验，model 不走**。
  因此 `session/set_mode` 可以当权威入口，`set_config_option mode` 当兼容入口，两者都触发 `config_option_update`。
- `configOptions` 5 项：`mode`(select)、`model`(select)、`thought_level`(select, `['high','enabled']`，当前 `enabled`)、
  `sandbox`(select, `['true','false']`，当前 `false`)、`multitask`(boolean, category `_codebuddy.ai/multitask`)。

一个必须记录的**不对等**：CLI 的 `--permission-mode {acceptEdits,bypassPermissions,default,plan,dontAsk,auto}` 只有 6 值，
**没有 `fullAccess`**；ACP 的 `configOptions[mode].options` 有 7 值。也就是说 `fullAccess`（描述逐字为
“Skips ALL permission checks including dangerous commands for all agents”）只能经 ACP 设置，
在 headless 命令行上无法表达。适配器若只映射 CLI 六值，会永远放开不了 fullAccess；若只映射 ACP 七值，
per-run 路径会拿不到它。两条路必须各自建映射表。

**模型目录是 codebuddy 自己的，不是 Gemini 兼容目录。** 这直接决定 §7 的 “新 agent 而非新 model endpoint”。

### 2.3 `session/prompt`

result：`{stopReason: "end_turn"|"cancelled", userMessageId, _meta:{timestamp, codebuddy.ai/requestId,
codebuddy.ai/conversationRequestId, codebuddy.ai/traceId, codebuddy.ai/finishReason, traceparent, baggage,
codebuddy.ai/outcome}}`（measured，`scratch/cap.json` → `prompt`）。

`stopReason` 的 three-way 语义是实测出来的，也是适配器最容易写错的地方：

| 场景 | `stopReason` | `_meta` 附加 | 来源 |
| --- | --- | --- | --- |
| 正常结束 | `end_turn`，`finishReason:"stop"`，`outcome:"SUCCESS"` | — | `cap.json` `prompt` |
| 用户 reject 权限 | `cancelled`，`finishReason:"tool_calls"`，`outcome:"PERMISSION_DENIED"`，`errorMessage:"Permission denied for tool(s): unknown"` | 有 | `probe12.log` T4 |
| `session/cancel` | `cancelled`，`outcome` 缺省 | — | `probe12.log` T2b |
| **上一轮 reject 之后的下一轮** | `cancelled`，`outcome:"CANCELLED"`——**模型其实正常答完了**（文本完整） | — | `probe14.log` T2_next / `probe16.log` T3_next |

也就是说 **`cancelled` 不是 “被取消” 的同义词**：拒绝权限同样返回 `cancelled`。适配器必须用
`_meta["codebuddy.ai/outcome"]`（`PERMISSION_DENIED` / `SUCCESS`）区分，不能只看 `stopReason`。
注意 `errorMessage` 里的工具名是字面量 `unknown`，所以它**不能**用来定位是哪个工具被拒——这是产品侧的缺陷读数，非我方缺陷。

还有第三种 `cancelled`，最容易写错：**一次 reject 会“渗”到下一轮**。两轮独立测量（`probe14` / `probe16`）都是
同形：T2 被 reject → `cancelled`/`PERMISSION_DENIED`；紧接着 T3 问一句纯文本问题 → 模型**正常作答**
（`'NEXT-TURN'` / `'T3_next'`），但 `stopReason` 仍是 `cancelled`、`outcome` 是 **`CANCELLED`**；到 T4 才回到
`end_turn`/`SUCCESS`。所以适配器不能把 `cancelled` 直接渲染成“本轮失败/被取消”——否则**一次 reject 会让下一轮
正常回复在 UI 上显示为失败**。判据是 `_meta["codebuddy.ai/outcome"]`：`SUCCESS` 与 `CANCELLED` 都可能有正文，
只有 `PERMISSION_DENIED` 才是真的被拦。进程在三种 `cancelled` 下都 `alive:True`。

### 2.4 `session/update`（agent → client 通知）

实测 10 种 `sessionUpdate` 值（`probe16.frames.jsonl` 103 帧全量分类：`session_info_update` 55、
`agent_thought_chunk` 24、`tool_call_update` 5、`tool_call` 4、`agent_message_chunk` 4、`config_option_update` 3、
`available_commands_update` 3、`usage_update` 2、`current_mode_update` 2、`user_message_chunk` 1）。
前 8 种在早期两个 live 样本里就已齐（`scratch/cap.json` 单轮 37 帧 / `scratch/cap2.json` 183 帧）：
`session_info_update` 19/58、`agent_thought_chunk` 6/87、`tool_call_update` 4/16、`tool_call` 2/10、
`agent_message_chunk` 2/4、`available_commands_update` 2/4、`config_option_update` 1/2、`usage_update` 1/2。
第 9 种 `user_message_chunk` 主要来自 `session/load` 的历史回放；第 10 种 `current_mode_update` 只在
`session/set_mode` 之后出现（§2.2）。

**纠正**：此前写的 “`user_message_chunk` 只在 `session/load` 回放里出现、live 轮次从不发” 不成立。
`probe16` 的一次纯文本 live 轮次里它就出现过，形态是
`{messageId, content:{type:"text",text:"Reply with only the word PLAIN"}, _meta:{"codebuddy.ai":{mode:"history",offset:0}}}`，
而且**落在 `historyReplay:"start"` … `historyReplay:"end"` 之间**。`probe18` 用同形态问法连跑三轮又完全没出现。
所以准确说法是：**live 轮次可能在开头重放用户消息（把刚收到的输入当 history 回放一遍），且一定被
`historyReplay` 括号包住；它出现与否不稳定**。适配器因此不能按“只在 load 时才有”来过滤，只能按
`historyReplay` 边界与 `_meta["codebuddy.ai"].mode=="history"` 来去重——否则同一句用户输入会被画两遍。

> [!IMPORTANT]
> 线上信封是 `{"method":"session/update","params":{"sessionId":…,"update":{"sessionUpdate":…}}}`——
> `sessionUpdate` 在 **`params.update` 之下**，不是顶层。两个探针的保存方式**不同**（逐字校对过）：
> `cap.json` 存的是完整信封（`updates[i]` 的键是 `['sessionId','update','_meta']`，`cap.py:55` 存 `f['params']`），
> 而 `cap2.json` 存的是已解包的 update（键就是 `['sessionUpdate','configOptions',…]`，`cap2.py:63` 存 `f['params']['update']`）。
> 做 fixture 时 **`cap2.json` 必须包回 `params.update`，`cap.json` 不必**；引用 `cap.json` 时若当它是裸 update 反而会错。

> [!IMPORTANT]
> **`tool_call` 会为同一个 `toolCallId` 发两次**（`cap2.json` 逐对验证）：先 `{kind:"other", title:"Bash", input:{}}`，
> 再 `{kind:"execute", title:"`echo shell-$((2*21))`", input:null}`。实测 `kind` 值有 `other` / `read` / `edit` / `execute`。
> 也就是说 **“`kind` 恒为 other” 是错的**：首帧是预告，第二帧才带真实种类与标题。只读首帧的适配器会丢掉
> 工具种类，并把标题写成光秃的 `Bash`/`Read`/`Write`。

| `sessionUpdate` | 关键字段（逐字） | 备注 |
| --- | --- | --- |
| `agent_message_chunk` | `{content:{type:"text",text:"D"}, messageId:"01a25e30-…"}` | `messageId` 可用于聚合同一段回复 |
| `agent_thought_chunk` | 与上同形（text 为思考片） | 与 message chunk 仅靠 `sessionUpdate` 区分 |
| `tool_call` | 首帧 `{toolCallId:"chatcmpl-tool-89a2…", title:"Bash", kind:"other", status:"in_progress", input:{}, rawInput:{}, _meta:{codebuddy.ai/toolName:"Bash", …}}`；同 id 第二帧 `{kind:"execute", title:"`echo arith-$((6*7))-end`", input:null}` | **首帧 `input`/`rawInput` 为空**, `kind:"other"`；第二帧才带 `kind`（`read`/`edit`/`execute`）与真标题。**按 `toolCallId` upsert，不要按帧 append** |
| `tool_call_update` | `{toolCallId, rawInput:{command,description}, content:[{type:"content",content:{type:"text",text:"{\"command\": …}"}}]}`；完成后 `{status:"completed", rawOutput:{type:"text",text:"Exited with code 0. Final output:\n\ncap-ok\n"}}`（`Read`/`Write` 的完成帧则是 `1→FS-READ-OK-9` / `Successfully wrote to file: …`） | 参数**同时**以 `rawInput` 对象和 text part 里的 JSON **字符串**出现；中间还会出现 `content:[{type:"terminal",terminalId:"t1"}]` |
| `usage_update` | 首帧 `{used:0, size:960000, _meta:{codebuddy.ai/usageByCategory:{systemPrompt:0,conversation:0,tools:0,mcp:0,skills:0,version:1}}}`；轮末（`probe18.log`，逐字）`used:58344`、分类 `{systemPrompt:3478, conversation:6, tools:54600, mcp:221, skills:39, version:1}` | 上下文窗 960000。**分类明细可用**：`tools` 占绝大多数（54600/58344）。此前的 “被截断、不敢引用” 已被新读数填上（§10） |
| `config_option_update` | `{configOptions:[…5 项全量…]}` | 全量重发，不是增量 |
| `available_commands_update` | `{availableCommands:[{name:"background",description:"…",input:{hint:"[prompt]"}}, …]}` | 斜杠命令面，`branch`/`btw`/`clear`/`new`/`autocompact`… |
| `session_info_update` | `{…, _meta:{"codebuddy.ai/agentPhase":{phase:"…", startedAt}}}` | 19 帧里多数**无 title**；回放时才带 `title` 与 `historyReplay`（§2.7） |
| `user_message_chunk` | `{messageId, content:{type:"text",text:"reply exactly: SID-OK"}, _meta:{"codebuddy.ai":{mode:"history",offset:0}}}` | 主要在 `session/load` 回放；**live 轮次偶发**（§2.4 纠正说明）。只在 `historyReplay` 括号内出现，按此去重 |
| `current_mode_update` | `{currentModeId:"plan"}` | 仅 `session/set_mode` 之后（§2.2）；伴随一次全量 `config_option_update` |

`session_info_update` 的 `agentPhase` 序列（`scratch/cap.json`，measured）：
`idle → (null) → preparing → preparing → model_requesting → (null) → model_streaming → model_streaming →
model_done → (null) → waiting_for_permission → (null) → tool_executing → tool_executing → model_requesting →
model_streaming → model_done → idle → (null)`。

这条序列是本集成**最有用的一条**：它给出一个比 `stopReason` 更细的阶段机，`waiting_for_permission` 与
`tool_executing` 都能直接驱动 UI 状态，而不必靠推断。

### 2.5 `session/request_permission`（client 请求）

```json
{"method":"session/request_permission","params":{"sessionId":"01a25e43-…",
 "options":[{"kind":"allow_always","name":"Always Allow","optionId":"allow_always"},
            {"kind":"allow_once","name":"Allow","optionId":"allow"},
            {"kind":"reject_once","name":"Reject","optionId":"reject"}],
 "toolCall":{"toolCallId":"chatcmpl-tool-89a2…","rawInput":{"command":"echo cap-ok","description":"Print cap-ok marker"},
             "_meta":{"codebuddy.ai/toolName":"Bash"}}}}
```

**三个选项**，`optionId` 为 `allow_always` / `allow` / `reject`。这与 agy 的两值 `allow`/`deny` 不同。
若适配器照抄 agy 的 id 映射，`allow` 仍能命中，但 “总是允许” 会退化成 “本次允许”，且 `reject` 永远发不出去。
reply 形状：`{"outcome":{"outcome":"selected","optionId":"…"}}`（`probe11/12` 实测可用）。

### 2.6 `terminal/*` 与 `fs/*`：**可选委托**，不是必需能力（cap2.json 实测纠正）

`initialize.clientCapabilities` 里的 `terminal` 与 `fs` 是**委托开关**，不是前提条件：
**声明了就必须实现，不声明则由 agent 自己执行**。

| 客户端声明 | 实测行为 | 证据 |
| --- | --- | --- |
| `terminal:true` | agent 发 `terminal/create → wait_for_exit → output → release` 四连，等 client 跑完（此时不实现就真的挂住） | `cap.json` → `agent_requests`；`probe12` T1 |
| `fs:{…}` | agent 发 `fs/read_text_file` / `fs/write_text_file`，由 client 读写 | `cap2.json` → `frames` |
| **什么都不声明** | agent **自己执行工具**，结果照常回到 `tool_call_update.rawOutput` | `cap2.json` 的 `tag:"none"` 臂 |

`cap2.json` 的 `none` 臂（`clientCapabilities: {}`）把两条关键证据都给出了（逐字）：

```
Bash: rawOutput {"type":"text","text":"Stdout: arith-42-end\r\n\nStderr: (empty)\nExit Code: 0\nSignal: (none)\nWall Time: 0.1s"}
Write: rawOutput {"type":"text","text":"Successfully created and wrote to new file: /tmp/cbcap2/witness-none.txt"}
```

落盘也验证了：`/tmp/cbcap2/witness-none.txt` 内容为 `WITNESS-NONE`。两个臂都是 `stopReason:"end_turn"` /
`outcome:"SUCCESS"`，**都没有任何 terminal 帧**。

> [!IMPORTANT]
> 因此 “client 必须实现 terminal 四连，否则工具执行挂死” 只在 `terminal:true` 时成立，**不是普遍约束**。
> 对本项目的**建议是反过来的：刻意不声明 `terminal` 与 `fs`**，让 codebuddy 在自己进程里执行工具，
> 适配器只消费 `tool_call_update.rawOutput`。这样少两组客户端 RPC、少一套权限边界，与本项目
> “provider 自己拥有 runtime” 的契约也更一致。代价是工具的 cwd/沙箱归 agent 管，app 不再能介入。

若将来选择委托（比如为了在 app 侧做命令审计），则 `terminal` 与 `fs` 必须声明与实现成对出现：
声明而不实现不是报错，而是该类工具默默不可用或挂住（`probe12` T1 用真实子进程实现四者后才拿到 `TERMINAL-OK`）。

```json
{"method":"terminal/create","params":{"command":"echo cap-ok","sessionId":"…","outputByteLimit":32000}}
{"method":"fs/read_text_file","params":{"sessionId":"…","path":"/tmp/cbcap2/readme.txt"}}
{"method":"fs/write_text_file","params":{"sessionId":"…","path":"/tmp/cbcap2/witness-fs.txt","content":"WITNESS-FS"}}
```

### 2.7 `session/load` 与 `session/resume`

- `session/load {sessionId, cwd, mcpServers}` → result 键 `['configOptions','models','modes','multitaskOn']`，
  并以 `user_message_chunk` / `tool_call` **重放历史**；`load` 后继续 prompt 可用（`probe9.log` arm B：
  `B load True` → `B prompt_after_load end_turn 'Interrupted by userRESTORED'`）。
- 回放的帧序（`/tmp/cbsid/acp5.py`，逐字）：先 `config_option_update`（全量五元组），再
  `session_info_update` 带 `_meta["codebuddy.ai/historyReplay"]:"start"` 与 `historyReplayTotalItems:6`，
  然后 `session_info_update` 带 `title`（`"Reply with SID-OK confirmation"`）与 `_meta["codebuddy.ai"].mode:"history"`，
  之后才是 `user_message_chunk` / `agent_thought_chunk` / `agent_message_chunk` 交替，最后
  `session_info_update` 带 `historyReplay:"end"`。**这组 `historyReplay` 边界是区分“回放”与“新轮次”的唯一可靠信号**，
  适配器不应当把回放帧当新输出推给 UI。
- **跨 lifecycle 可读**：per-run（`-p --session-id`）创建的会话，ACP `session/load` 能直接加载并重放
  （`/tmp/cbsid/acp4.py`：`LOAD` 成功、8 帧回放、下一轮 `end_turn`）。两个 lifecycle 共用同一份转写与 id 空间。
- `session/resume {sessionId, cwd, mcpServers}` → 也**存在**，result 键 `['models','modes','configOptions']`
  （比 `load` 少 `multitaskOn`），且**不重放历史**（`probe12.log` T3：`replayed_user_chunks None`）。
  恢复后问 “第一个命令是什么”，答对：`'echo TERMINAL-OK'`。
  缺 `cwd` 时返回 `-32602 Invalid params`，`data.cwd._errors: ["Invalid input: expected string, received undefined"]`
  （`probe11.log`）。

`load` 与 `resume` 都能恢复上下文，但**只有 `load` 重放历史**。这是个真实的二选一：历史回填走 `load`，
纯续聊走 `resume`。

### 2.8 取消：存在，但只在**通知**形态下

`probe11.log` 里 `session/cancel` 带 `id` 发出去 → `-32601 "Method not found": session/cancel`。
`probe12.log` T2 复现了同一行为，且那一轮**照常跑完**：
`T2 cancel_resp {"error":{"code":-32601,…}}` → `T2 prompt_result …"stopReason":"end_turn"`。
T2b 用**通知形态**（无 `id`）发同一个方法 → `T2b prompt_result …"stopReason":"cancelled"`。

**measured 结论：`session/cancel` 必须按 JSON-RPC notification（不带 `id`）发送；带 `id` 会被当成未知方法拒绝，
而这一拒绝不会取消任何东西。** 这是本集成最容易踩的一个坑：一个 “会回错误” 的 cancel 看起来像 “cancel 不支持”，
实际是调用形态不对。

**非粘性**（推翻我最初的误判）：`probe7.log` 每个等待值一个全新进程，
`L01 cancel_stop cancelled` → `retry_after_1s end_turn 'ZETA1'`；`L04/L08/L16/L30` 同为 `end_turn`，文本
`'ZETA4' / 'ZETA8' / 'ZETA16' / 'ZETA30'`。`probe9.log` 同进程 1.0 s 后重试：`A retry_after_1s end_turn 'SAME1'`。
更早 `probe6.log` 的 “cancel 粘住” 是**我方客户端竞态**（在 prompt result 之前没排空队列，取消结果被下一轮吃掉），
不是上游语义。**不得把粘性写进契约。**

### 2.9 并发：不支持并行 prompt（measured）

`probe10.log`：一个进程两个 `session/new`（两个不同 sid），两条 prompt 同时发出 → 只有 B 答完
（`RESULT id 5 t=7.5 end_turn`），A 在 240 s 内**没有**任何 result。`probe5.log` 同读数
（`P1 STOP None` / `P2 STOP end_turn`）。

**一个进程可以持有多个 session（顺序用），但不能同时有两个 in-flight prompt。**
这决定 §6 的 `multiplexedHost: false`，也决定 §7 必须显式选 “每进程一会话” 或 “每会话排队”。

---

## 3. headless 模式（`-p`）

### 3.1 跨进程恢复（measured）

```
$ codebuddy -p 'Remember this word: POMELO. Reply OK only.' --output-format json
  → type:"result" 元素里 result "OK"、session_id "01a25e3a-4165-7ac4-ba6c-e26c7b3c8cbb"
$ codebuddy -r 01a25e3a-4165-7ac4-ba6c-e26c7b3c8cbb -p 'What word did I ask you to remember?' --output-format json
  → result "POMELO"，session_id 不变
```

`--output-format json` 输出的是**转写记录数组**，`session_id` 要从 `type:"result"` 那条里取。这比 agy 的
`--conversation` 路径更简单：native id 在 stdout 里直接可读，不必扫数据库。

**但 `-r` 只能续聊，不能定 id。** 新增实测（`/tmp/cbsid`）：

| 能力 | 读数 | 来源 |
| --- | --- | --- |
| `--session-id <id>` 指定 native id | 完全生效：`want=cb-fixed-1796878442` → `session_id cb-fixed-1796878442`，且转写文件名为 `<id>.jsonl` | `-p … --session-id` |
| `--fork-session --session-id <new> -r <old>` | **可行**：新 id 独立成档（`cb-fork-1796878623.jsonl`），历史完整带入（6+1 条 message，包括旧会话的 `SID-OK` / `PRE-FORK`），旧会话文件不变 | `/tmp/cbsid/fork.json` |
| `--resume-create-missing` | **实测可用**（`probe17.log`）：对不存在的 `cb-missing-1796879408` 加 `-r … --resume-create-missing` → `rc=0`、`result:'CREATED'`、`session_id` 就是该 id，并写出 5 行转写；**不加该 flag 的同形命令** 也是 `rc=0`，但 stdout 空、stderr 逐字 `No conversation found with session ID: cb-nomissing-1796879415`（又一次：退出码不能当判据） | `probe17.log` |

这对 guide 第 5 步是重要利好：per-run 路径可以**由 app 决定 native id**（避免“创建后才知 id”的两步写），而
resident 路径不行（§2.2：`session/new` 忽略客户端 `sessionId`）。

**中断与恢复（measured，`probe17.log`）：** 对同一个正在跑 `sleep 45` 的 `-p --session-id <id>` 轮次发信号：

| 信号 | 读数 | 之后 `-r <id>` 能否续 |
| --- | --- | --- |
| `SIGTERM` | **`rc=0`**、`stdout` 空、`stderr` 空——与“正常完成”不可区分；转写保留 3 行 | ✓ `rc=0`，答出 `SLOW-DONE …`，`session_id` 不变 |
| `SIGKILL` | `rc=-9`（唯一可靠的中断信号）、转写同样保留 3 行 | ✓ `rc=0`，`session_id` 不变，模型自己说明命令未真跑完 |

这条与 §1.1 的未登录、§3.3 的 `result:"success"` 是同一族问题：**`-p` 的 `rc=0` 不能当成功证据**。
能当证据的只有三样：`result` 行内容、`function_call_result.status`、以及「有没有真的落盘」。

### 3.2 同进程多轮（measured）

`-p --input-format stream-json --output-format stream-json --verbose`，stdin 两行
`{"type":"user","message":{"role":"user","content":[{"type":"text","text":…}]}}` →
`N exit 0`、`stdout_lines 13`、`stderr_head ''`，第二轮回忆起第一轮的词（`N result "POMELO"`）。
输出 `type`/`subtype` 序列（`probe7.log` 逐字）：
`[["system","init",null],["system","status",null],["system","usage_update",null],["assistant","","assistant"],
["system","usage_update",null],["result","success",null],["file-history-snapshot","",null]]`。

> [!WARNING]
> 同一条命令**曾经挂死超过 240 s**（pid 2505047，需 `kill -TERM`），重跑 ~35 s 完成。单样本，故记为
> “需要显式 EOF + 看门狗”，不记为协议缺陷。

### 3.3 headless 的权限边界（measured，重写）

同一条命令（`codebuddy -p 'Run exactly this bash command: echo HEADLESS-MARKER' --output-format json`），
把可用的权限开关实测了个遍（`/tmp/cbperm/a|b|c.json`，marker 文件 `ls` 落盘验证）：

| 开关 | 工具真的执行了吗 | 机器可读的失败信号 |
| --- | --- | --- |
| 默认 | ✗ | `function_call_result.status:"incomplete"` + `providerData.toolResult.error`（有） |
| `--permission-mode acceptEdits` | ✗ | 同上 |
| `--allowedTools Bash` | **✓**（`M1` 已创建） | — |
| `-y` / `--dangerously-skip-permissions` | **✓**（`M2` 已创建） | — |
| `--allowedTools Bash Read` 而要求的是 `Write` | ✗（`W2` 最终由退而求次的 Bash 写成） | 同上 |

上表每一行的 `type:"result"` 行都是 `subtype:"success"`、`is_error:false`、`permission_denials:[]`、`exit 0`。

### 3.3.1 两条补测：`--allowedTools` 是确定的，但**不跨 `-r` 继承**（measured）

`probe17` 里曾出现一条看似矛盾的同形读数（同一 `--allowedTools Bash`，一条 `completed`、一条 `incomplete`）。
查因后确认**不是**不确定，而是我的续聊命令漏了 flag：

| 实验 | 结果 | 来源 |
| --- | --- | --- |
| `--allowedTools Bash` 重复 3 次（flag 在 prompt 之后） | **3/3** `marker=True`、`status=completed`、`rc=0` | `probe19.log` |
| 同一 flag 放在 `-p` **之前** | 2/2 同样执行 | `probe19.log` |
| `-y` 对照 | 执行（`status=completed`） | `probe19.log` |
| **`-r <id> -p …` 而不带 `--allowedTools`** | `status:"incomplete"`、`toolResult.error` 有、正文是模型自己解释“Bash 被拒” | `probe17` 的两条 resume 臂 |

结论：**权限是每进程一次的启动参数，不随会话持久化、也不随 `-r` 继承**。对 per-run 路径这是硬约束：
续聊必须每次显式重带同一套权限开关，否则同一个会话上一轮能跑的命令下一轮会被拒；
而错误看起来完全像“模型不听话”（模型自己会解释“权限被拒”），排查成本很高。

> [!IMPORTANT]
> 本节此前写的 “**没有任何机器可读的失败信号**” 是**错的**（只看了 `result` 行）。逐条工具结果里有：
> `function_call_result.status:"incomplete"`，且 `providerData.toolResult` 从 `{content, rawResponse, renderer}`
> 变成 `{content, error}`——**`error` 键存在就是被拒**（`a.json` 成功臂有 `rawResponse` 无 `error`；
> `c.json` 拒绝臂有 `error` 无 `rawResponse`，二者互斥）。转写文件 §4.2 的 `function_call_result` 行带同样形状。
>
> 所以 per-run **可以**机器判定单次工具被拒；仍然不可靠的是**“整轮成败”**：`result` 行永远是 `success`。
> 适配器必须以 “轮内是否有 `status:incomplete` 的工具” 而不是 `result.is_error` 来判失败。

另一条必须记录的：`--allowedTools` 是**硬允许名单（且不是排他名单）**——设为 `Bash` 时 `Write` 仍被拒，
说明它直接改权限判定，而不是缩小工具集；但 `Bash Read` 那臂里模型仍能用 `Bash` 完成文件写入（`W2` 内容正确）。
所以“允许了 Bash” ≈ “给了任意命令执行”，不能当作细粒度权限。

拒绝时的 `toolResult.error` 文本（逐字开头）：
`Permission to use Bash has been denied because this tool requires approval but permission prompts are not available in non-interactive mode. …`
它还自带恢复指引：`(1) re-run with codebuddy -p -y "<prompt>" or codebuddy -p --permission-mode bypassPermissions`。

换到 ACP 侧，同一件事有更正经的通道：`session/request_permission` 的 `reject` → `stopReason:"cancelled"` +
`_meta["codebuddy.ai/outcome"]:"PERMISSION_DENIED"`（§2.5、§2.3）。两边的差异不是“有无信号”，而是
**ACP 有交互式权限通道（可 allow/allow_always/reject），headless 只能靠启动参数预先放开**。
这才是 §7.3 决策 B 的准确依据。

> [!NOTE]
> headless 输出里还有 `result` 行类型（含 `subtype`/`is_error`/`session_id`/`num_turns`/`duration_ms`/`permission_denials`），
> 这是 §4.2 那 11 种**转写文件**行之外的另一族——同步器只读文件，`result` 行仅存在于 stdout。

### 3.4 effort（两侧词表不同，且都不校验）

`--effort` 已逐个测过 `minimal / low / medium / high / xhigh / max`，全部 `exit=0` 且跑完一轮；**连非法值
`--effort bogus` 也 `exit=0` 正常完成**（`task-1186` 日志：`EFFORT=bogus exit=0` → `"result": "success"`）。
即 CLI **不校验** effort 值，所以 “接受” 不能证明 “生效”。

ACP 侧不是一个全局 `thought_level`，而是**每模型自己的 `effortOptions`**（§2.2）：17 个模型共 5 种词表，
从 `[high]`（三个 `hy4*`）到 `[low,medium,high,xhigh,max]`。configOptions 里的 `thought_level` 对外只广告
`['high','enabled']`，当前值 `enabled` **在 options 里**。但 2.191.1 的实测（2026-12-15）发现：ACP
`session/set_config_option {configId:"thought_level"}` 实际接受 per-model 值 `low/medium/high/xhigh/max` 并把它们
回显为 `currentValue`；非法值 `bogus` 被 `-32603` 拒绝，错误明细逐字给出完整白名单
`minimal, low, medium, high, xhigh, max | enabled | disabled`。也就是说 **对外广告的两值 options 低估了实际可接受的词表**，
但“接受并回显”仍然不是“生效”。

严格 A/B（真实 2.191.1、隔离 HOME、独立会话、同一道推理题、无工具调用）仍然没有读出可复现的
reasoning-token 差异：`deepseek-v4.1-flash` 7 样本/arm，low median 225 / high 283 / max 270，
paired high>low 只有 3/5；`minimax-m4` 8 样本/arm，low median 217.5 / max 277，paired max>low 7/8
但分布重叠（low 150–266、max 220–350），仍有 1 个反向样本。因此 §6 仍记 `supportsEffort: false`。
**不能用 `effortOptions` 的存在或 `thought_level` 的回显去证明 `supportsEffort:true`**：那只是目录元数据和协议接受，
和 `set_model` 回显同样是“声明”而非“生效”。

---

## 4. 转写与历史

### 4.1 布局

`~/.codebuddy/projects/<slug>/<sessionId>.jsonl`，`<slug>` = 绝对 cwd 把 `/` 换成 `-` **并去掉前导 `-`**
（`/data/home/yale/work/claudecodeui` → `data-home-yale-work-claudecodeui`，`/tmp/cbperm` → `tmp-cbperm`）。
每会话还有 `<sessionId>/tool-results/` 侧目录。

### 4.2 行类型（measured）

实测出现过的 11 种 `type`：`session-meta`、`message`、`file-history-snapshot`、`ai-title`、`reasoning`、
`model-usage`、`summary`、`function_call`、`function_call_result`、`context-usage`、`turn-metrics`。
真实 17 行会话的分布：`{'session-meta':3,'message':4,'file-history-snapshot':2,'ai-title':1,'reasoning':2,
'model-usage':1,'summary':1,'function_call':1,'context-usage':2}`。

| 行 | 关键字段（逐字） | 用途 |
| --- | --- | --- |
| `message` | `{id, timestamp, type, role:"user", content:[{type:"input_text",text}], providerData:{startsNewUserRequest?:true, agent:"cli", conversationRequestId}, sessionId, cwd}` | 正文；注意 user 侧是 `input_text` 不是 `text` |
| `ai-title` | `{type:"ai-title", aiTitle:"Run sleep command and reply", sessionId, cwd}` | **会话标题的唯一来源** |
| `summary` | `{type:"summary", summary, providerData:{source:"initial-user-message"}}` | 首问摘要，可作标题兜底 |
| `reasoning` | `{type:"reasoning", content:[], rawContent:[{type:"reasoning_text",text}], providerData:{model, requestModelId, requestModelName, stepSeq, traceId, agent}}` | 思考正文在 `rawContent`，`content` 常为空 |
| `function_call` | `{type:"function_call", callId:"chatcmpl-tool-…", name:"Bash", arguments:"{\"command\": …}", status:"incomplete", providerData:{argumentsDisplayText, isPartialAborted:true}}` | `arguments` 是 **JSON 字符串**，必须 `JSON.parse` |
| `function_call_result` | `{type, name, callId, status:"completed", output:{type:"text",text:"Stdout: …\nStderr: (empty)\nExit Code: 0"}, providerData:{toolResult:{renderer:{type,value}, rawResponse:{exitCode,signal,interrupted,sandboxDenied,wallTimeMs}, content}}}` | 结构化结果在 `rawResponse` |
| `model-usage` | `providerData:{rawUsage:{prompt_tokens,completion_tokens,total_tokens,completion_tokens_details:{reasoning_tokens,cached_tokens}, credit, quota:{model,percent,reset_at}}, usage:{requests,inputTokens,outputTokens,totalTokens}, model_calls:[{attempt_no,duration_ms,result,time_to_first_token_ms,finish_reason,model,output_tokens}]}` | token 用量来源 |
| `context-usage` | `{contextTokens, usageByCategory:{systemPrompt,conversation,tools,mcp,skills,version}}` | 与 ACP `usage_update` 同源 |
| `turn-metrics` | `{durationMs:19922, tokenDelta:54160, cwd}` | 单轮耗时/增量 |
| `session-meta` | `{type, sessionId, timestamp, contextWindow:{id,messageId}}` 或 `{…, meta:{"codebuddy.ai/hostKind":"unopted"}}` | 会话级元数据 |
| `file-history-snapshot` | `{timestamp, type, messageId, isSnapshotUpdate, snapshot:{trackedFileBackups:{<abs path>:{version,backupTime,existedAtTrack}}}}` | 文件快照，**不是**对话内容 |

### 4.3 额外的产物族：auto-memory

`~/.codebuddy/projects/<slug>/memory/MEMORY.md`（索引 `- [Title](file.md) — description`）+ 每个 `*.md` 带
YAML front matter `---\nname: …\ndescription: …\ntype: user\n---`。实测一次普通 headless 提问（“Remember this word:
KIWI”）就会写出 `word_kiwi.md` 并产生对应的 `file-history-snapshot`。

对同步器有两个后果：**普通轮次会写 `~/.codebuddy/`**（同步范围要显式排除 `memory/` 与 `tool-results/`，否则
它们会被当成会话产物），以及 “会话标题” 有两个来源（`ai-title` 行 vs `MEMORY.md` 索引），必须定一个为准。

---

## 5. MCP（measured）

| scope | 落盘文件 | 来源 |
| --- | --- | --- |
| `project` | `<cwd>/.mcp.json` | `codebuddy mcp add probe-a --scope project --transport http https://example.invalid/mcp` → `File modified: …/.mcp.json` |
| `local` | `~/.codebuddy.json` 的 `projects.<abs cwd>.mcpServers` | `mcp add probe-b --scope local -- npx -y no-such-server` |
| `user` | `$HOME/.codebuddy/.mcp.json` | `HOME=/tmp/cbhome1 codebuddy mcp add probe-u --scope user …` 精确写到 `/tmp/cbhome1/.codebuddy/.mcp.json` |

写入体形状：`{"mcpServers":{"probe-a":{args:[],print:true,url:"…",type:"http"}},"disabledMcpServers":[]}`。
每个条目都带一个**非标准 `"print": true` 标志**——标准的 MCP 客户端不认这个键，写 MCP 配置时必须显式处理。

`mcp list` 的健康行：`probe-a: Needs approval`、`probe-b: … ✗ Failed to connect`、`playwright: … ✓ Connected`。
`initialize` 的 `mcpCapabilities: {http:true, sse:true}` 与 `mcp add -t {stdio|sse|http}` 一致。

用户已有的 `~/.codebuddy/.mcp.json` 里有 `chrome-devtools` 与 `playwright`，均 `type:"stdio"` + `print:true`。

> [!NOTE]
> 测量期间我在此文件留下的 `probe-a/probe-b/probe-u` 与 `~/.codebuddy.json`、`/tmp/cbscope1`、`/tmp/cbhome1`
> 已全部清理（`mcp remove` 报 not found，`~/.codebuddy.json` 已删除）。用户既有的 `chrome-devtools` /
> `playwright` / `settings.json` **未触碰**。

---

## 6. 能力矩阵（对照 `ProviderCapabilities`）

| 字段 | 建议值 | 依据 | 档位 |
| --- | --- | --- | --- |
| `provider` | `'codebuddy'`（需加入 union） | §1 | — |
| `permissionModes` | `['default','acceptEdits','plan','auto','dontAsk','bypassPermissions','fullAccess']` | `session/new` 的 7 项枚举（`cap.json`）；其中 `plan`/`bypassPermissions`/`fullAccess` 三项逐项 `set_config_option` 回读成功（`probe13.log`）；其余 4 项仅见枚举，未单独设过 | measured（枚举）/ 部分实测（设置） |
| `defaultPermissionMode` | `'default'` | `currentModeId:"default"` | measured |
| `supportsImages` | **true** | 三档已齐：`initialize` 的 `promptCapabilities.image:true`、17/17 模型 `_meta.supportsImages:true`（§2.2）、**且真实图片轮已跑通**（§2.1，`probe15.log`：仅图片的 prompt 被描述为“40×40 纯红色方块”，图片+问色回 `Red`）。代价：读图是一个叫 `ViewImage` 的可拒工具调用 | measured |
| `supportsFiles` | **false** | 无附件的独立读数；`promptCapabilities.embeddedContext:true` 只说明可嵌上下文，不等于附件上传（图片只证明了 `type:"image"` 这一个 block，未测 `resource`/文件 block） | not-evaluated |
| `supportsAbort` | **true** | `session/cancel` 通知形态 → `stopReason:"cancelled"`（`probe12` T2b） | measured |
| `supportsPermissionRequests` | **true** | 三选项请求 + allow/reject 都跑通（`probe11/12`） | measured |
| `supportsTokenUsage` | **true** | `usage_update{used,size}` + 转写 `model-usage`/`context-usage` | measured |
| `supportsEffort` | **false**（仍保守） | CLI 六值 + 非法值 `bogus` 全 `exit=0`（不校验）；ACP 2.191.1 的 `session/set_config_option{configId:"thought_level"}` 实际接受 `low/medium/high/xhigh/max` 并回显（广告 options 只有 `['high','enabled']`；`bogus` 的 -32603 明细给出完整白名单 `minimal, low, medium, high, xhigh, max | enabled | disabled`）。严格 A/B 仍无可复现 reasoning-token 差异：deepseek-v4.1-flash 7/arm low median 225 / high 283 / max 270，paired high>low 3/5；minimax-m4 8/arm low median 217.5 / max 277，paired 7/8 但分布重叠。接受/回显 ≠ 生效 | measured（接受且回显）/ not-evaluated（真实效果） |
| `supportsMessageEditing` | **false** | 无读数 | not-evaluated |
| `supportsSessionForking` | **false** | ACP：`session/fork` → `-32601 Method not found`（`probe11.log`）。CLI 側有 `-r <old> --fork-session --session-id <new>` 且实测可用（§3.1），但**不适用于 resident 主路径**，不得据此置 true | measured |
| `supportsCustomModels` | **false** | 目录是 agent 自己的 17 项，且每模型 `_meta` 绑定了 `maxInputTokens`/`effortOptions`/`credits`，不是可插拔端点；`set_model` 会**回显任意 id**（`no-such-model-xyz` 也照回），故 “回显” 不能作为接受证据 | measured |
| `lifecycleModes` | `['resident']`（可选加 `'per-run'`，见 §7.3） | ACP 单进程可跨多轮；`-p`/`-r` 跨进程亦可 | measured |
| `defaultLifecycleMode` | `'resident'` | 同上 | measured |
| `multiplexedHost` | **false** | §2.9：两并发 prompt 只答一个 | measured |
| `residentFeatures.interruptKeepsProcess` | **true** | cancel 后 `alive True`、下一轮 `end_turn`（`probe7/9/12`） | measured |
| `residentFeatures.liveReconfigure` | `['model','permissionMode']` | `set_config_option` 对 `mode`/`model`/`thought_level`/`sandbox` 逐个回读成功（`probe13`）；`session/set_mode{modeId}` 还额外发一帧 `current_mode_update` 且**校验非法值**（`probe16`，§2.2），因此 mode 有两个入口 | measured |
| `residentFeatures.inputWhileBusy` / `cancelQueuedInput` / `backgroundTasks` / `addressable` / `authoritativeLeases` / `remoteControl` / `stopTask` | 全部 **false** | 无读数 | not-evaluated |

`supportsCustomModels: false` 这条要特别小心：`session/set_model` **不校验** id，回 `{"modelId":"no-such-model-xyz"}`
照样成功（`probe13.log`）。所以 “能设置” 不等于 “能跑”。这也是为什么本方案**不建议**给它接自定义端点
（guide 的 “First Decide” 表第二行属于 “已有 agent 加 model 端点”，而 codebuddy 的目录闭在自己的服务侧）。

> [!WARNING]
> `supportsSessionForking` / `supportsAbort` 在本仓库里是**单一布尔值**（
> `provider-capabilities.service.ts:51,66`），没有“按 lifecycle 分开声明”的位置。所以在“只做 resident”的
> 前提下，两者都只能取 resident 侧的读数：`supportsSessionForking: false`、`supportsAbort: true`。
> CLI 的 `--fork-session` 虽然实测可用（§3.1），但**在 resident 主路径下不能把它写成 true**——
> 那会向 UI 承诺一个 `IProvider.fork` 并不存在的能力。若将来真的加 per-run 路径，那是一个**契约扩展**
> （需要给这两个字段加 lifecycle 维度），而不是“把 false 改成 true”。

---

## 7. 集成方案（提案，未改代码）

### 7.1 判定：这是新 agent，不是新 model endpoint

三条 measured 支撑：

1. 模型目录 17 项全是 CodeBuddy 自有（`hy4std`/`glm-5.x`/`kimi`/`deepseek`/`minimax`/`step-5`/`mimo`），
   与 agy 的 `gemini-4-hydrogen-*` 无交集；
2. 会话/转写格式独立（§4，11 种行类型，与 agy 的 `transcript_full.jsonl` 不同构）；
3. 协议面独立（ACP 的 10 种 `sessionUpdate`、三选项权限、`tool_call` 双帧、`hy4std` 默认模型）。

按 guide §"First Decide"：属于第一行 —— 新增可选 `LLMProvider`。

### 7.2 十步落地（对回 guide 的章节）

| guide 步 | 本项目要动的文件 | 本方案的具体形态 | 依据 |
| --- | --- | --- | --- |
| 1 调查 | 本文 + `scratch/*.log` | 已成文 | — |
| 2 后端契约 | `server/shared/types/provider-message.ts`（union 加 `'codebuddy'`）、`server/shared/types/interfaces.ts`（`CodebuddyProvider implements IProvider`，只实现 runtime/models/mcp/auth/skills/sessions/sessionSynchronizer + hostDriver） | **resident** 下不实现 `fork`（`session/fork` → `-32601`）；`auth` 读凭据文件而非启进程（§1.1）；不实现 `rename`（无回写读数） | §1.1 §2.7 §6 |
| 3 注册与适配 | `server/modules/providers/list/codebuddy/`（`codebuddy.provider.ts` + `acp/` + `host/` + `sessions/`）、`server/modules/providers/provider.registry.ts` | 适配器内翻译 10 种 `sessionUpdate`（住在 `params.update`）→ 归一帧；`tool_call` 按 `toolCallId` upsert；reject 导致下一轮 `cancelled/CANCELLED` 但有正文时必须照常渲染；图片 block 要应对先到的 `ViewImage` 权限请求；回放靠 `historyReplay` 边界隔离；cancel 走 notification；**刻意不声明** `terminal`/`fs`，让 agent 自己执行工具 | §2.1–2.8 |
| 4 能力与生命周期 | `server/modules/providers/services/provider-capabilities.service.ts` | 照 §6 逐字落表；`lifecycleModes:['resident']`、`multiplexedHost:false` | §6 §2.9 |
| 5 native id 与恢复 | 现有 session 表 + repository（沿用 agy 的 app-id/native-id 双列模式） | 持久化 `sessionId` + `cwd` + lifecycle + `configOptions` 五项快照；恢复用 `session/load`（要历史）或 `session/resume`（不要历史） | §2.7 |
| 6 历史与同步 | `list/codebuddy/sessions/` | 读 `~/.codebuddy/projects/<slug>/<sid>.jsonl`，11 种行；标题取 `ai-title`，**排除** `memory/` 与 `tool-results/` | §4 |
| 7 模型与凭据 | `codebuddy-models.provider.ts` + `codebuddy-auth.provider.ts` | 目录来自 `session/new` 的 `models.availableModels`（**运行期读**，不是静态常量），每项 `_meta` 带 `maxInputTokens`/`effortOptions`/`credits`；凭据读 `~/.local/share/CodeBuddyExtension/Data/Public/auth/*.info`；**不接自定义端点** | §1.1 §2.2 §6 |
| 8 前端 | `src/shared/constants.ts`（`PROVIDER_ORDER` 加项、descriptor、`agyPermissions` 同级的 `codebuddyPermissions`、MCP scope/transport 表、provider 名映射）、`src/shared/ui/logos/providerLogos.ts`、locale | 7 个权限模式要在 picker 里可循环；`supportsCustomModels:false` 让模型库不显示 “添加自定义模型” | §2.2 §6 |
| 9 测试与 ratchet | `server/modules/providers/tests/` + `src/shared/tests/` | 见 §9 | — |
| 10 真实 app 验收 | 隔离数据根 + 非生产端口 | 见 §9.3 | — |

### 7.3 必须先拍板的两个决策点

**决策 A：进程模型。** `multiplexedHost:false` + §2.9 的实测意味着两条路只能选一条：

- **A1 每进程一会话**：与 agy 的 resident driver 同形，最省心，代价是每个会话一个 `codebuddy --acp` 进程；
- **A2 单进程多会话排队**：省进程，但必须在驱动层**串行化** prompt，任何并行会静默丢一条（`probe10` 的 A 臂
  在 240 s 内没有 result）。这属于 “静默失败”，风险高于 A1。

提案倾向 **A1**，理由：A2 的失败模式是丢帧而非报错，而 guide §4 明确要求 “capability without a working
resident driver is incomplete”，沉默丢帧不算 working。

**决策 B：resident-only 还是 resident + per-run。** 新增实测（§3.1）把这条从“三选一”变成“两条路各有独占能力”：

| 能力 | resident（ACP） | per-run（`-p`） |
| --- | --- | --- |
| 交互式权限（allow/allow_always/reject） | ✓ 三选项请求 | ✗ 只能启动参数预先放开，**且不随 `-r` 继承**（§3.3.1） |
| app 指定 native id | ✗ `session/new` 忽略传入 id | ✓ `--session-id <id>` 完全生效 |
| 分叉会话 | ✗ `session/fork` `-32601` | ✓ `-r … --fork-session --session-id` 实测可用 |
| 中断 | `session/cancel` 通知形态，**非粘性** | 只有进程信号：SIGTERM `rc=0`（不可区分）、SIGKILL `rc=-9`；两者后 `-r` 都能续（§3.1） |
| 流式阶段机 | ✓ 10 类通知 + `agentPhase` | 只 `stream-json` 行 |
| 图片投递 | ✓ 已跑通（§2.1），但要过一次 `ViewImage` 权限 | 未测（`--allowedTools` 白名单下应同理） |
| 未登录的可检出性 | ✓ `-32000 category:"auth"` | ✗ `exit 0`，只能启动前读凭据文件（§1.1） |

结论：**resident-only 仍是正确的主路径**，但理由要改。不是 “per-run 无信号”（§3.3 已纠：单工具被拒有
`status:incomplete` + `toolResult.error`），而是：

1. per-run **无法让用户在轮中拒绝一次工具**——权限只能全局预先放开；这对本项目的“权限请求桥”是根本性缺失。
2. **`-p` 的退出码普遍不可依赖**：未登录 `exit 0`（§1.1）、SIGTERM 打断正在跑的轮次也 `rc=0` 且 `stderr` 空（§3.1）。
   只有 SIGKILL 给出 `rc=-9`。所以 per-run 想判“这轮成不成”只能靠 `result` 行 + `status`，比 resident 的错误码弱得多。

而 per-run 的两条独占能力（定 id、分叉）都值得保留为**后续可选路径**：它们不应影响主路径，但在
“app 想自己管理 id / 需要分叉” 的场景下是唯一解。**但这不能靠今天的能力表表达**：
`supportsSessionForking` / `supportsAbort` 是单一布尔（`provider-capabilities.service.ts:51,66`）。
所以落 resident-only 时两者按 resident 读数写（`false` / `true`）；若将来要真开 per-run，那是**契约扩展**
（给这两个字段加 lifecycle 维度），不是改一个布尔值。

> [!NOTE]
> 此决策已不再依赖 §3.3 的旧结论（“headless 无机器可读失败信号”）——那条已被推翻。
> **旧版把“soft denial”当作反对 per-run 的主要论据，现在不成立了；** 反对理由改为
> “headless 没有轮中权限通道” 与 “`-p` 的退出码不可依赖（未登录、SIGTERM 都是 `0`）” 两条。

### 7.4 明确不做（fail closed）

- **fork（resident 路径）**：`session/fork` → `-32601`。`IProvider.fork` 在 resident 下保持缺失，UI 的
  “分叉会话” 对 codebuddy 不出现。**但 fail closed 不等于不记录**：CLI 的 `--fork-session` 实测可用（§3.1），
  若将来开 per-run，这里是唯一入口，不要因为“ACP 没有”而当成产品没能力。
- **自定义模型 / 自定义端点**：目录自有，`set_model` 不校验，每模型绑定了 `maxInputTokens`/`effortOptions`。
- **任意顶层会话地址化 / 后台任务 / 排队输入撤回 / remote control**：普通 ACP 路径没有这些原语；后续 §11.7 已测出 Agent Teams 有独立的 team-scoped mailbox，不能据此把 native session ID 标成地址。
- **第二个控制面**（`sessions/<pid>.json` 里的本地 HTTP `url`）：存在但未探测，本方案不依赖。
- **`supportsFiles`**：图片接 `type:"image"` 这一种 block 已证明；文件/资源类 block 仍**未测**，
  所以附件能力继续 `false`（不让图片通就当文件通）。
- **权限交互与图片的耦合**：图片轮会先发 `ViewImage` 权限请求（§2.1）。若产品选择“自动 allow 读图”，
  等于在权限层开了一个缺口，必须显式写进策略。

---

## 8. fake harness 的边界（与 agy §7 同构）

`fake-codebuddy.mjs` 只实现上表 **measured** 的动词，与 `fake-agy.mjs` 保持同样纪律：

- 支持：`--version`；`acp`（`initialize`、`session/new`、`session/prompt`、`session/load`、`session/resume`、
  `session/set_model`、`session/set_config_option`、`session/set_mode`、`session/cancel`**仅通知形态**、
  `session/request_permission` 三选项）；headless `-p`/`-r` 与 stream-json 双轮。
- 默认臂 = `clientCapabilities:{}`：**agent 自己执行工具**，结果落 `tool_call_update.rawOutput`（`cap2.json` 的
  `none` 臂）。请在 fake 里支持这条默认臂，因为它是本方案选定的产品路径。
- 可选的委托臂（只在 fake 收到显式声明的 `clientCapabilities` 时才发）：`terminal/create|wait_for_exit|output|release`
  与 `fs/read_text_file|write_text_file`。
- 刻意不实现：`session/fork`、任何 form of multiplexing —— fake 对 `session/fork` 返回 `-32601`，与真实一致。
- **`set_mode` 的双面守卫**：`{modeId:"plan"}` → `result:{}` + 一帧 `current_mode_update`；`{mode:"plan"}`
  → `-32602`（字段名是 `modeId`）；非法值 → `-32603` 且当前值不变（`probe16`，§2.2）。它恰好是 `set_model` 的反例：
  **一个校验白名单，一个不校验**——两个都要钉，否则适配器会把它们当同一类入口。
- 反向守卫：fake **必须**在收到带 `id` 的 `session/cancel` 时回 `-32601`，因为真实就是如此；这条比 “友好地
  接受 cancel” 更能防止适配器写错形态。
- 形状守卫：`set_model` 对未知 id 也回显（真实行为），测试用它钉住 “回显 ≠ 接受”，防止将来有人把这个回显
  当成 `supportsCustomModels` 的证据。
- 所有 `session/update` 必须用**真实信封** `{"method":"session/update","params":{"sessionId":…,"update":{…}}}`
  发；不要直接发裸 `{sessionUpdate:…}`。这一条是最容易在 fake 里“顺手简化”而让适配器的错位隐藏起来的。
- **登录前置守卫**：fake 必须能复现未登录状态——`initialize` **照常成功并声明 `loadSession:true`**，然后
  `session/new`/`load`/`resume` 一律回 `-32000 "Authentication required"` + `data.category:"auth"`（§1.1）。
  这钉住两件事：握手不能当可用性证据；适配器必须检查错误码而不是相信 `agentCapabilities`。
- **回放守卫**：`session/load` 必须发 `historyReplay:"start"` → `historyReplayTotalItems` → `title` →
  `user_message_chunk`/`agent_message_chunk` → `historyReplay:"end"` 这一套（§2.7），以便测试“不要把回放当新输出”。
  另外要能复现 **live 轮次开头的 `user_message_chunk`**（带 `_meta["codebuddy.ai"].mode:"history"`），
  因为真实偶尔会发（§2.4），测试必须证明适配器不会把用户输入画两遍。
- **`current_mode_update` 守卫**：fake 在 `set_mode` 之后必须发这帧（只有它带 `currentModeId`），
  否则适配器只能依赖全量 `config_option_update` 去猜当前模式。
- **以退出码为逆守卫**：fake 在未登录 / 被信号中断时也必须 `exit 0`，不许好心返回非 0——
  真实就是如此（§1.1、§3.1），一旦 fake “好心” 修正，测试就不再能验出适配器依赖了退出码。
- `--session-id <id>` 与 `-r <old> --fork-session` 也要支持：前者让测试验定 id，后者验“同历史、新 id、旧会话不变”。
- 所有子进程用 `mkdtemp` 的 HOME/PATH，本机不装 codebuddy 也能跑；fake 还应在未提供凭据文件时默认走
  “未登录臂”，这样 CI 不会偶发通过。

---

## 9. 可验证的下一步

### 9.1 立即可跑（不需要真实 codebuddy）

1. 写 `fake-codebuddy.mjs` 并按 §8 的守卫断言：**10 种** `sessionUpdate`（包括 `user_message_chunk` 与 `current_mode_update`）、
   `tool_call` **同 id 双帧**（`other` → `read|edit|execute`）、三选项权限、notification-only cancel、
   `set_model` 回显、`session/set_mode` 的白名单校验（非法值 `-32603`）、
   **`clientCapabilities:{}` 时 agent 自己执行工具**、**未登录臂（`initialize` 成功但
   `session/new` 回 `-32000`）**、回放的 `historyReplay` 边界、以及 **reject 渗到下一轮（`cancelled` + `outcome:"CANCELLED"` 但正文完整）**。
2. 用真实帧做 fixture：从 `scratch/cap.json` / `scratch/probe16.frames.jsonl` 抽 10 类各一帧，带 `class`/`provenance`/`sourceCommand`，
   与 `agy-acp-frames.jsonl` 同格式；**脱敏**掉 `traceparent`/`baggage`/hostname/**token**。
   注：两个样本的 `updates` 保存层不同——`cap2.json` 是已解包的 update（需**包回** `params.update`），
   `cap.json` 已是完整信封（`{sessionId,update,_meta}`，**不要**再包一次）；`probe16.frames.jsonl` 是原始逐行信封。
3. 版本守卫：拒绝非 `2.190.0`，读 `initialize.agentCapabilities` 断言 `loadSession:true`；**但同时要有一个
   未登录用例证明 `loadSession:true` 不等于可用**（§1.1）。
4. `IProviderAuth` 单测：只给一个临时 HOME，验证 “无凭据文件 → `authenticated:false`” 与
   “有 `auth.accessToken` → `authenticated:true, method:'oauth', email:<nickname>`”；不需要启动 CLI（§1.1）。

### 9.2 仍需真实 codebuddy 的补测（把 not-evaluated 转成 measured）

- **文件/资源类附件**：图片 block 已通（§2.1）；`type:"resource"` 等其余 block 未测，`supportsFiles` 仍 `false`。
- `thought_level` 与 `--effort` 的语义映射：已测出两侧词表不同（§3.4），但 “设了 `thought_level=high`
  在模型侧真的花更多 reasoning token” 未测；这也是 `supportsEffort` 仍为 `false` 的唯一原因。
- `kind:"accept"` 与 `allow_always` 是否真的把该工具加入会话级白名单（只测了单次的 `allow` 与 `reject`）。
- 同步器对 `memory/`、`tool-results/` 的排除是否真的足以避免误收。

### 9.3 真实 app 验收（guide §10）

隔离数据根 + 非生产端口跑真实前后端，走一遍：配好 codebuddy → 建会话并核对 app/native id 与 lifecycle →
真跑一轮含 Bash 工具 + 权限 allow → 跑一轮 reject 看 UI 是否正确区分 “被拒”与“被取消” → `session/load`
恢复看历史与下一轮 → 刷新后设置/模型仍在 → 截图 + 数据库/转写读数三方一致。

> [!CAUTION]
> 验收时**不要**动生产服务，也不要改 `~/.codebuddy/settings.json` 的 `trustedDirectories`（它已经把
> `/data/home/yale/work/claudecodeui/**` 列为可信；隔离实例要用独立 HOME）。

---

## 10. 本次调查的已知缺口（并与旧版修正对照）

**被本轮新读数推翻/纠正的旧结论（重要，不能沿用到实现）：**

- 旧 §2.4 说 `sessionUpdate` 在**顶层**——错。线上在 `params.update` 下，`cap*.json` 是探针解包后的结果（§2.4）。
- 旧 §3.3 说 headless 被拒“**没有任何机器可读的失败信号**”——错。`function_call_result.status:"incomplete"`
  与 `toolResult.error` 存在与否可判（§3.3）。
- 旧 §3.3 说 “per-run 无法让工具执行”——错。`--allowedTools Bash` 与 `-y` 都能真执行（marker 文件已落盘）。
- 旧 §6 说 `supportsSessionForking:false` 是全局——错。只有 resident 的 `session/fork` 不存在；
  CLI 的 `--fork-session` 实测可用（§3.1/§7.3）。
- 旧版完全没有覆盖**登录与凭据**，却已在 §7.2 要求实现 `IProviderAuth`；现补为 §1.1（含路径、形状、未登录行为、因果验证）。
- 旧 §2.4 说 “`user_message_chunk` 只在 `session/load` 回放里出现、live 轮次从不发” ——不成立。
  `probe16` 的 live 纯文本轮次里它就出现过（带 `historyReplay` 括号）；只是不稳定（`probe18` 三轮都没出现）。
- 旧 §3.1 说 `--resume-create-missing` “只读到帮助文本，未验行为”、“`-p` 下信号后能否续未测” ——均已实测（§3.1）。
- 旧 §4.1 的 slug 规则 “cwd 把 `/` 换成 `-`” 漏了一步：**还要去掉前导 `-`**（`/tmp/cbperm` → `tmp-cbperm`）。
- 旧 §6 说 `supportsImages:false` ——已推翻，真实图片轮已跑通（§2.1），现为 `true`。
- 旧 §9.2 把 “`set_mode` 是否存在”、“reject 后下一轮能否继续” 列为待测 ——均已实测（§2.2、§2.3）。

**一条由本轮反向纠正的“假发现”：** 中途我以为 `--allowedTools Bash` 不确定（同一 flag 一次执行一次被拒）。
复现 5 次全部执行，查因是我自己的 `-r` 续聊命令漏了 flag（§3.3.1）。这条现在反过来成了硬约束：
**per-run 的权限开关不跨进程/不跨 `-r` 继承，每次续聊必须重带。** 教训：两条相矛盾的读数先查自变量（flag 是否一致），
再怀疑被测对象。

**仍存在的缺口：**

- `usageByCategory` 已补齐一次完整读数（`probe18`：`{systemPrompt:3478, conversation:6, tools:54600, mcp:221,
  skills:39, version:1}`，`used:58344`）；仍是**单轮单模型**样本，未验证跨模型差异。
- `--serve` / `--acp-transport streamable-http` / `--sandbox` 全部**未探测**；本方案不依赖，但它们是
  真实存在的第二/第三传输面（`--serve` 还有 `--auth {password|none}`，后者能让本机任意进程执行命令）。
- `--effort` 在**每模型 `effortOptions` 之外的取值**没有测过（只在全局六值上验过“不校验”）。
- 探测期间我污染过 `~/.codebuddy.json` 与 `/tmp/cbscope1`、`/tmp/cbhome1`，已清理；
  隔离 HOME 下曾复制的凭据文件**已删除**（复核：`/tmp/cbhome-auth/.local` 不存在）。
- 探针转写留在 `~/.codebuddy/projects/` 下 **39 个** `tmp-cb*` 目录（`tmp-cbp4-*`/`tmp-cbp5`…`tmp-cbp15`、
  `tmp-cbp7-L01…L30`、`tmp-cbsid`、`tmp-cbperm`、`tmp-cbscope1/2`、`tmp-cbreject`、`tmp-cbres`、`tmp-cbmcp2`、
  `tmp-cbmx*`、`tmp-cbverbs`、`tmp-cbcap*`、`tmp-cbab`、`tmp-cbcn`、`tmp-cbdet`、`tmp-cbhl`、`tmp-cbnocaps`、
  `tmp-cbpN2`、`tmp-cbvendor`、`tmp-cbhome-auth`），以及三个探针工作目录 `/tmp/cbperm`、`/tmp/cbdet`、`/tmp/cbsid`
  （均未删，作测量痕迹）。
  **注意 slug 取前导 `-`**：`/tmp/cbperm` → `tmp-cbperm`。清场时按 `~/.codebuddy/projects/tmp-cb*` 一把收即可。
- 调查过程中我的探针在 `~/.codebuddy/sessions/` 留下过孤儿进程记录；本轮已 `kill -TERM` 清理，
  现无残留 `codebuddy --acp` 进程。

---

## 11. M0 落地：fixture、fake 与契约测试（2026-12-10）

本节把上面的实测固化成一个**可复跑**的离线契约。它不新增任何生产模块，也不改变 §7 的集成方案；
它是 M1..M5 的输入：后续任务直接引用下列文件，而不是重新猜协议。

### 11.1 产物

| 文件 | 内容 |
| --- | --- |
| `server/modules/providers/tests/fixtures/codebuddy-acp-frames.jsonl` | 39 条 ACP 帧（请求、响应、通知）。含全部 **10 类** `sessionUpdate`、同一 `toolCallId` 的两帧 `tool_call`、三选项权限请求与 reply、`session/cancel` 的通知形态与带 id 的 `-32601`、`set_mode` 的三种响应、`set_model` 的未知 id 回显、未登录 `-32000`、`historyReplay` 边界、`terminal/*` 委托四连、`session/fork` 的 `-32601`、`session/resume` 缺 `cwd` 的 `-32602` |
| `server/modules/providers/tests/fixtures/codebuddy-headless-events.jsonl` | 10 条 headless 记录：`result` 行、`function_call`（`arguments` 是 JSON 字符串）、`function_call_result` 的 completed 与 incomplete 两臂、user/assistant `message`、`reasoning`、`file-history-snapshot`，以及 `probe7` 记录的 stream-json 类型序列 |
| `server/modules/providers/tests/fixtures/fake-codebuddy.mjs` | 只实现 §8 列出的 measured 动词的 fake CLI；默认**未登录**臂（无凭据文件时） |
| `server/modules/providers/tests/helpers/fake-codebuddy-executable.ts` | 临时 HOME + 只含 `node` 的私有 PATH 沙箱、`--version` 版本守卫、ACP transport（自动答复权限与 terminal/fs 请求） |
| `server/modules/providers/tests/codebuddy-contract.test.ts` | 27 条契约用例；离线、可在一台没装 codebuddy 的机器上全绿 |

每一条 fixture 记录都带 `class`、`direction`、`codebuddyVersion:"2.190.0"`、`provenance`、`sourceCommand`。
`provenance` 以 `measured` 开头，并注明来源是 `scratch/probe16.frames.jsonl`、`scratch/cap.json` 还是某个
`.log` 的逐字 JSON 行。直接由日志恢复的帧（`set_mode` 缺 `modeId`、`set_model` 回显、`cancel` 带 id、
`fork`、`resume` 缺 `cwd`）在 `provenance` 里写明了出处；`session/request_permission` 与 `terminal/*`
的 JSON-RPC id 是重建的（捕获只存了 `params`），也在 `provenance` 里写明。

### 11.2 脱敏口径

fixture 只保留协议形状，不保留任何运行现场标识：

- 删除 `traceparent`、`baggage`、`codebuddy.ai/traceparent` 全部键（`grep -c 'accessToken\|traceparent\|baggage'` = 0）；
- `sessionId` / `messageId` / `userMessageId` / `requestId` / `traceId` / `toolCallId` 全部替换为**确定性**的
  fixture 值（同一原值映射到同一假值，所以跨帧关系仍在，但不指向真实会话）；
- `cwd` 与 `/home/yale/...` 路径改写为 `/tmp/codebuddy-fixture`；
- 不含真实 hostname、账号昵称或凭据路径。

### 11.3 fake 的守卫（每条都对应上面的 measured 读数）

- **未登录臂**：`initialize` 照常成功并声明 `loadSession:true`；`session/new`/`load`/`resume` 回
  `-32000 "Authentication required"` + `data.category:"auth"`。headless `-p` 在未登录时 `exit 0`、
  stdout 空、stderr 一行。测试同时断言「握手看起来可用」为真、「会话实际可用」为假，删掉该用例会让
  「握手即可用」这个错误判断重新通过。
- **信封**：所有 `session/update` 都是 `{"method":"session/update","params":{"sessionId":…,"update":{…}}}`；
  测试逐帧断言 `params.update` 存在，禁止裸 `{sessionUpdate:…}`。
- **cancel**：通知形态无 `id` → 取消进行中的轮次（`stopReason:"cancelled"`，`_meta` 无 `outcome` 键）；
  带 `id` 的请求形态 → `-32601`，且**不取消任何东西**（测试在同一轮次先后发出两种形态）。
- **权限三选项**：`allow_always` / `allow` / `reject`；reject 后本轮 `cancelled`+`PERMISSION_DENIED`，
  下一轮正文完整但 `cancelled`+`CANCELLED`，第三轮回到 `end_turn`+`SUCCESS`（非粘性）。
- **`set_mode` vs `set_model`**：`{modeId:"plan"}` 接受并只发 `current_mode_update`；`{mode:"plan"}` 是
  `-32602`（字段名是 `modeId`）；白名单外是 `-32603` 且当前值不变；`set_model` 对未知 id 也回显。
- **默认 `clientCapabilities:{}`**：agent 自己执行工具，结果落 `tool_call_update.rawOutput`，**没有**
  `terminal/*` 帧；只有显式声明 `terminal:true` 时才出现委托四连（测试两臂对照）。
- **`session/load` vs `session/resume`**：`load` 在 `historyReplay:"start"` 与 `"end"` 之间回放
  `user_message_chunk`；`resume` 不回放任何历史，且结果键集合与 `load` 不同。
- **live 轮次的 `user_message_chunk`**：fake 在带 `FAKE_CODEBUDDY_REPLAY` 的轮次里把它包进 `historyReplay`
  括号发出，钉住「按边界去重、不按出现位置过滤」。
- **退出码逆守卫**：未登录与 SIGTERM 中断 headless 轮次都 `exit 0` 且无输出；只有 SIGKILL 给出
  `signal:"SIGKILL"`。
- **版本守卫**：`2.190.0` 放行；`2.189.9` 与空版本被 `assertMeasuredCodebuddyVersion` 以可读错误拒绝，
  不静默降级。
- **headless 形状**：`--output-format json` 输出转写记录数组（`result` 行 `subtype:"success"`、
  `session_id`、`usage`、`permission_denials`）；`--session-id` 生效；`-r --fork-session --session-id`
  产生新 id 且旧会话不变；stream-json 双轮保持 `probe7` 记录的类型序列。

### 11.4 仍未闭合（not-evaluated，不得当成已支持）

- **文件/资源类附件**：只有 `type:"image"` 一种 block 实测可用；`resource`/文件 block 未测，
  `supportsFiles` 保持 `false`。（fixture 与 fake 都不声明文件附件能力。）
- **`thought_level` 的真实 reasoning 花费**：`--effort` 与每模型 `effortOptions` 的词表/不校验已测，
  但「设成 high 是否真的多花 reasoning token」没有读数，`supportsEffort` 保持 `false`。
- **`allow_always` 的会话级白名单效果**：只测过它与 `allow`/`reject` 的选项形状；fake 用一个
  会话内 `autoApprove` 标志模拟，**这不构成对真实白名单语义的证明**。
- **同步器对 `memory/` 与 `tool-results/` 的排除是否足够**：无端到端读数；M1..M5 的同步器实现必须
  自己验证，不能引用本文件当证据。
- **`--serve` / `--acp-transport streamable-http` / `--sandbox`**：仍未探测。

### 11.5 复跑

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/codebuddy-contract.test.ts
```

测试只读 fixture、spawn fake，所有子进程使用 `mkdtemp` 的 HOME 与只含 `node` 的私有 PATH；
同一 PATH 下 `command -v codebuddy` 为空——本机是否安装真实 codebuddy 不影响结果。

### 11.6 M5 真实 app 验收读数（2026-12-10，AC-492）

**环境。** 隔离实例的数据根是 `<worktree>/tmp/codebuddy-real-app-acceptance/run-1796894958018`，
独立 `HOME` / `CLOUDPIT_HOME` / `DATABASE_PATH` / XDG 根；端口 `2867`（OS 分配的临时端口，非生产）；
真实 `codebuddy 2.190.0`。凭据文件从真实
`~/.local/share/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info`
**复制**进隔离 HOME（0600），真实的 `~/.codebuddy/settings.json` 与 `trustedDirectories` 未改动。

**实测链（`tmp/codebuddy-real-app-acceptance/evidence.json` 是原始读数）：**

- 会话创建：app id `f2b7a8a6-3fa4-4e46-bdb1-525a1252b22d`，native id
  `01a25f49-4fba-7626-ad99-b55a7135d911`，`lifecycle_mode:"resident"`；侧栏会话菜单读作
  resident（有 **Close resident mode**，无 **Convert to resident**），并提供
  **Copy CodeBuddy session ID**。
- allow 轮：真实 Bash 工具 `echo <marker>`，权限卡选 **Allow once** 后执行，输出回到界面。
- reject 轮：真实 Bash 工具 `touch <marker>`，权限卡选 **Deny**；界面把该行渲染为
  `touch …` + `Error` + **`Permission denied for tool: Bash`**，不是「会话已取消」。
- reject 后一轮：正文完整可见（`AFTER_REJECT_*`），说明被拒的是工具而非下一轮。
- `session/load`：关闭 resident host 后再发一轮，host 重新 `session/load` 同一 native 会话，
  native id 不变，`AFTER_LOAD_*` 正常返回。
- 刷新：页面 reload 后历史仍可见，composer 仍是 CodeBuddy；Settings → Agents 仍列出 CodeBuddy。
- 三方一致：UI 复制出的 id = 孤立 DB 的 `provider_session_id` = jsonl 文件名 =
  `01a25f49-4fba-7626-ad99-b55a7135d911`；同步器把同一路径写进 `sessions.jsonl_path`，
  转写 31 行，slug 由**会话项目目录**（不是服务器 cwd）产生。DB 的 `sessions.model` 是
  provider 默认 `hy4std`，刷新后不变。
- 清理：关闭实例 3 s 后两个 resident ACP pid（`853397`、`870722`）均消失；
  `preRunAcpPids` 与 `postRunAcpPids` 都是空。
- 截图：`tmp/codebuddy-real-app-acceptance/screenshots/run-1796894958018-{01-session-created-id-and-lifecycle,
  02-allow-round,03-reject-round,04-session-load-round,05-settings-after-refresh}.png`。

**验收期间发现并修掉的两个接线缺口（本任务内）：**

1. **HTTP provider 门没有 codebuddy**：`parseProvider` 只接受五个既有 provider，
   `POST /api/providers/sessions {provider:"codebuddy"}` 返回 400 `UNSUPPORTED_PROVIDER`，
   真实 app 连会话行都建不出来。补上枚举项。该文件在 `providerNameBranches` 棘轮里，
   但该维度只数 `claude|codex|cursor|opencode`（agy/codebuddy 不在词表），读数不变。
2. **spawn cwd 未透传**：resident host 用服务器自身 cwd 启动 `codebuddy --acp`，转写落到
   **安装目录**的 slug（`…/projects/data-home-yale-work-claudecodeui-worktrees-…/`），
   `sessions.jsonl_path` 一直为 `null`、刷新读不到历史。改为把会话项目目录作为子进程 cwd 后，
   转写落到项目 slug 并被同步器索引（见上）。验收前实测：旧树 `jsonl_path=null`；修复后
   `jsonl_path=<项目 slug>/01a25f44-….jsonl`。

**仍是 not-evaluated（不得当成已支持；本任务不把它们改成 true）：**

- 文件/资源类附件：只有 `type:"image"` 一种 block 实测可用；`resource`/文件 block 未测，
  `supportsFiles` 保持 **false**。
- `thought_level` / `--effort` 的真实 reasoning 花费：无读数，`supportsEffort` 保持 **false**。
- `allow_always` / `kind:"accept"` 是否真的写入会话级白名单：本轮只测单次 allow/reject。
- 同步器对 `memory/`、`tool-results/` 的排除是否足够：本轮无端到端读数。
- **运行期模型目录仍未落盘（本次新增缺口）**：`session/new` 返回的 `models.availableModels`
  没有被 `recordAvailableModels` 记录（该里程碑内没有调用点），因此 composer 没有模型列表、
  模型选择无法在 UI 上验收；DB 的 `sessions.model` 只是 provider 默认 `hy4std`。不冒充已支持。

**复跑：**

```
CODEBUDDY_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
```

没有 `CODEBUDDY_ACCEPTANCE=1` 或未登录时，真实 app 那一条 arm 以
`not-evaluated (待外部): <原因>` 跳过；capability/route/prerequisite 三条仍会执行。

### 11.7 跨会话发送、消息队列与空闲唤醒（2026-12-12，真实 CodeBuddy 2.190.0）

本节纠正一个能力词汇问题：§11.6 证明 native session ID 能被另一进程 `session/load`，只说明**可恢复**，不说明它是另一个会话可投递的**地址**。以下实验均在复制有效凭据的隔离 HOME、临时 cwd 和真实 `codebuddy --acp` 上运行。

#### 普通 ACP 会话：可恢复，不可按 native ID 发消息

命令：

```bash
CODEBUDDY_RESIDENT_FEATURES_REAL=1 npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/codebuddy-resident-features.test.ts
```

9/9 通过，关键读数：

- 第二个 PID 对同一 native session 执行 `session/load`，回放 9 帧并读到第一轮 nonce；`session/resume` 也成功。
- 会话完成后空闲 6 秒，没有任何 method frame 或 `session/update`，因此普通 resident 会话不会无事件自唤醒。
- 第一条 prompt 执行 `sleep 10` 时并发第二条 `session/prompt`：第二条返回 `end_turn`，但没有 `userMessageId`，忙窗口内也没有第二条 nonce；它没有进入下一轮队列。
- `session/steer` 存在，但只改变当前活跃 turn，不是空闲跨会话投递。
- `session/get_message_queue`、`session/enqueue_message`、`session/remove_queue_item`、后台任务、停止任务与 remote-control 候选方法全部返回 `-32601`。

所以普通 CodeBuddy native session ID 不能发布为 Cloudpit 的 `address`；能力表若用 `addressable` 表示“可被另一执行上下文投递”，这里必须是 false。恢复能力应由独立字段表达。

#### Agent Teams：team-scoped mailbox 实测有忙时排队和空闲唤醒

开启 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=1` 后，用 `TeamCreate` 创建隔离 team，spawn 名为 `receiver` 的 detached teammate。实验发送两个唯一 nonce：

| 时间（UTC） | 事件 |
| --- | --- |
| 08:12:35.664 | `receiver` 为 `running/working`，初始 task ID `agent-f603…` |
| 08:12:39.585 | leader 的 `SendMessage` 把 `CB_BUSY_MXK4ZQBY` 写入 receiver inbox |
| 08:12:40.325–52.329 | receiver 执行 `sleep 12` |
| 08:12:52.343 | sleep 结束后，busy nonce 才作为 receiver 的下一段输入出现 |
| 08:12:54.877 | receiver 精确回执 busy nonce |
| 08:12:58.992 | receiver 进入 `completed/idle` |
| 08:13:08.701 | leader 向 idle receiver 发送 `CB_IDLE_MXK4ZQBY` |
| 08:13:08.702–.703 | receiver 从 `starting` 进入 `running/working`，task ID 变为 `agent-6ba3…` |
| 08:13:11.158 | 新 turn 精确回执 idle nonce |
| 08:13:20.159 | `shutdown_request` 使成员进入 `terminated/idle` |

ACP 同时给出 17 条 `codebuddy.ai/teamUpdate` 与 109 条 `codebuddy.ai/memberEvent`，因此这不是模型自述：状态切换、inbox 投递和两个不同 task ID 都来自协议事件。

边界同样明确：

- `SendMessage` 的 recipient 是同一 team 中的**成员名**，不是 UUID，也不是任意顶层 CodeBuddy 会话。
- 忙时队列是内部 inbox；ACP 没有查询、撤回或重排它的 RPC。
- 空闲唤醒需要一条 team message；没有消息时普通会话不会自己启动 turn。
- `A2ASendMessage` 是另一套面向已配置远端 A2A agent 的异步任务协议；本机没有可用 A2A agent，本轮未做真实投递，不能算作本地 session addressing。

Cloudpit 当前默认把 `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS` 钉为 `0`，只有显式 `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1` 才打开。原因不是上游原语不存在，而是 Cloudpit 尚未把 `teamUpdate`、`memberEvent`、teammate transcript ownership 与 wake turn 纳入对象模型。正式接入前，普通菜单不得把 CodeBuddy native ID 暴露为“复制地址”；若以后支持 Teams，应发布带 scope/lifetime 的 team member 地址对象，例如 `teamName/memberName`。
