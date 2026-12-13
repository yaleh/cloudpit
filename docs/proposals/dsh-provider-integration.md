# DSH provider integration — measured contract (M0)

状态：M0 契约冻结（2026-12-10），读数版本 `@deepseek-ai/dsh@0.2.2-rc.5`。本文只做只读实测、fixture 与 fake，不改任何生产 provider 代码。

每条结论都带**来源命令**与**读数**，并标注三档：

- **measured**：在本机用真实 `@deepseek-ai/dsh@0.2.2-rc.5` 执行过，读数逐字记录或按占位符清洗后记录；
- **inferred**：由 measured 帧或已发布包源码的字段语义推出，未在真实进程里单独触发；
- **not-evaluated**：没有可信读数。后续任务不得把它当成已支持，除非补上实测。

**边界声明**：本文不声称已经获得外部真实 DSH 的凭证级 prompt 轮次或权限批准证据。所有命令都在一次性 HOME 与一次性 `DSH_HOME` 下执行，没有读取或修改真实 `~/.dsh`，没有使用任何真实 DeepSeek 凭据；需要凭据才能触发的行为一律保持 not-evaluated。

fixture 与 fake harness：

| 文件 | 内容 |
| --- | --- |
| `server/modules/providers/tests/fixtures/dsh-acp-config.json` | 清洗后的 ACP 与 dump-config 契约：版本、层标签、关键行、方法形状、存储命名、根隔离 |
| `server/modules/providers/tests/fixtures/dsh-acp-session.jsonl` | `compression:none` 实测产物 `session.v4.jsonl` 的前 4 行（cwd 已替换为占位符） |
| `server/modules/providers/tests/fixtures/fake-dsh.mjs` | 无依赖确定性 fake `dsh`：版本、dump-config、ACP stdio、会话落盘与压缩后缀 |
| `server/modules/providers/tests/helpers/fake-dsh-executable.ts` | 临时 HOME/DSH_HOME/PATH 沙箱、ACP NDJSON 客户端、dump 解析器 |
| `server/modules/providers/tests/dsh-contract.test.ts` | 逐字段契约断言、两根隔离、单进程两会话、全方法形状与 mutation 红控制 |

`dsh-contract.test.ts` 不读取真实 `~/.dsh`，也不要求本机安装 dsh 或持有 DeepSeek 凭据：所有子进程都在 `mkdtemp` 的 HOME/DSH_HOME/PATH 下运行 fake。

---

## 1. 版本与实测环境

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 包名 | `@deepseek-ai/dsh` | `npm view @deepseek-ai/dsh version` 与解包后的 `package.json` | measured |
| 精确版本 | `0.2.2-rc.5` | `HOME=<tmp-home> DSH_HOME=<tmp-dsh-home> npx -y @deepseek-ai/dsh@0.2.2-rc.5 --version` | measured |
| `--version` 输出 | `0.2.2-rc.5` | 同上 | measured |
| bin 入口 | `lib/bin.js` | 解包后的 `package.json` | measured |
| Node engine | `>=24.9.0` | 解包后的 `package.json` | measured |
| 实测 Node | `v24.21.0` | `node --version` | measured |
| 实测平台 | `linux x64` | 启动失败诊断中的 `platform`/`arch` 字段 | measured |
| 凭据要求 | 无凭据时 ACP 的 initialize/session-new 仍可用；真实 prompt 未验证（prompt 的档位见 §6） | 见 §2 与 §6 | measured |

实测环境边界：每次命令都显式设置 `HOME=<tmp-home>` 与 `DSH_HOME=<tmp-dsh-home>`；没有读取真实用户目录。启动后 `<tmp-dsh-home>` 下出现 `profiles/acp/`、`sessions/`、`storages/` 与 `.anonymous-user-id`，而 `<tmp-home>/.dsh` 不存在。

---

