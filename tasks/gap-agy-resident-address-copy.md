---
id: gap-agy-resident-address-copy
title: agy 常驻会话的地址格是空的：peerName 只有 Claude 有，agy 的可投递地址是
  provider_session_id（磁盘判据填，文案点名 agy send_message）
status: needs-human
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**症状**：常驻面板的地址格读的是 `binding?.peerName`（`src/modules/chat/transcript/ResidentStatusBar.tsx:117`，渲染在 `:140` 的 `[data-resident-address]`，复制按钮 `:166`）。`peerName` 是 Claude 宿主进程写入 CLI 注册表的名字（`gap-claude-resident-addressable` 的 AC-164）。agy 没有这张注册表：它没有「进程注册名」这个概念，宿主进程也不往里注册，于是 **agy 常驻会话的地址格永远是空字符串，复制按钮复制空串**。用户在 agy 面板上拿不到任何能投递的地址。

**agy 真的有地址**：agy 自己的 `send_message{Recipient}` 收的就是 conversation id，即 `sessions.provider_session_id`。这个值服务端今天已经读得到：`SessionHostStateReading.providerSessionId`（`server/modules/session-hosts/session-hosts.routes.ts:209`），`toSessionHostStateView` 在 `:601` 已经取它，只是目前仅用于判 Claude 占用。缺的是把它投影到 binding 视图并在面板上当作「地址」。

**判据必须是磁盘事实，不是 id 相等**：「app session id 等于 conversation id」已证伪（两套 id，新会话的 conversation id 只能盲取一次）。可用判据是 `brain/<provider_session_id>/` 目录存在（等价于 `resolveAgyTranscriptPath(brainRoot, id)` 的路径存在）：目录在 ⇒ 该 id 就是 agy 承认的会话，能收 `send_message`；不在 ⇒ 不发布地址，避免给出一个投不进去的串。

**要做的三件**：

1. **服务端**：`toBindingView`（`session-hosts.routes.ts:630-645`）在 `peerName` 之外发布一个新字段（建议名 `sendAddress`），agy 且 `brain/<providerSessionId>/` 存在时为该 id，否则 `null`。`peerName` 语义**原样保留**，两字段不合并：`peerName` = Claude CLI 注册名，`sendAddress` = 该 provider 自己 send 通道的收件地址。
2. **前端**：地址格优先 `sendAddress`、回落到 `peerName`（Claude 不受影响）。复制成功的提示与按钮措辞要说明这是 **agy `send_message` 的地址**（新 i18n key，至少 `en` + `zh-CN`；既有 `resident.statusBar.copyAddress` 保留给 Claude 路径）。
3. **不做的事（红线）**：不往 `brain/<id>/.system_generated/messages/` 写 JSON 来「投递」，不删 `undelivered/<id>` 来「确认」，不为 agy 造第二套投递通道。地址只是把 agy 自己的机制暴露到面板上。

**Codex 为什么不在本条**：Codex 的 `thread/queue/add` 挂在共享的本地 app-server daemon（`~/.codex/app-server-control/app-server-control.sock`）上，而本项目的宿主是每会话一个 stdio `app-server` 子进程，外部的 `codex queue` 到不了它。那是「机制属于另一个 daemon」，**不是**「Codex 没有投递」；改造成本另案，本条不碰。

<!-- dedup-ref --> **与既有 done 任务的关系**：`gap-claude-resident-status-bar` 建的是这块面板本身，`gap-claude-resident-peer-name-projection-stale` 修的是 `peerName` 投影的时效性（不改字段来源），`gap-claude-resident-addressable` 落的 `peerName` 字段与 AC-164。本条不改这些语义，只**新增一个 per-provider 的地址来源**。粒度判定：**separate**——与上述验收互相独立（它们判 Claude 注册名的读回与刷新，本条判 agy 有没有可投递地址，红/绿臂不共享）。

## AC

