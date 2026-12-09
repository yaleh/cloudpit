---
id: gap-agy-resident-address-copy
title: agy 常驻会话的地址格是空的：peerName 只有 Claude 有，agy 的可投递地址是
  provider_session_id（磁盘判据填，文案点名 agy send_message）
status: ready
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

- [ ] **AC1（服务端：有 brain 目录 → 非空，没有 → null）** 新增 `server/modules/session-hosts/tests/residentSendAddress.test.ts`：构造 provider 为 agy 的 resident reading，`providerSessionId: 'abc'` 且临时 `brainRoot/abc/` 存在 → 投影出的 `sendAddress === 'abc'`；同一 reading 但 `brainRoot/abc/` 不存在 → `sendAddress === null`；两臂的 `peerName` 与今天逐字相同。`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/residentSendAddress.test.ts` exit 0。
- [ ] **AC2（前端：地址格显示 conversation id，文案点名 send_message）** 新增 `src/modules/chat/tests/residentStatusBarSendAddress.test.tsx`：agy 常驻且 `sendAddress = '9bf49b76-…'` 时 `[data-resident-address]` 的 textContent **逐字**等于该 id；复制控件可点，复制成功后可见文案里出现 `send_message`（断言渲染出的字符串，不断言 key 名）；`sendAddress` 为 null 而 `peerName` 非空时回落到 `peerName`（Claude 不回归）。`npx vitest run src/modules/chat/tests/residentStatusBarSendAddress.test.tsx` exit 0。
- [ ] **AC3（i18n）** 新 key 在 `src/modules/i18n/locales/en/chat.json` 与 `src/modules/i18n/locales/zh-CN/chat.json` 同时存在且非空；`npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts` exit 0（新 key 不得引入重复键）。
- [ ] **AC4（类型与范围）** `npx tsc --noEmit -p server/tsconfig.json` exit 0、前端 typecheck exit 0、改动文件 `npx eslint` 0 error；`git diff develop --name-only` 全部落在 `## Touches` 内。
- [ ] **AC5（不新增投递通道）** diff 内没有任何对 `brain/<id>/.system_generated/messages/*.json` 的写入、没有任何 `undelivered/` 的删除；地址只从磁盘**读**判据（`existsSync`/`statSync` 级）。

## DoD

AGENTS.md「UI 验证」两条都要：

1. **MCP 浏览器实际操作 + 截图**：真实运行的页面上，一个 agy 常驻会话的地址格显示出该会话的 conversation id；点复制，把剪贴板内容读回来**等于**该 id；然后用 **agy 自己的 `send_message`** 向这个地址发一条消息，并证明它真的到达（该会话 history 里出现，或它下一次 turn 的 step 0 读到，两种都贴）。截图存 `tmp/`（地址格、复制后文案、消息到达三处）并贴进本任务。⛔ 地址只显示、不投递，不算落地。
2. **场景运行器报告**：`node scripts/ui-scenario.mjs scripts/scenarios/agy-resident-address.json` 跑一条覆盖「agy 常驻 → 地址非空 → 复制」的场景（无既有场景则新建），贴出 JSON 报告与检查点截图。
3. **Claude 不回归**：同一页面上 Claude 常驻会话的地址格仍显示 CLI 注册名、复制仍是旧文案（`peerName` 没被本条改写），给一张对照截图。
4. **agy 账本未被动过**：`brain/<id>/.system_generated/messages/` 与 `undelivered/` 在操作前后 `ls` 对拍一致。

## Touches

- server/modules/session-hosts/session-hosts.routes.ts
- src/shared/types/sessionHosts.ts
- src/modules/chat/transcript/ResidentStatusBar.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- server/modules/session-hosts/tests/residentSendAddress.test.ts
- src/modules/chat/tests/residentStatusBarSendAddress.test.tsx
- scripts/scenarios/agy-resident-address.json
- tasks/gap-agy-resident-address-copy.md