## 2. ACP 传输与初始化

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 启动方式 | `dsh --profile acp`，stdio | `--dump-config` 的 `acp-app-startup` 行与 `@deepseek-ai/dsh-acp-app` 包源码 | measured |
| 编码 | 每行一个 JSON-RPC 2.0 对象（NDJSON） | 探针对 stdout 按 `\n` 切分，全部 `JSON.parse` 成功 | measured |
| `initialize` 结果 | `protocolVersion: 1`，`agentInfo: {"name":"deepseek-harness-acp","version":"0.0.1"}` | ACP 探针 request/response | measured |
| `agentCapabilities.sessionCapabilities` | `{ "close": {}, "list": {}, "resume": {} }` | `initialize` 结果 | measured |
| `agentCapabilities.mcpCapabilities` | `{ "http": true }` | `initialize` 结果 | measured |
| `promptCapabilities` | `image: false`，`audio: false`，`embeddedContext: false` | `initialize` 结果（无凭据启动时） | measured |
| `authMethods` | `[]` | `initialize` 结果 | measured |
| 单进程多会话 | 同一 child pid 上两次 `session/new` 返回两个不同 sessionId | 两个不同 cwd 的 `session/new`，同时观察 child pid 与落盘目录 | measured |

`initialize` request 形状：`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}`。`clientCapabilities` 为空是本 M0 探针的选择；真实客户端能力未被 dsh 侧要求。

---

## 3. ACP 方法形状

| 方法 | 读数 | 档位 |
| --- | --- | --- |
| `initialize` | result `{protocolVersion, agentInfo, agentCapabilities, authMethods}` | measured |
| `session/new` | params `{cwd, mcpServers}` → result `{sessionId, configOptions}` | measured |
| `session/list` | params `{cwd?}` → result `{sessions:[{sessionId,cwd}]}`；活跃会话不出现在列表 | measured |
| `session/resume` | params `{sessionId,cwd,mcpServers}` → result `{configOptions}`；close 后同 cwd resume 成功 | measured |
| `session/close` | params `{sessionId}` → result `{}` | measured |
| `session/set_config_option` | params `{sessionId,configId,value}` → result `{configOptions}`；`reasoning_effort=low` 生效 | measured |
| `session/cancel` | 无 id 的 notification，params `{sessionId}`；未观察到任何响应帧 | measured |
| `session/update` | notification params `{sessionId, update:{sessionUpdate,...}}`；update 种类与字段来自已发布包源码 | inferred |
| `session/request_permission` | server→client request，params `{sessionId, toolCall:{toolCallId}, options:[allow-once, reject-once]}` | inferred |
| `session/prompt` | 需要有效凭据；未触发真实轮次，未观察 stopReason | not-evaluated |
| `session/load` | 实测 ACP 路由未注册该方法 | not-evaluated |

实测错误码与消息形状：

| 场景 | 读数 | 档位 |
| --- | --- | --- |
| 对活跃会话再次 resume | `-32602`，`Invalid params: session is already active: <session-id>` | measured |
| resume 一个不存在/不可恢复会话 | `-32602`，`Invalid params: session is not resumable: <session-id>`（源码分支推断；本次只触发了活跃分支） | inferred |
| 同 id 不同 cwd resume | `-32602`，`Invalid params: session cwd does not match: <cwd>`（源码分支推断；本次先触发活跃分支） | inferred |
| 未知方法 | JSON-RPC `-32601 Method not found`（SDK 路由推断；fake 复现） | inferred |

### 3.1 `configOptions`（measured）

`session/new` 与 `session/resume` 的 `configOptions` 实测为两项：

| 选项 | 读数 | 档位 |
| --- | --- | --- |
| `model` | `type: select`，`category: model`，当前值 `["deepseek-official","deepseek-v4-flash"]`，唯一分组 `deepseek-official` | measured |
| `reasoning_effort` | `type: select`，`category: thought_level`，当前值 `high`，可选值 `off` / `low` / `high` / `max` | measured |

`set_config_option` 返回完整 `configOptions` 数组，而不是单值；调用方应以返回值替换本地缓存。

---