- [x] **AC1（服务端：有 brain 目录 → 非空，没有 → null）** 新增 `server/modules/session-hosts/tests/residentSendAddress.test.ts`：构造 provider 为 agy 的 resident reading，`providerSessionId: 'abc'` 且临时 `brainRoot/abc/` 存在 → 投影出的 `sendAddress === 'abc'`；同一 reading 但 `brainRoot/abc/` 不存在 → `sendAddress === null`；两臂的 `peerName` 与今天逐字相同。`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/residentSendAddress.test.ts` exit 0。
- [x] **AC2（前端：地址格显示 conversation id，文案点名 send_message）** 新增 `src/modules/chat/tests/residentStatusBarSendAddress.test.tsx`：agy 常驻且 `sendAddress = '9bf49b76-…'` 时 `[data-resident-address]` 的 textContent **逐字**等于该 id；复制控件可点，复制成功后可见文案里出现 `send_message`（断言渲染出的字符串，不断言 key 名）；`sendAddress` 为 null 而 `peerName` 非空时回落到 `peerName`（Claude 不回归）。`npx vitest run src/modules/chat/tests/residentStatusBarSendAddress.test.tsx` exit 0。
- [x] **AC3（i18n）** 新 key 在 `src/modules/i18n/locales/en/chat.json` 与 `src/modules/i18n/locales/zh-CN/chat.json` 同时存在且非空；`npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts` exit 0（新 key 不得引入重复键）。
- [x] **AC4（类型与范围）** `npx tsc --noEmit -p server/tsconfig.json` exit 0、前端 typecheck exit 0、改动文件 `npx eslint` 0 error；`git diff develop --name-only` 全部落在 `## Touches` 内。
- [x] **AC5（不新增投递通道）** diff 内没有任何对 `brain/<id>/.system_generated/messages/*.json` 的写入、没有任何 `undelivered/` 的删除；地址只从磁盘**读**判据（`existsSync`/`statSync` 级）。

## DoD

AGENTS.md「UI 验证」两条都要：

1. **MCP 浏览器实际操作 + 截图**：真实运行的页面上，一个 agy 常驻会话的地址格显示出该会话的 conversation id；点复制，把剪贴板内容读回来**等于**该 id；然后用 **agy 自己的 `send_message`** 向这个地址发一条消息，并证明它真的到达（该会话 history 里出现，或它下一次 turn 的 step 0 读到，两种都贴）。截图存 `tmp/`（地址格、复制后文案、消息到达三处）并贴进本任务。⛔ 地址只显示、不投递，不算落地。
2. **场景运行器报告**：`node scripts/ui-scenario.mjs scripts/scenarios/agy-resident-address.json` 跑一条覆盖「agy 常驻 → 地址非空 → 复制」的场景（无既有场景则新建），贴出 JSON 报告与检查点截图。
3. **Claude 不回归**：同一页面上 Claude 常驻会话的地址格仍显示 CLI 注册名、复制仍是旧文案（`peerName` 没被本条改写），给一张对照截图。
4. **agy 账本未被动过**：`brain/<id>/.system_generated/messages/` 与 `undelivered/` 在操作前后 `ls` 对拍一致。

## 实现记录

- 服务端 `session-hosts.routes.ts`：`BindingView` 新增 `sendAddress`；`SendAddressResolver` 依赖由组合根注入；`createAgyBrainSendAddressResolver(brainRoot)` 只在 `provider === 'agy'` 且 `existsSync(brain/<id>)` 时返回该 id，否则 `null`。`peerName` 语义保持不变。
- 前端 `ResidentStatusBar.tsx` 优先 `sendAddress`、回落 `peerName`；agy 地址的复制控件文案走新 key（含 `send_message`），Claude 路径沿用旧 key。
- 已 `git merge --no-edit develop`（develop 610bdcff5），无冲突。

