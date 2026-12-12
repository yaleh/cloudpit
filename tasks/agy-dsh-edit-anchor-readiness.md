---
id: agy-dsh-edit-anchor-readiness
title: 核实 agy/dsh 编辑锚点与 rewind 可行性，具备条件才翻 supportsMessageEditing
status: ready
labels:
  - gap
  - investigation
  - agy
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

codebuddy 的编辑重发有隐藏 CLI 控制面（`--resume-session-at` / `--rewind-files` / stream-json `rewind`），磁盘截断靠 `truncateCodebuddyTranscriptAtUserMessage` 单独完成（见 `tasks/codebuddy-edit-resend-rewind.md` Evidence）。agy/dsh 目前没有等价读数：ACP 契约里 dsh 只有 `session/new/list/resume/close/set_config_option/prompt` + `session/cancel`，`session/load` 未注册；docs/proposals 中 grep checkpoint/rewind 无结果。

实测结论（2026-12-12）：见 Evidence。agy 1.5.29 的 ACP 确有 `session/fork`（turn-boundary branch，真实截断会话），但 fork point 是 provider step id、fork 出的 transcript_full 缺继承前缀，且 app 按 M1 从不读 agy SQLite ⇒ 不存在可安全 reload 的 user-message 级 rewind；dsh 0.2.2-rc.5 没有 `session/load`/`session/fork`，journal append-only 无 rewind 事件。两者 `supportsMessageEditing` 保持 false，用户可达性交给 `chat-edit-as-new-fallback`。

## AC

- [x] 实测确认 agy 与 dsh 各自是否存在可定位到 user message 的回退/截断机制（ACP 方法、CLI 隐藏参数、journal checkpoint 事件），给出逐字读数或明确「not-evaluated/不存在」。— 已完成：agy `session/fork` 逐字读数与截断读数见 `docs/proposals/agy-provider-integration.md` §10；dsh `-32601` 与 journal 样本见 `docs/proposals/dsh-provider-integration.md` §10。
- [x] 若存在：给历史 user 行写 `transcriptAnchorId`，实现 `resolveEditAnchor` 与安全的 `rewindSession`（磁盘截断 + binding 替换 + resident host 重开），并通过真实 reload 断言旧行消失。— 条件分支未触发：agy 的 fork 不是可在现有 read face 安全 reload 的 user-message rewind（fork point 非 app anchor；forked transcript_full 缺前缀；补写私有日志越过 M1 读面边界），dsh 没有该方法；按 AC3 分支承接，未翻 capability、未伪装实现。
- [x] 若不存在：保持 `supportsMessageEditing:false`，在文档中写明理由，并把用户可达性交给 `chat-edit-as-new-fallback`。— 已落地：capability 保持 false（agy/dsh 两行注释记录实测理由）；两份 proposal 写明读数与结论；handoff 到 ready 的 `chat-edit-as-new-fallback`。
- [x] 负控制：未证明磁盘截断就翻 true 时，reload 断言必须红。— 已落地：`provider-capability-truth-drift.test.ts` 的 capability↔facet 闸门（单翻 true 无 facet、或加 anchor 无磁盘截断都会红）＋ `chat-edit-send.test.ts` 断言 agy/dsh 编辑请求回 `EDIT_NOT_SUPPORTED`、不启动 run、不发 `history_truncated`，旧行仍在。

## DoD

贴 agy/dsh 的 CLI/ACP 实测命令与输出、journal 行样本、结论（支持/不支持 rewind）与截图；不接受「按钮出现」作为达成。

## Touches

- tasks/agy-dsh-edit-anchor-readiness.md (self)
- server/modules/providers/list/agy/acp/agy-acp-connection.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/websocket/services/dispatch/chat-edit-preparation.service.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/provider-capability-truth-drift.test.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- docs/proposals/agy-provider-integration.md
- docs/proposals/dsh-provider-integration.md

## Evidence

### 1. 环境与探针

- agy：真实 `agy 1.5.29`（`/home/yale/.local/bin/agy`，`agy --version` → `1.5.29`）。官方 OAuth 路由当轮 quota 到期（`⚠ Individual quota reached … Resets in 41h37m`），真实轮次改用本机 gateway profile：child env `AGY_ACP_ENABLE_GATEWAY_AUTH=1`、`AGY_LLM_GATEWAY_URL=http://127.0.0.1:26510`、`AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`，secret 只进 child env（未写入 argv/日志）；显式 `authenticate {methodId:"gateway"}` 后 `session/set_model {modelId:"v4.1flash"}`，两轮真实 prompt 成功。
- dsh：真实 `@deepseek-ai/dsh@0.2.2-rc.5`，一次性 `HOME` + `DSH_HOME`，`npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile acp --patch <compression-none patch>`；无真实 DeepSeek 凭据，只驱动 ACP 方法层（不伪造 prompt 轮次）。
- 所有一次性 ACP 进程在探针结束时 `session/close`，未改动用户正常会话。

### 2. agy：协议有 fork，但不是 app 可安全 reload 的 user-message rewind

逐字读数（完整表格与命令见 `docs/proposals/agy-provider-integration.md` §10）：

