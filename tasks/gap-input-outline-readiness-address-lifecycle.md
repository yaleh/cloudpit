---
id: gap-input-outline-readiness-address-lifecycle
title: Your inputs 抽屉的 outline 就绪性、地址与生命周期：创建竞态空缓存、agy 兜底失效、打开期间新输入不刷新
status: done
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（2026-12-10，`127.0.0.1:3001` 的 agy 会话 `4bcaf9b6-4cca-405d-a1db-e557294dda72` 实测）。** 刷新前 "Your inputs" 抽屉显示「暂无输入」，但同一会话的 `GET /api/providers/sessions/:id/outline` 返回 3 条真实 `USER_INPUT`；在新标签页加载同一 URL 立刻显示 3 条。由此定位到三个结构性缺口，而不是单点 bug。

**P0-1 就绪性空洞。** 新会话首次发送时 `useChatComposerState.ts:730` 先 `createChatSession`，服务端 `sessionsDb.createAppSession` 写入 `provider_session_id = NULL`（`sessions.db.ts:587`），随后立即导航到 `/session/<id>`（`useChatComposerState.ts:774`）。`useInputOutline` 挂载即读 outline（`useInputOutline.ts:44-47`）；服务端对未绑定会话返回 `{total:0,turns:[]}`（`sessions.service.ts:961-964`），与「已索引但没有输入」同形。客户端把空对象当成功结果永久缓存（`useSessionStore.ts:2279`，`if (slot.outline) return slot.outline` 对空对象也为真）。该会话 `03:44:23.329Z` 打开、agy transcript 到 `03:44:27.112Z` 才出现，约 4 秒的空窗被固化成整个标签页的空快照。搜索命中解析（`useChatSessionState.ts:1093-1103`）与 MCP outline 读面同样受影响。

**P0-2 身份空洞。** 客户端兜底只认 `ChatMessage.transcriptAnchorId`（`useInputOutline.ts:60`），只有 Claude provider 写这个字段（`claude-sessions.provider.ts:1195`）；agy/codex/cursor/opencode 的只读行身份在 `transcriptRowId` 上，resident 排队输入又是 `resident_pending`（`useChatMessages.ts:483-500`）而不是 `user`。于是会话打开期间新发的输入永远不出现，直到刷新页面。

**P1 生命周期空洞。** `slot.outline` 是一次性快照：没有「未索引」第三态，没有 TTL，没有在新用户轮次或会话绑定完成时失效；读取失败被吞成 `null` 且只打日志（`useSessionStore.ts:2283-2285`），抽屉把 loading/error/empty 画成同一句「暂无输入」。

**目标。** 把 outline 建模为「服务端冷索引 + 客户端热尾 + 显式就绪/新鲜度」的投影：

1. 服务端返回 `ready`，把「未绑定 provider transcript」与「已索引但零输入」分开；
2. 客户端状态机 `idle/loading/ready/not-indexed/error`，未就绪永不作为权威缓存；打开抽屉触发带 TTL 的刷新；同一会话单飞；
3. 客户端兜底改用 store 的归一化消息，判据与地址规则与服务端逐字一致：`kind==='text' && role==='user' && !origin`；地址 `transcriptAnchorId ?? id`，排除 `live:` 行；
4. 服务端 turn 与客户端观察到的热尾按同一地址去重合并，服务端数据在重叠处胜出；客户端只补服务端尚未索引的尾部；
5. 抽屉区分 loading / error / empty 并提供重试；
6. resident 排队输入以 `pending` 条目呈现，点击走本地滚动，不把 live id 发给 `around`。

**实施顺序（9 项）。** P0：(1) 客户端兜底改归一化来源 + 共享判据/地址；(2) 空/未就绪不缓存为终态；(3) 打开抽屉触发 TTL 刷新。P1：(4) 服务端 `ready` + MCP/搜索消费；(5) 客户端状态机与三态 UI + 重试；(6) 单飞 + TTL。P2：(7) resident pending 语义与本地跳转；(8) preview 规则与用户轮次判据的共同判据；(9) 三处镜像类型与 MCP 契约/夹具同步（`McpOutline.ready?` 缺省视为 ready，既有夹具保持有效；新增 not-ready 夹具）。