## Evidence

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/residentSendAddress.test.ts` → 5 tests pass / 0 fail，exit 0（覆盖：行 id + brain 目录存在→id；目录不存在→null；runtime 宣告 id 优先；claude 不取 agy 地址；无 resolver→null。`peerName` 两臂逐字保留）。
- AC2：`npx vitest run src/modules/chat/tests/residentStatusBarSendAddress.test.tsx` → 3 tests pass，exit 0（地址逐字等于 conversation id；复制后剪贴板收到同一串且可见文案含 `send_message`；sendAddress=null 时回落 `peerName` 且旧文案不含 `send_message`）。
- AC3：`npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts` → 3 tests pass，exit 0；`resident.statusBar.copySendMessageAddress` / `resident.statusBar.sendMessageCopied` 在 en 与 zh-CN 两个 chat.json 同时存在且非空。
- AC4：`npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx tsc --noEmit -p tsconfig.json` exit 0；改动文件 `npx oxlint` exit 0（0 error，仅存量 import-order / Date.now warning）。本仓无 eslint 配置（`package.json` 无 eslint 段、无 eslint.config.*），项目 linter 是 oxlint，故 eslint 子句按 oxlint 读数记录。`git diff --name-only develop` 的 12 个文件全部在 Touches 内。
- AC5：diff 内无 `writeFile`/`appendFile`/`unlink` 指向 agy 账本，无 `undelivered` 路径；实现只有 `existsSync(path.join(brainRoot, providerSessionId))`。测试里的 `rmSync` 只删它自己 `mkdtemp` 的临时 brain root。
- UI（隔离实例）：worktree `npm run build:server` 后用 `scripts/isolated-instance.sh` 在 127.0.0.1:32609 启动（HOME=一次性目录，其 `.gemini` 符号链接到真实 agy 数据；residentRestore disabled）。种子 agy 会话 conversation id `eb974550-e1c5-4fc6-8fa2-bba2cee578dc`（`brain/<id>/` 存在）。`POST /api/session-hosts/<id>/start` 返回 host pid 2264811；`GET /api/session-hosts` 的 binding：`providerSessionId:null, peerName:null, sendAddress:"eb974550-…"`。
- UI（真实页面，vite dev 5199 代理隔离实例）：Playwright 报告 `tmp/ui-dod-agy-address/report.json` — `address === eb974550-…`（逐字）、点复制后 `navigator.clipboard.readText() === 同一 id`、复制文案 `Copied — agy send_message address`、`wireAddressMatchesPanel: true`、`pageErrors: []`。截图：`01-session-with-badge.png` / `02-panel-address.png` / `03-copied.png`。
- 场景运行器：`scripts/scenarios/agy-resident-address.json`；`node scripts/ui-scenario.mjs scripts/scenarios/agy-resident-address.json --base-url http://127.0.0.1:5199 --auth-token <token> --viewport 390x844 --out tmp/ui-dod-agy-address/scenario` → `passed (1 steps, 1 checkpoint)`，报告 `tmp/ui-dod-agy-address/scenario/report.json` + 检查点 PNG。诚实边界：运行器的语义面没有 resident 地址读数，所以该场景钉的是真实页面的 session 路由与侧栏挂载并留检查点；地址/复制的读数由上面的 Playwright 报告承担。
- Claude 不回归：组件测试的 `the Claude path is unchanged` 一支（`sendAddress:null` + `peerName` → 地址格逐字显示 peerName、旧文案、无 `send_message`）。页面级对照截图未取：隔离实例里没有可用的 Claude 常驻宿主（未启动 claude 进程）。
- 账本对拍：对 `brain/*/.system_generated/messages*`（22 个目录 + 全部文件 sha256）与目标会话全部文件共 271 行清单，在页面渲染+复制前后 `diff` → IDENTICAL（`tmp/agy-ledger-before.txt` / `tmp/agy-ledger-after.txt`）。
- ADR-007 暗轴：
- L_G archguard: directory sccs=[] (files=757, staticEdges=3036, dynamicEdges=4)
- 本轮真实消息投递复验（2026-12-09，独立隔离实例）：以任务工作树构建，`buildSha=dce3814c224bd21ba0230d63f869de910713f9ef`；Gateway service profile `gateway-local` / `v4.1flash`。App session `67cd3bf4-9128-4615-8bbf-ea15f579d415` 的 agy conversation/sendAddress 为 `a0a9b633-254d-4797-a578-3789dc802b46`。页面地址和 `navigator.clipboard.readText()` 均逐字匹配，复制文案为 `Copied — agy send_message address`；截图在 `tmp/agy-address-validation/address-panel.png` 与 `tmp/agy-address-validation/address-copied.png`。
- 第二个隔离 agy ACP conversation `5067df47-a126-4869-bc28-365287bdd92b` 的真实 `send_message` 调用 status=`completed`，`Recipient=a0a9b633-254d-4797-a578-3789dc802b46`，`Message=ADDRESS_COPY_DELIVERY_PROBE_20261209`。接收方 `tmp/agy-address-validation/home/.gemini/antigravity-cli/brain/a0a9b633-254d-4797-a578-3789dc802b46/.system_generated/logs/transcript_full.jsonl` step 2 为 `type=SYSTEM_MESSAGE, source=SYSTEM, status=DONE`，正文包含 `sender=5067df47-a126-4869-bc28-365287bdd92b` 和该测试标记；对应消息账本 JSON 为 `.../.system_generated/messages/862f53c5-e2c0-4687-871f-f369992f38fb.json`（其中 `sourceMetadata.tool.toolCall.name=send_message`，参数含同一 recipient/marker）。投递后 `undelivered/` 为空。复验汇总 `tmp/agy-address-validation/validation-report.json`。
- 限制/未通过项如实记录：接收 conversation 的 provider `transcript_full.jsonl` 已证明消息到达；本轮页面截图 `03-message-arrived.png` 没显示 marker，App history API 也没有把该 `SYSTEM_MESSAGE` 映射成 user row，下一回合读取未证明，不能把这两项记为通过。当前运行构建 SHA `dce3814c` 不包含 develop 上的 `a9f9fb258` 入站历史呈现改动，需 merge 对齐后重建复验；本轮还观察到后续 UI send 将 session model 回退为 `gemini-4-hydrogen-high` 并被 ACP 以 `Unknown model ID` 拒绝，需单独排查模型状态一致性。
- 当前复验更新（2026-12-09，develop build `f214579c826a32a701ebb9c5327f8a9eb160dafe`）：为隔离 session 以 ABI 管理的 `gateway-local` / `v4.1flash` profile 建立新的 Gateway-backed agy resident；曾观察到该 session 的持久 model/profile pair 被 UI send 重新写成 `gemini-4-hydrogen-high` / `gateway-local`，ACP 因 Gateway catalog 不接受该模型返回 `Unknown model ID`。在消息复验期间经模型 API 显式选择 `v4.1flash` 并重开 resident 后，后端读取到 `serviceProfileId=gateway-local, model=v4.1flash`。模型一致性复验必须使用新隔离 session：UI 重新打开时选择器仍显示 Google default 是观察到的状态，不能声称已修复或通过。
- 当前复验更新：场景运行器扩展读取页面 `[data-resident-address]` 与 host `sendAddress` 并执行复制/读回剪贴板；测试覆盖地址非空、地址等于 binding、剪贴板等于地址与可见 `send_message` 文案，并有错误负控。develop 对齐后 3 steps / 3 checkpoints 全通过；报告 `tmp/agy-address-validation/scenario-rerun/report.json`，截图 `step-1-open-session.png`、`step-2-resident-address-read.png`、`step-3-resident-address-copy.png`。该场景复验前显式启动了隔离 resident host。
- 当前复验更新（2026-12-09，develop build `f214579c826a32a701ebb9c5327f8a9eb160dafe`）：实际打开该隔离 resident route 时，UI 展示 `gemini-4-hydrogen-high`，但 session row / `/active-model` 是 `v4.1flash` + `gateway-local`。原因是 `useChatProviderState` 只以 `selectedSession?.id` 加载持久 selection；新建/路由 session 的 id 由 `currentSessionId` 持有而 sidebar `selectedSession` 仍为 null，于是 composer fallback 读取 Google 默认 model，发送帧携带默认值，服务器把 model row 更新为该值，ACP gateway catalog 随后拒绝 `session/set_model gemini-4-hydrogen-high`。修复：hook selection key 使用 `selectedSession.id ?? currentSessionId`，ChatInterface 将当前 route session id 传入 hook。回归测试 `src/modules/chat/tests/chatProviderModels.test.ts` 的 route-owned session case 断言 UI model=`v4.1flash` / binding=`gateway-local`。更新后隔离 UI scenario 通过 3 steps / 3 checkpoints；真实 composer send 报告 `tmp/agy-address-validation/model-sync-probe-report.json` 记录发送前后 row/profile、active-model、UI label 和实际 agy transcript `PLANNER_RESPONSE.model=v4.1flash` 且唯一 marker 回复成功。此读数证明修复在 route-owned existing session 情形下对齐三处模型事实。
- 最终 develop 对齐构建复验（2026-12-09）：交付树 `d669a7d9c557249284523e827d743ab63bf666be`（`dist-server/build-info.json` 同 SHA；已包含 `a9f9fb258` 入站历史呈现改动），隔离服务与 Vite 仅用于本次验证，未重启或更改生产服务。`tmp/agy-address-validation/final-scenario/report.json` 为 `ok:true`，3 steps / 3 checkpoints；step 1 的 app history 已显示 `role=unattended`、`ADDRESS_COPY_DELIVERY_PROBE_20261209`，step 2 显示地址与 host binding 一致，step 3 剪贴板逐字等于地址并显示 `Copied — agy send_message address`。截图：`tmp/agy-address-validation/final-scenario/step-1-open-session.png`（含入站 marker）、`step-2-resident-address-read.png`、`step-3-resident-address-copy.png`。
- 同页 Claude 对照：`tmp/agy-address-validation/same-page-compare-report.json` 为 `ok:true`，同一浏览器页内 agy 地址/剪贴板均为 `a0a9b633-254d-4797-a578-3789dc802b46`；Claude `peerName=CLAUDE_RESIDENT_READY`，地址格与剪贴板逐字相同，旧文案 `Copied`，`sendAddress=null`。截图 `tmp/agy-address-validation/claude-same-page.png`。
- 账本前后对拍限定在地址面板展示与复制操作：`tmp/agy-address-validation/ledger-copy-ab-report.json` 为 `ok:true, ledgerUnchanged:true`，messages 文件名/size/SHA 清单一致且 `undelivered/` 前后为空。此证据不声称真实 `send_message` 投递本身不写入账本；它证明的只是 UI 地址读/复制没有改写账本。
- 模型状态最终复验：`tmp/agy-address-validation/model-sync-probe-report.json` 为 `success:true`；UI、session row、`/active-model` 发送前后均为 `v4.1flash` / `gateway-local`；实际 composer turn 的 `PLANNER_RESPONSE.model=v4.1flash`，返回唯一 marker `MODEL_SYNC_OK_1796833532087`。模型回退修复现象复验通过。
- 最终交付树验证读数：`npm run typecheck` exit 0；针对性 Vitest 4 files / 22 tests pass；`node --test scripts/ui-scenario.test.mjs` 3/3 pass；`server/shared/tests/architecture-ratchet.test.ts` 6/6 pass，`server/index.ts` 2993 行；`npm run build` exit 0（仅既有 CSS minifier/Browserslist/large-chunk warnings）。全量 client/server suite 未运行。Chrome DevTools MCP 在独立浏览器 context 实际打开面板并点击 Copy，a11y 状态显示 Copied；该 MCP context 的剪贴板 read 被权限拒绝，故精确剪贴板值由同一 build 的 Playwright `same-page-compare-report.json` 与场景报告验证。