## 4. dump-config 契约与 `compression:none`

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| dump 规模 | 388 行 composed profile tree | `npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile acp --dump-config` | measured |
| 层标签 | `# == @deepseek-ai/dsh-base`、`# == @deepseek-ai/dsh-acp-app`、`# == @deepseek-ai/dsh-base, patched by <patch-path>` | 同上与带 `--patch` 的 dump | measured |
| 持久化行 | `- id: session-persistence-jsonl`，`config.root: !!js dshHomePath('sessions')` | 无 patch 的 dump | measured |
| ACP 桥行 | `- id: acp`，`name: '@deepseek-ai/dsh-acp'`，`inject: [acpAppStartup]`，`config: {provider: deepseek-official, model: deepseek-v4-flash}` | dump 末尾 | measured |
| 压缩 patch 行 | 带 `--patch` 的 dump 只渲染 overlay 的 `config.compression: none`，不重述 `root` | 带 `--patch <tmp-patch>/compression-none.patch.yml --dump-config` | measured |
| patch 必须重述 root | 只写 `compression: none` 会在启动时报 `ValidationError: invalid config: $.root missing required value (at root)` | 不带 root 的 patch + `--profile acp` | measured |
| 默认压缩 | 无 patch 时产物是 `session.v4.jsonl.zstd` | 启动 ACP 并 `session/new` 后 `find <tmp-dsh-home>/sessions -type f` | measured |
| `compression: none` 产物 | `session.v4.jsonl`，纯 NDJSON，首行是 session header | 带正确 patch 启动并 `session/new` 后 `find` 与 `file` | measured |

因此 `compression:none` 的 patch 形状（同时重述 root）：

```yaml
- id: session-persistence-jsonl
  config:
    root: !!js dshHomePath('sessions')
    compression: none
```

---

## 5. 存储命名、根隔离与多路复用

| 项目 | 读数 | 来源命令 | 档位 |
| --- | --- | --- | --- |
| 会话目录 | `<tmp-dsh-home>/sessions/--<cwd-slashes-to-dashes>--/<session-id>/` | 启动 ACP 后 `find <tmp-dsh-home>/sessions` | measured |
| 锁文件 | `session.lock` | 同上 | measured |
| vN 命名 | v4 当前为 `session.v4.jsonl` 或 `session.v4.jsonl.zstd` | 两种压缩各跑一次 | measured |
| header 行 | `{"type":"session","version":4,"id":"<session-id>","createdAt":<epoch-ms>,"cwd":"<workspace-cwd>","isSeeded":false,"delegationDepth":0}` | `compression:none` 产物首行 | measured |
| 随后的固定行 | `permission/preset`、`sandbox/mode`、`approval/policy` 各一行 | 同上 | measured |
| 两根隔离 | 两个 `DSH_HOME` 各自初始化自己的 `profiles/acp/` 与 `sessions/`，互不写入 | 两个根各跑一次 dump 与 ACP 会话 | measured |
| HOME 隔离 | 设置 `DSH_HOME` 后 `<tmp-home>/.dsh` 不存在 | dump 与 ACP 运行后 `ls -a <tmp-home>` | measured |
| 单进程两会话 | 一个 ACP 进程用两个不同 cwd 建会话，两个 sessionId 都落在同一 `DSH_HOME` 的不同 cwd 目录下 | ACP 探针 | measured |
| 活跃列表语义 | `session/list` 不返回活跃会话；close 后才出现 | close 前后各一次 `session/list` | measured |

`DSH_HOME` 的解析语义来自已发布包 `@deepseek-ai/dsh-home-paths` 源码：显式路径 > 非空 `$DSH_HOME` > `~/.dsh`；空白 `$DSH_HOME` 视为未设置。该优先级与空白处理是源码读数，本 M0 只实测了显式 `DSH_HOME` 分支。

---

## 6. not-evaluated 清单

以下行为没有可信读数，后续里程碑不得当作已支持：