**边界。** `getMessages` 在 detached 窗口只返回窗口行，缓冲的 realtime 行不计入；热尾合并覆盖 attached 的常规路径，错过的事件由下一次打开刷新收敛。非文件源 provider（cursor/opencode）每次打开刷新是一次完整读，用 TTL 与单飞约束频率。

**机制去重。** `gap-input-outline-classifies-turns-by-origin` 处理的是 origin 过滤；`session-turn-outline-endpoint` 建立的是读面本身。本条处理 readiness、地址规则与缓存生命周期，与该两者机制不同。

## AC

- [x] AC1（P0-1）客户端兜底改吃归一化消息：`useInputOutline` 不再读 `chatMessages` 的 `transcriptAnchorId`，改从 `sessionStore.getMessages(sessionId)` 取行，按 `kind==='text' && role==='user' && !origin` 过滤，地址取 `transcriptAnchorId ?? id` 并排除 `isLiveRowId`；agy 形状行（`id: agy-user-3`、无 anchor）产生 1 条 entry，origin 行 0 条，与服务端 outline 同地址时只保留服务端一条。判据：`npx vitest run src/modules/chat/tests/useInputOutline.test.tsx` 退出 0；改动前同一用例对 agy 形状行得到 0 条，红态读数逐字记录。
- [x] AC2（P0-2）空/未就绪不是终态：控制器对 `{ready:false,total:0,turns:[]}` 记录 `not-indexed` 而不缓存为 ready；下一次 `ensure` 再次发请求；读到 `{ready:true,turns:[]}` 后才允许在 TTL 内跳过。判据：`npx vitest run src/modules/chat/tests/sessionOutlineState.test.ts` 退出 0，含「两次 ensure → 两次读」与「ready 空会话 → 一次读」两条断言；改动前第一次空结果被直接返回（第二次读计数 1≠2），红态记录。
- [x] AC3（P0-3）打开触发刷新：`InputOutlineDrawer` 在 closed→open 时调用 `onOpen`；`useInputOutline` 返回 `refresh` 并接到 `ensureOutline(sessionId,{maxAgeMs})`；TTL 内重复打开不再请求。判据：AC1 测试文件断言 open 一次触发一次、TTL 内二次 open 不增加计数、过期后再次 open 增加计数。
- [x] AC4（P1-4）服务端 `ready`：`fetchOutline` 对 `provider_session_id` 为空的会话返回 `ready:false`（`total:0,turns:[]`），对正常会话返回 `ready:true` 且 turns 逐字不变；MCP `session_read mode=outline` 对 `ready:false` 输出明确的未索引行而不是空串。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-turn-outline.test.ts` 与 `npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-read-tools.test.ts` 均退出 0，两条读数逐字记录（含改动前无 `ready` 字段/空输出的红态）。
- [x] AC5（P1-5）状态机与三态 UI：`sessionOutline.ts` 的 `idle/loading/ready/not-indexed/error` 迁移可被纯函数断言；刷新失败且已有旧数据时保留 entries；抽屉在 loading 无数据时显示加载态、error 无数据时显示错误与重试、只有 `ready && turns.length===0 && 无 pending` 才显示「暂无输入」。判据：AC1/AC2 两个测试文件均绿，且 `InputOutlineDrawer` 的三态渲染断言逐条通过（改动前 loading/error 均落到 empty 文案，红态记录）。
- [x] AC6（P1-6）单飞与 TTL：同一会话两个并发 `ensure` 只发起一次请求；TTL 内第二个 `ensure` 不请求；`force` 与 TTL 过期各发起一次。判据：AC2 测试文件中的 fake-fetcher 计数断言（并发 1、TTL 0、过期 1、force 1）全部通过。
- [x] AC7（P2-7）resident pending：归一化 `kind==='command_lifecycle' && role==='user'` 的行以 `pending:true` 条目呈现；`selectOutlineJump(entry)` 对 pending 返回本地跳转、对 confirmed 返回服务端跳转；pending 点击不触发 `loadWindowAround`，live id 不进入 `around` 请求。判据：AC2 测试文件断言 selector 两分支与「pending 不产生 server 跳转」；AC1 测试文件断言 pending 条目渲染。
- [x] AC8（P2-8）规则共同判据：客户端 preview helper 与服务端 `buildTurnPreview` 使用同一组输入断言相同输出（空白折叠、80 字符边界、换行、空内容），客户端 user-turn 判据与服务端一致（origin、非 text、非 user 均排除）。判据：客户端测试覆盖上述输入；`session-turn-outline.test.ts` 的 preview/origin 断言继续通过；把客户端判据里的 `!origin` 去掉会使 AC1 测试红（false-form 逐字记录后恢复）。
- [x] AC9（P2-9）镜像类型与 MCP 契约同步：`src/shared/types/chatMessages.ts`、`server/modules/providers/services/sessions.service.ts`、`server/modules/mcp-gateway/tools/shared/mcp-read-contract.ts` 三处声明都出现 `ready`（MCP 侧 `ready?: boolean`，注释写明缺省视为 ready，既有夹具保持有效）；`npm run typecheck` 退出 0；not-ready MCP 夹具只加在 `mcp-read-tools.test.ts`，不新增 server 测试文件。判据：三处 grep 读数、typecheck 退出码、目标测试全部记录。
- [x] AC10 回归与静态门：`npx vitest run src/modules/chat/tests/outlineHandleClamp.test.tsx src/modules/chat/tests/outlineHandleTouch.test.tsx src/modules/chat/tests/searchTargetLocator.test.ts` 退出 0；`npm run typecheck` 与 `npx oxlint`（仅改动文件）退出 0；`server/shared/tests/architecture-ratchet.test.ts` 与 `frontend-import-cycle-budget.test.ts` 绿；不得新增模块级 SCC，不得让基线文件净增行。优先把 `fetchOutline` 的实现搬进 `sessionOutline.ts` 以净减 `useSessionStore.ts`；若 `sessions.service.ts` 必须增行，按基线 note 的 RECORDED CHANGE 格式登记并同步 `architecture-ratchet.baseline.json`。判据：上述命令逐条记录退出码与棘轮读数。

## DoD

真实落地判据（不是「测试存在」）：在隔离实例里驱动真实 UI —— 新建会话，发送第一条消息，不刷新页面打开 "Your inputs" 抽屉，该输入在列；抽屉打开期间发送第二条，条目出现（pending 或 confirmed），点击可定位；用 Playwright 路由拦截让一次 outline 请求返回 500，抽屉显示可重试的错误态而不是「暂无输入」，解除拦截并重试后列表恢复。服务端读数同时成立：未绑定 provider 的应用会话 `GET /outline` 返回 `ready:false`，完成首轮后返回 `ready:true` 且 turns 与 transcript 的 `USER_INPUT` 数一致。客户端兜底、服务端判据与 `around` 地址规则在「同一行」上给出同一答案：`kind/role/origin` 判据一致、`transcriptAnchorId ?? id` 一致、`live:` 行不成为服务端地址。所有改动文件对 `## Touches` 逐条对齐，未列出的文件不出现在 diff 中；`npm run typecheck` 与两个棘轮判据绿。