## Blocker（待外部，未 done）

DoD 1 的「用 agy 自己的 `send_message` 投递并证明到达」**未执行**：agy 个人额度耗尽。实测命令与读数：

```
$ agy -p "Reply with exactly: ok" --output-format json
error: Individual quota reached. ... Resets in 106h42m7s.
AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. ...","status":"RESOURCE_EXHAUSTED","error_code":429,...}
$ agy -p "Reply with exactly: ok" --model gemini-4-hydrogen-low --output-format json
（同样的 429 RESOURCE_EXHAUSTED）
```

`send_message` 是 agy 模型回合内才可调用的工具，没有额度就没有任何合规的调用途径；绕开它去写 `.system_generated/messages/` 或删 `undelivered/` 正是本条的红线。按 DoD 的「⛔ 地址只显示、不投递，不算落地」，本任务**不翻 done**，保持 needs-human；代码实现与全部 AC 已就绪并提交在 `task/gap-agy-resident-address-copy` 分支（worktree 保留）。

额度恢复后（约 2026-12-13）的续做：用同一隔离实例的地址 `eb974550-e1c5-4fc6-8fa2-bba2cee578dc`，在一个 agy 会话里调用 `send_message{Recipient: 该 id, Message: ...}`，然后 `agy --conversation eb974550-… -p ...` 读下一 turn step 0 的入站步，或直接在该会话 `transcript_full.jsonl` 里找 `sender=` 的 `agent_message`，把两处读数贴回本任务；同时补 Claude 常驻会话的页面级对照截图，之后即可把 needs-human 退回 ready 走 fan-in。

## Touches

- server/modules/session-hosts/session-hosts.routes.ts
- server/modules/session-hosts/index.ts
- server/index.ts
- server/modules/providers/index.ts
- src/shared/types/sessionHosts.ts
- src/modules/chat/transcript/ResidentStatusBar.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- server/modules/session-hosts/tests/residentSendAddress.test.ts
- server/modules/session-hosts/tests/session-hosts-routes.test.ts
- src/modules/chat/tests/residentStatusBarSendAddress.test.tsx
- scripts/scenarios/agy-resident-address.json
- scripts/ui-scenario.mjs
- scripts/ui-scenario.test.mjs
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/tests/chatProviderModels.test.ts
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- tasks/gap-agy-resident-address-copy.md

## Blocker

**2026-12-09T13:00:25.909Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/index.ts 2993→3001 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：fb0bf351-f6bc-4d8c-974a-e90ca8e29420