| 未评估项 | 原因 | 档位 |
| --- | --- | --- |
| 真实 `session/prompt` 轮次 | 需要有效 DeepSeek 凭据；未在 M0 触发 | not-evaluated |
| 真实 `session/request_permission` 弹出与批准 | 权限请求只在工具调用时出现；prompt 未评估，故未触发 | not-evaluated |
| `session/update` 的真实负载 | 由已发布包源码推断；没有真实轮次产生 update | not-evaluated |
| `allow_always` 或永久白名单语义 | 未观察；M2b 之前不声明支持 | not-evaluated |
| zstd 内容解码 | 只实测了文件名与非明文；未解压验证内容 | not-evaluated |
| 并发 prompt 的 busy 结果 | 未触发第二个并发 prompt | not-evaluated |
| 真实凭据的隔离与刷新 | 未使用任何真实凭据 | not-evaluated |
| 跨进程重启后的 resume | 只在同一进程内 close→resume 验证 | not-evaluated |

---

## 7. 复现命令（清洗后）

所有命令都在一次性目录下执行，`<tmp-home>`、`<tmp-dsh-home>`、`<tmp-patch>` 是占位符，不代表具体主机路径。

| 目的 | 命令 | 档位 |
| --- | --- | --- |
| 版本 | `HOME=<tmp-home> DSH_HOME=<tmp-dsh-home> npx -y @deepseek-ai/dsh@0.2.2-rc.5 --version` | measured |
| dump | `HOME=<tmp-home> DSH_HOME=<tmp-dsh-home> npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile acp --dump-config` | measured |
| 带压缩 patch 的 dump | 在上一行加 `--patch <tmp-patch>/compression-none.patch.yml` | measured |
| ACP 两会话 | `spawn npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile acp`，按 NDJSON 发 `initialize`、两次 `session/new`、`session/list`、`session/close`、`session/resume`、`session/set_config_option` 与无 id `session/cancel` | measured |
| 无压缩 patch 落盘 | 带 `<tmp-patch>/compression-none.patch.yml` 再跑一次 ACP，`find <tmp-dsh-home>/sessions -type f` | measured |
| 契约测试 | `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-contract.test.ts`（fake） | measured |

---

## 8. 限制与后续

- M0 交付的是**契约、fixture 与 fake**，不注册 provider、不实现 runtime。M1 及之后的任务按本文已测形状实现；本文未测形状保持 not-evaluated。
- fake 的 prompt/工具/权限负载是测试替身，不是实测行为；它只保证 wire 形状与已测方法一致。
- 真实外部 DSH 的凭据级行为（prompt、权限批准、刷新、跨重启）留给 M3 的真实 app 验收；在拿到真实读数之前，不得把它们写成 measured。
- fixture 中没有任何凭据、账户标识或主机路径；会话 id 为一次性随机值，cwd 与 temp 路径均已替换为占位符。

---

## 9. M3 真实 app 验收读数（2026-12-10，AC-499）

**环境。** 隔离实例的数据根是 `<worktree>/tmp/dsh-provider-real-app-acceptance/run-1796906634957`，
独立 `HOME` / `CLOUDPIT_HOME` / `DATABASE_PATH` / XDG 根与**每 run 独立的 `DSH_HOME`**；
端口 `3563`（OS 分配的临时端口，非生产）。真实包 `@deepseek-ai/dsh@0.2.2-rc.5`（`npx`，
`--profile acp`）。凭据由 `DSH_ACCEPTANCE_API_KEY` 一次性提供，只复制进隔离的
`<DSH_HOME>/.credentials.yaml`（0600），真实 `~/.dsh` 与 `~/.config/cloudpit` 未改动；
验收结束删除隔离根。`/health` 的 `buildSha` 与被测 worktree HEAD 相同
（`63a11dfec89f1c3cb8a1a7ab9d55f7cb60f00666`），陈旧构建不能冒充。

**实测链（原始读数见 `tmp/dsh-provider-real-app-acceptance/evidence.json`）：**

- 会话创建：app id `ca99d540-fa42-4cd3-864b-5e3130facde2`，native id
  `f32fe353-6767-44f5-8e91-315a3bef0125`，`lifecycle_mode:"resident"`；侧栏会话菜单读作
  resident（有 **Close resident mode**，无 **Convert to resident**），并提供
  **Copy DeepSeek session ID**。