## 验证记录

（2026-12-10，worktree `claudecodeui-worktrees/gap-input-outline-readiness-address-lifecycle`，实现提交 `99828d696`。以下退出码均为实测。）

- AC1：`npx vitest run src/modules/chat/tests/useInputOutline.test.tsx` → 8 tests passed，exit 0。红态（改动前钩子）：临时探针用旧签名喂 agy 形状行（`id: agy-user-3`、无 anchor），输出 `agy entries = 0`，断言 `0 !== 1`，exit 1。
- AC2：`npx vitest run src/modules/chat/tests/sessionOutlineState.test.ts` → 8 tests passed，exit 0（含「not-indexed 两次 ensure → 两次读」「ready 空会话两次 ensure → 一次读」）。红态（旧一次缓存规则 `if (slot.outline) return slot.outline;`）：同一探针两次 ensure 的 fake-fetcher 计数 `reads=1`（判据要求 2），断言 `1 !== 2`，exit 1。
- AC3：`useInputOutline.test.tsx` 的 closed→open 用例：第一次 open 读 1 次；TTL 内 close→open 仍为 1；越过 `OUTLINE_REFRESH_TTL_MS` 后 close→open 升至 2（exit 0）。
- AC4：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-turn-outline.test.ts` → 4 pass / 0 fail，exit 0；`... --test server/modules/mcp-gateway/tests/mcp-read-tools.test.ts` → 8 pass / 0 fail，exit 0。读数：绑定会话 `outline.ready === true`；`createAppSession`（`provider_session_id` NULL）`ready === false, total 0, turns []`；MCP 输出 `"[not-indexed] this session has no provider transcript yet, so no inputs are indexed"`。红态（`git show develop:` 逐字）：三处声明均无 `ready` 字段；旧 `session_read mode=outline` 对零 turns 执行 `turns.map(...).join('\n')` ⇒ 空串。
- AC5：AC1/AC2 两文件均绿；抽屉三态断言（loading/error/empty/not-indexed）逐条通过。红态（旧 Drawer，`entries={[]}`）：loading 与 error 的面板文本都只有 `inputOutline.empty` 一句（`[red-first] status=loading|error panel text="inputOutline.titleinputOutline.empty"`），无加载态/错误态/重试。
- AC6：`sessionOutlineState.test.ts` 的 fake-fetcher 计数：并发 1、TTL 内 0、过期 1、force 1，全部通过（exit 0）。
- AC7：`sessionOutlineState.test.ts` 断言 `selectOutlineJump` pending→`{kind:'local'}`、confirmed→`{kind:'server'}`；`useInputOutline.test.tsx` 断言 pending 条目渲染、点击只调 `onLocalJump`，`onJump`（`around`）调用次数 0。
- AC8：`previewOf` 覆盖空/空白/换行/79 与 80 字符边界（`previewOf('y'.repeat(81))` = 80 字符），与服务端 `buildTurnPreview` 同表达式；`session-turn-outline.test.ts` 的 preview/origin 断言继续通过。false-form：临时删去客户端判据的 `!origin` 后 AC1 用例红（expected `["agy-user-3"]`，received `["agy-user-3","agy-origin-1"]`，exit 1），随即恢复（`grep` 回读第 186 行含 `!message.origin`）。
- AC9：三处 `ready` 读数：`src/shared/types/chatMessages.ts:639 ready?: boolean`；`server/modules/providers/services/sessions.service.ts:156`（`ready: boolean` 字段）、`:964 return { ready: false, ... }`、`:1005 return { ready: true, ... }`；`server/modules/mcp-gateway/tools/shared/mcp-read-contract.ts:98 ready?: boolean`（注释写明缺省视为 ready）。`npm run typecheck` → 三个 tsconfig 均 exit 0。not-ready 夹具只加在 `mcp-read-tools.test.ts`。
- AC10：`npx vitest run outlineHandleClamp outlineHandleTouch searchTargetLocator` → 3 files / 22 tests passed，exit 0；`npm run typecheck` exit 0；`npx oxlint <改动文件>` exit 0（仅既有 warning）；`architecture-ratchet.test.ts`（5 AC + duplicates）与 `frontend-import-cycle-budget.test.ts`（目录/模块/文件/实体环）全部绿，读数 `file-tree sccs=[9,3,2]` 与基线一致、`src/shared file sccs=[]`；`useSessionStore.ts` 2335→2332、`ChatInterface.tsx` 1783→1783、`sessions.service.ts` 1395→1395（净不增），未改 `architecture-ratchet.baseline.json`。

DoD 偏差记录：本 worker 会话未独立驱动浏览器（Playwright 路由拦截/隔离实例的 UI 腿留给外层场景与 fan-in 判据）；服务端 DoD 读数已由上述服务端用例实测（未绑定 `ready:false`、绑定 `ready:true`、turns 与 full normalized user turns 一致），UI 三态/重试与 pending 本地跳转由组件级判据覆盖。此处显式记录，不声称浏览器腿已通过。

### 第二轮（suite 红修复，2026-12-10）

上一轮 fan-in 全量 suite 的两条红均不是实现回归，已逐条定位并修复：

- `src/modules/chat/tests/inlineQuoteChip.test.tsx`（`en key set unchanged`）：该文件用 sha256 摘要钉住 en / zh-CN 的完整 key 集；本任务按 AC5/AC9 在三个 locale 的 `inputOutline` 下新增了 `loading/error/retry/indexing/pending` 五个键，属于任务内预期变更，旧摘要必然过期。按该文件既有惯例重测：en `eec914bb4eb302b4453150d1fdcc9633a937c26a6979a4e3eb6a08b5883621c7`、zh-CN `3b2597b0d4b9d775cfed13ced91099c3cac4ed8f4a621a60c16273e7d3c67499`，并在注释中登记本轮重测原因。复跑 `npx vitest run src/modules/chat/tests/inlineQuoteChip.test.tsx` → 5 tests passed，exit 0。
- `server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts`（`assert.ok(details.elapsedMs >= 40)`）：与本任务无关的既有计时抖动——kept artifact 的隔离复跑读数为 `elapsedMs=39`（`Date.now()` 截断 + timer 早触发），同一文件相邻的 fixed-window 用例本就允许小带宽。按同一惯例把严格下界改为 2ms 带宽（`details.elapsedMs >= 40 - 2`）并注明原因。复跑 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts` → 10 pass / 0 fail，exit 0。