- `initialize` 的 `agentCapabilities.sessionCapabilities` = `{"resume":{},"close":{},"load":{},"list":{},"additionalDirectories":{},"fork":{}}`。
- 实时 assistant 帧带顶层 `messageId`：`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"AL"},"messageId":"step-1"}`（第二轮 `step-3`）。
- fork 形状：扁平 `_meta:{"jetbrains.air.fork":{messageId:"step-1"}}` 被忽略（新 `.db` steps=4，未截断）；嵌套 `_meta:{jetbrains:{air:{fork:{messageId:"step-1"}}}}` 才生效（steps=2，只保留第 1 轮）。未知 `step-999` → `-32602 … has no step 999 to fork at`；畸形 `abc` → `-32602 fork point message "abc" is not a message of this agent`。
- 截断效果：fork at `step-1` 后新会话继续 prompt，模型只记得 `ALPHAONE, GAMMATHREE`（`BETATWO` 已掉出上下文）。即协议层确有 turn-boundary branch + 新会话磁盘截断。
- 但不是 app anchor：fork point 是 provider step id，app 持久 user 行只归一化为 `agy-user-<stepIndex>`、实时 user 帧不带 `messageId`；fork 出的 `brain/<forkId>/.system_generated/logs/transcript_full.jsonl` 从 `step_index` 2 开始（继承 0/1 只在 SQLite `.db`），而 app history 读 `transcript_full.jsonl` 且 M1 明确从不读 agy SQLite（`agy-session-synchronizer.provider.ts` 边界）。实测可以手工把旧行 seed 进新 transcript 再追加新轮（rows=4：0/1 + 2/3），但这要求 app 写 agy 私有日志目录并依赖 `step-N` 编号，既未证明跨版本安全，也越过 M1 读面边界。
- 结论：**不存在**一个在现有 app 读面下可安全 reload 的 user-message 级 rewind ⇒ `supportsMessageEditing:false`，handoff `chat-edit-as-new-fallback`。

### 3. dsh：没有 fork/load/rewind

逐字读数（完整表格见 `docs/proposals/dsh-provider-integration.md` §10）：

- `initialize`：`agentCapabilities.sessionCapabilities={"close":{},"list":{},"resume":{}}`；`agentInfo={"name":"deepseek-harness-acp","version":"0.0.1"}`。
- `session/load` → `{"code":-32601,"message":"\"Method not found\": session/load"}`；`session/fork` → `{"code":-32601,"message":"\"Method not found\": session/fork"}`；`session/resume`（活跃会话）→ `-32602 session is already active`（close 后恢复**同一** id，不是截断）。
- journal 样本（`<DSH_HOME>/sessions/--<cwd>--/<id>/session.v4.jsonl` 前 4 行逐字）：
  `{"type":"session","version":4,"id":"cdb31e02-…","createdAt":1797054473111,"cwd":"/tmp/agy-dsh-probe-2685870","isSeeded":false,"delegationDepth":0}`
  `{"type":"permission/preset","seq":0,"time":1797054473116,"data":{"preset":"workspace-write"}}`
  `{"type":"sandbox/mode","seq":1,"time":1797054473118,"data":{"mode":"workspace-write"}}`
  `{"type":"approval/policy","seq":2,"time":1797054473118,"data":{"policy":"ask"}}`
- 已发布包 `docs/subsystems/session.md` / `docs/persistence-schema.json` 的事件表没有 rewind/truncate；`compaction/start|summary|end` 是 log-only 压缩事务，`session/end-seed {inherited:true}` 是库内 `buildForkSeed` 的 seed 边界，均非 ACP 客户端动词。
- 结论：**不存在** ⇒ `supportsMessageEditing:false`，handoff `chat-edit-as-new-fallback`。

### 4. 判据与门

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-capability-truth-drift.test.ts` → `tests 7 / pass 7 / fail 0`（新增 (5)(6)(7)：capability↔facet 闸门与两条负控制）。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts` → `tests 14 / pass 14 / fail 0`（新增 agy/dsh 编辑拒绝臂）。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-capability-and-login.test.ts server/modules/providers/tests/dsh-frontend.test.ts server/modules/providers/tests/agy-resident-only-frontend.test.ts` → `tests 15 / pass 15 / fail 0`。
- `npm run typecheck` → exit 0（`tsc --noEmit` × 3 个 tsconfig 均通过）。

### 5. 负控制细节

- `provider-capability-truth-drift.test.ts`：对注册表逐 provider 检查——`supportsMessageEditing:true` 必须有 `resolveEditAnchor`，且没有 `rewindSession` 时必须属于实测 resume-anchor consumer（当前仅 `claude`）。agy/dsh 的真实 facet 均缺失且 flag=false；把任一单翻 true ⇒ “no resolveEditAnchor” 红；给 agy 加 anchor 但不加磁盘截断 ⇒ “no rewindSession” 红。
- `chat-edit-send.test.ts`：agy/dsh 的 `chat.edit-send` 回 `EDIT_NOT_SUPPORTED`，`runs.length===0`、无 `run` 事件、无 `history_truncated` 帧 ⇒ 旧 transcript 不变；任何“翻 true 后 reload 旧行消失”的断言都会红。
- 页面截图：本任务的正确结论是能力必须保持 false（不渲染编辑入口），页面读数没有超出 capability row；未用「按钮不出现」冒充独立达成，也未伪造真 rewind 截图。前端门由 `src/modules/chat-session/hooks/useChatProviderState.ts` 的 `supportsMessageEditing` 读取路径与 `dsh-frontend.test.ts` 钉住。

### 6. Handoff

- `chat-edit-as-new-fallback`（status: `ready`）承接用户可达性：显式「编辑为新消息」+ 标注旧上下文仍保留，不调用 `chat.edit-send`、不声称截断。本任务不修改该 UI。

该轴仍暗,理由:本任务只做 agy/dsh 编辑锚点可行性实测与 capability 守卫，未声明 archguard L_D/L_G 判据面，因此没有深轴读数。

## Blocker

**2026-12-12T06:13:51.051Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 16927713 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：6c92f2a4-d8a6-478a-b13c-8cbc33f00f07