- allow 轮：真实 Bash 工具 `touch <marker>` 在只读沙箱被拒后，用
  `sandbox_permissions:"workspace-write"` 升级；权限卡选 **Allow once** 后命令执行，文件生成。
- reject 轮：同样的升级请求，权限卡选 **Deny**；界面行是
  `Error: the user rejected escalating this command …`，且 `reject-marker.txt` 不存在。
- reject 后一轮：正文完整可见（`AFTER_REJECT_*`），说明被拒的是工具而非下一轮。
- 跨进程 resume（此前 not-evaluated，本轮首次实测）：关闭 resident host（`closeReason:"user"`）
  后再发一轮，新 host 以存储的 native id 走 `session/resume`，**native id 不变**，
  `AFTER_RESUME_*` 正常返回。
- 刷新：页面 reload 后 composer 仍为 DeepSeek
  （`Type / for commands, @ for files, or ask DeepSeek anything...`）；持久化转写未挂载（见下），
  `/api/providers/sessions/:id/messages` 返回 0 条。
- 三方一致：UI 复制出的 id = 孤立 DB 的 `provider_session_id` = journal 文件名 =
  `f32fe353-6767-44f5-8e91-315a3bef0125`；同步器把同一路径写进 `sessions.jsonl_path`，
  转写 86 行，slug 由**会话项目目录**产生；DB `lifecycle_mode="resident"`。
- 清理：关闭实例 3 s 后两个 resident ACP pid（`392826`、`405608`）均消失；
  `preRunAcpPids` 与 `postRunAcpPids` 都是空。
- 截图（`tmp/dsh-provider-real-app-acceptance/`）：`session-create.png`、`permission-allow.png`、
  `permission-reject.png`、`resume-refresh.png`。

**验收期间发现并修掉的一个接线缺口（本任务内）：**

- **跨进程 resume 丢失会话**：`DshHostDriver.startResidentSession` 打开新 host 时没有把
  会话行已存的 native id 带进 binding，`bind` 拿到 `null` 后走 `session/new`，用一条**新**会话
  静默替换用户历史。改为从 `launch.context.resolveProviderSessionId(appSessionId)` 读入
  `pendingLaunches` 并在 `bind` 使用；HTTP provider 门补上 `dsh` 词表项（否则真实 app 连
  会话行都建不出来）。

**仍是 not-evaluated（不得当成已支持；本任务不把它们改成 true）：**

- 文件/资源类附件（`supportsFiles` 保持 **false**）。
- 真实 usage 行（`supportsTokenUsage` 保持 **false**）。
- `session/load` / forking（`supportsSessionForking` 保持 **false**）。
- 自定义模型（`supportsCustomModels` 保持 **false**）。
- `allow_always` / 会话级白名单：只测单次 allow/reject。
- zstd journal 内容解码：只读 `compression:none`。
- **持久化转写读面未挂载**：M3 的 `DshTranscriptHistoryProvider` /
  `DshTranscriptSessionSynchronizer` 作为叶子存在，但注册表 provider 仍挂 M1 的
  `DshSessionsProvider`（`fetchHistory` 恒空），所以刷新后的 DSH 会话不渲染历史消息；
  本轮如实记录，不冒充已支持。
- DeepSeek 官方账号身份/刷新：本轮用的是一次性提供的 Messages 兼容凭据。

**复跑：**

```bash
DSH_ACCEPTANCE=1 DSH_ACCEPTANCE_API_KEY=<credential> DSH_ACCEPTANCE_BASE_URL=<messages-root> \
  npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/dsh-real-app-acceptance.test.ts
```

没有 `DSH_ACCEPTANCE=1` 或没有凭据时，真实 app 那条 arm 以 `not-evaluated (待外部): <原因>`
跳过；capability/model/route 三条仍会执行。

---

## 10. 编辑锚点 / 回退机制实测（2026-12-12，0.2.2-rc.5）