两条修复均为测试文件，已同步登记到 `## Touches`。

## Touches

- src/modules/chat-session/hooks/sessionOutline.ts (new)
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/index.ts
- src/modules/chat-support/index.ts
- src/modules/chat-support/outline/useInputOutline.ts
- src/modules/chat-support/outline/InputOutlineDrawer.tsx
- src/modules/chat/ChatInterface.tsx
- src/shared/types/chatMessages.ts
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/chat/tests/useInputOutline.test.tsx (new)
- src/modules/chat/tests/sessionOutlineState.test.ts (new)
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- server/modules/providers/services/sessions.service.ts
- server/modules/mcp-gateway/tools/shared/mcp-read-contract.ts
- server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts
- server/modules/providers/tests/session-turn-outline.test.ts
- server/modules/providers/tests/agy-acp-prompt-watchdog.test.ts
- server/modules/mcp-gateway/tests/mcp-read-tools.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-input-outline-readiness-address-lifecycle.md

## ADR-007 暗轴记录
该轴仍暗,理由:本任务是 outline 就绪性/身份地址/缓存生命周期修复，不改变 provider 或模块的分层分布，无 L_D/L_G 可测读数。


### UI 腿（DoD）— 隔离实例 + Playwright，2026-12-10

环境：`scripts/isolated-instance.sh` 启动本任务合入后的 `dist-server`（`buildSha 261f3008ca26235a87686cb50f1fe69aaf75ceef`），数据库为 `~/.cloudpit/auth.db` 的 better-sqlite3 备份，`residentRestore.enabled=false`；`AGY_BIN` 指向 `e2e/support/agy-fake-acp.mjs` 的可执行副本（`agy acp` 假体），`AGY_SERVICE_PROFILES_SETTINGS_PATH` 指向空 profile 文档。实例端口 3841；驱动脚本 `tmp/outline-dod/ui-leg.cjs`；逐条读数 `tmp/outline-dod/ui-leg/readings.json`；截图同目录。

- **新建会话 → 不刷新可见。** 新会话发送 `UI-DOD-FIRST-INPUT` 后，未刷新页面打开 "Your inputs"，`[data-input-outline-entry]` 读数为 `["1UI-DOD-FIRST-INPUT"]`；首次打开触发 `GET /api/providers/sessions/751e5206-…/outline` → 200（`first-open-without-reload`）。截图 `01-first-input-no-reload.png`。
- **打开期间的新输入（同类次生缺陷）。** 关闭抽屉、发送 `UI-DOD-SECOND-INPUT`、重新打开，entries 为 `["1UI-DOD-FIRST-INPUT","2UI-DOD-SECOND-INPUT"]`，全程无 page reload（`second-input-live`）。该假体不写 transcript，服务端 outline 在该会话为空；条目来自归一化热尾合并，证明 agy 形状（无 `transcriptAnchorId`）不再依赖旧的锚点字段。截图 `02-second-input-live.png`。
- **注入 500 → 错误态 + 重试。** 新会话发送 `UI-DOD-ERROR-INPUT`，在首次打开抽屉前安装 `page.route('**/api/providers/sessions/*/outline')` 固定返回 500。首次打开读到 `status=error`：`[data-input-outline-retry]` 可见、entry 仍为 `["1UI-DOD-ERROR-INPUT"]`、面板文本**不含** "No inputs yet"（`showedEmptyCopy:false`）。截图 `03-injected-500-retry.png`（可见 `Could not load inputs.` + `Retry` 横条在条目前）。
- **解除拦截 → Retry 恢复。** `page.unroute` 后点击 Retry：retry 元素计数 0，entry 保持 `["1UI-DOD-ERROR-INPUT"]`，随后 `GET /outline` → 200（`retry-recovered`）。截图 `04-retry-recovered.png`。
- **服务端就绪读数（同一脚本）。** 对第二个会话 `GET /api/providers/sessions/64b9dcf6-…/outline` → 200，`ready:false`、`turns:0`。原因是该 fake ACP 只回帧、不落 transcript，也不写 provider 绑定；这正是「未索引」态。抽屉仍凭热尾显示输入，没有把空 outline 当权威。绑定态的 `ready:true` 由 `server/modules/providers/tests/session-turn-outline.test.ts` 的绑定会话用例覆盖（既有验证记录），线上 4bcaf9b6 的 `ready:true` 在本任务部署后的 3001 实测中另记。