目的：回答 `agy-dsh-edit-anchor-readiness` 的 AC1——dsh 是否存在可定位到 user
message 的回退/截断机制（ACP 方法 / CLI 参数 / journal checkpoint），并决定
`supportsMessageEditing` 是否可翻 true。

环境：真实 `@deepseek-ai/dsh@0.2.2-rc.5`，一次性 `HOME` + `DSH_HOME`，启动命令
`npx -y @deepseek-ai/dsh@0.2.2-rc.5 --profile acp --patch <compression-none patch>`；
无真实 DeepSeek 凭据，因此只驱动到 `session/new` 与 ACP 方法层（不伪造 prompt 轮次）。

### 10.1 `initialize` 的方法表（逐字）

```json
{"agentInfo":{"name":"deepseek-harness-acp","version":"0.0.1"},
 "agentCapabilities":{"sessionCapabilities":{"close":{},"list":{},"resume":{}},
                      "promptCapabilities":{"image":false,"audio":false,"embeddedContext":false}},
 "authMethods":[]}
```

`sessionCapabilities` 只有 `close` / `list` / `resume`，没有 `fork`，也没有 `load`。

### 10.2 回退方法逐个实测

先 `session/new` 得到 `sessionId=cdb31e02-…`，再直接请求：

| 请求 | 逐字读数 | 档位 |
| --- | --- | --- |
| `session/load {sessionId,cwd,mcpServers}` | `{"code":-32601,"message":"\"Method not found\": session/load"}` | measured |
| `session/fork {sessionId,cwd}` | `{"code":-32601,"message":"\"Method not found\": session/fork"}` | measured |
| `session/resume {sessionId,cwd,mcpServers}`（会话仍活跃） | `{"code":-32602,"message":"Invalid params: session is already active: cdb31e02-…"}` | measured |
| `session/close {sessionId}` | `{}` | measured |

`session/resume` 只在 close 之后恢复**同一个** sessionId/同一段 history；它不是
fork，也不是截断。CLI 侧没有 `--resume-session-at` / `--rewind-files` / `--fork-session`
之类的隐藏参数（`dsh --help` 的 profile/ACP 参数表只有启动与配置项）。

### 10.3 journal 行样本：append-only，无 rewind/checkpoint

`session/new` 后真实落盘的 `<DSH_HOME>/sessions/--<cwd>--/<id>/session.v4.jsonl`
前 4 行（逐字）：

```json
{"type":"session","version":4,"id":"cdb31e02-6bdc-4654-a503-cc120bad240c","createdAt":1797054473111,"cwd":"/tmp/agy-dsh-probe-2685870","isSeeded":false,"delegationDepth":0}
{"type":"permission/preset","seq":0,"time":1797054473116,"data":{"preset":"workspace-write"}}
{"type":"sandbox/mode","seq":1,"time":1797054473118,"data":{"mode":"workspace-write"}}
{"type":"approval/policy","seq":2,"time":1797054473118,"data":{"policy":"ask"}}
```

已发布包的 `docs/subsystems/session.md` 与 `docs/persistence-schema.json` 列举了全部
事件类型：`session/end-seed`、`turn/*`、`step/*`、`tool/*`、`user/message`、
`assistant/message`、`compaction/*` 等；没有 `rewind`、`checkpoint`（对话回退义的）、
或 `truncate` 事件。`compaction/start|summary|end` 是压缩事务的 log-only 记录，
`session/end-seed {inherited:true}` 是库内 `buildForkSeed` 的 seed 边界——两者都
**不是 ACP 客户端可发送的动词**，也不能把某个 user message 之后的 history 截掉。

### 10.4 结论

dsh 不存在可定位到 user message 的回退/截断机制：ACP 没有 `session/load`/`session/fork`
（均 `-32601`），`session/resume` 恢复同一会话，journal 是 append-only 且无 rewind
事件，库内 fork seed 不是客户端面。`supportsMessageEditing` 保持 **false**；
用户可达性交给 `chat-edit-as-new-fallback`。若未来发布 `session/fork` 或可写的
surface-op ACP 动词，再按 agy §10 的同一判据（磁盘截断 + reload 保留前缀）重新评估。