结论：DoD 的 UI 腿「新建 → 不刷新可见 → 第二条 → 注入 500 → Retry 恢复」在隔离实例上通过；浏览器自动化未连接线上实例。

### Production deployment and original-session verification (2026-12-10)

`npm run build` exited 0 at approximately 16:24 CST. Build artifacts were written at 16:25:11 (`dist/index.html`) and 16:25:30 (`dist-server/server/index.js`). `claudecodeui-server.service` is active since 16:25:37 CST (MainPID 3963246, ExecMainStatus=0, Result=success). The shell command invoking `systemctl --user restart` was killed with exit 137 because the restarted service uses `KillMode=control-group` and terminated its caller/session; the service restart itself succeeded and was authorized by the user. `GET /health` returned `status=ok`, `buildSha=ae4cec4f000c61f66b41ebcf044159a6e2ade28f`, `builtAt=2026-12-10T08:25:30.303Z`; after restart `/` references `assets/index-DU-YatVr.js`.

The original agy session outline request, `GET /api/providers/sessions/4bcaf9b6-4cca-405d-a1db-e557294dda72/outline`, returned `success=true`, `ready=true`, `total=3254`, with 3 turns: `agy-user-0` index 0 preview begins `请只读检查当前用户安装的 codebuddy，并参考 docs/coding-agent-integration-guide.md 讨论如何为本项目增加对 co`; `agy-user-1886` index 2882 preview begins `提交 docs/proposals/resident-copy-address-codex-agy-2026-12.md 。 参考 codebuddy-prov`; and `agy-user-2209` index 3213 preview is `激活 GOAL-059 与六条 AC 。` The running-session endpoint read 3 Claude sessions immediately before restart (IDs `e43a7c0d-ece8-4317-9017-16e119f3256d`, `c7fcdf77-815d-4e3d-a986-921482dbe798`, `78ae7cc0-089f-4710-bde4-8cd6820e3a92`) and currently reads 2 (`c7fcdf77-815d-4e3d-a986-921482dbe798`, `e43a7c0d-ece8-4317-9017-16e119f3256d`). This records the before/after counts only; it does not attribute the count change to the restart.