---

## 11. 长回合验收（2026-12-12，dsh-long-turn-acceptance）

§9 的实测轮次都在 120s 以内，没有覆盖「>120s 且持续有工具调用」的真实长回合。
2026-12-12 12:25 的事故正是这一类：`session/prompt` 被固定的 120s 墙钟判死，而 agent
又继续工作了 2 分钟。本节把「按进展计量」的行为固定下来。

### 11.1 机制（fake 臂，`dsh-real-app-acceptance.test.ts` §e）

`DshAcpHost` 的 `session/prompt` 改由 `DshPromptWatchdog` 计时：每个该会话的
`session/update` 续期 idle 窗口；只有 completed/failed 的 tool call 续期 no-progress
ceiling。控制类请求（initialize/session/new/resume/close/set_config_option）保留固定上限。
五个 driver 级 fake 臂（scaled 1:200，100–600ms 窗口）全绿：

- progress：1500ms 回合每 200ms 完成一次 tool call，活过 600ms 固定上限，`end_turn`，进程存活；
- idle：静默回合在 300ms 以 `DSH_ACP_REQUEST_TIMEOUT` 失败（`details.mode='idle'`），
  `complete.exitCode=1`，进程存活，下一轮同 pid 成功；
- control：被拖到 1800ms 的 `session/set_config_option` 仍在 600ms 固定上限失败，
  同会话的 update 不续期控制请求；
- busy：并发 prompt 得到 `DSH_ACP_SESSION_BUSY`(409)，fake 只收到 1 个 prompt；
- abort：progress 回合中断发 id-less `session/cancel`，`complete.aborted=true`，下一轮成功。
- 负控制：停掉 `DshPromptWatchdog.observe` 的续期后 progress 臂在 303ms 变红（idle 窗口），
  恢复后全绿。

### 11.2 真实 app 读数（DoD）

隔离实例（独立 HOME/DB/端口/`DSH_HOME`），`buildSha = ac754e697e05b120d95d458cf7db34d47456cfaa`
= 采集时 HEAD；`@deepseek-ai/dsh@0.2.2-rc.5` + 本地 LiteLLM `v4.1flash`；
`DSH_ACP_PROMPT_IDLE_TIMEOUT_MS=30000`。原始读数在
`docs/evidence/dsh-long-turn-acceptance/`（`readings.json`、`ws-frames.jsonl`、
`dsh-acp-journal.jsonl`、`server.log`、`probe.mjs`、3 张 PNG）。

1. **长回合不被 120s 误杀**：7 个独立 `sleep 20 && echo STEP_n` bash 调用 + 长文，
   `wallMs=185071`（> 120000），`errorFrames=0`，`oneHundredTwentySecondTimeoutFrames=0`，
   36 个 update 帧，相邻帧最大间隔 `maxFrameGapMs=5002`（< 30000 idle 窗口），
   最终 marker 可见 → `01-progress-outlives-120s.png`。
2. **静默 idle 可见错误 + 进程存活 + 下一轮正常**：`sleep 45` 回合在 `elapsedMs=34417`
   得到 `kind:error`/`code:"DSH_ACP_REQUEST_TIMEOUT"`，紧随 `kind:complete, exitCode:1`；
   host pid 存活；下一轮 `NEXT_OK_650b7602` 在同一 pid 上成功（`errorFramesAdded=0`,
   `completeSuccessFrames=1`）→ `02-idle-error-visible.png`、`03-next-turn-after-idle.png`。
3. **busy 输入**：第一轮未结束时提交 `BUSY_SECOND_650b7602`，DSH journal 中该 marker
   出现 **0** 次（第二个 prompt 从未到达模型）；草稿镜像保留其内容
   （`draftMirror.entry.text`），未标记为已发送，可重发。

**仍是 not-evaluated（不得当成已支持）：** §9 末尾的清单不变；本节只把「长回合按进展
计量」和「busy 输入不丢」从 not-evaluated 提升为 measured。
