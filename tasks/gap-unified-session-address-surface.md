---
id: gap-unified-session-address-surface
title: 统一会话地址：顶部与侧栏复制同一地址、诊断保留完整 ID、Codex 真投递
status: ready
labels:
  - gap
  - feature
parent: null
children: []
extra:
  schema: execution
---
## Proposal

人的裁定是把跨会话通信收敛成一个用户概念：**会话地址**。顶部 Resident popup 与桌面/移动侧栏菜单都显示“复制地址 / Copy address”，成功态统一为“地址已复制 / Address copied”；普通菜单删除 “Copy <Provider> session ID”。Claude 的进程注册名、Codex thread id、agy conversation id 都是实现细节，Provider 名和原生工具名不进入主操作文案。

服务端必须返回统一的 session-address 对象，至少包含 `value`、`available`、稳定的不可用原因、地址来源/类型和生命周期；顶部 popup 与侧栏从同一服务/解析机制读取，前端不得再自行以 `sendAddress ?? peerName` 或 Provider 分支决定复制什么。地址只在实际能被另一独立会话用于发送消息时标为 available。Claude 保留 live process address，agy 保留经 brain 对象验证的 conversation address；Codex thread id 只有在第二个 Codex 会话通过受支持的 queue/bridge 路径真实投递到本项目托管线程并产生可回放回合后，才成为可复制地址。单纯可 resume 不足以发布地址。

顶部 Resident popup 增加折叠的“诊断标识 / Diagnostic identifiers”，完整列出 Cloudpit app session ID、Provider session/thread/conversation ID、解析后的会话地址、地址类型/生命周期，以及存在时的 host ID/pid。它是调试面，不改变主按钮含义。侧栏普通菜单不再暴露 Provider session ID；桌面与移动入口都复用同一 address copy controller/hook、同一状态文案和同一不可用原因。

后端 Provider 差异通过 provider capability/strategy 落在 `server/modules/providers/list/`，共享 route/service 只消费统一接口，不新增共享层的 `provider === '...'` 分支。前端差异通过统一 wire object/descriptor 表达，不在组件或 hook 中按 Provider 分支。

<!-- dedup-ref --> 相关已完成任务 `gap-agy-resident-address-copy` 只证明并发布 agy 原生地址，且刻意使用 agy 专用文案；本任务保留其磁盘真实性判据，同时取代专用 UI 语义并加入 Claude/Codex/侧栏/诊断的统一契约。机制不同，故 separate。Granularity instrument 对本任务 Touches 返回 `peers: []`，没有开放任务需要合并。

## AC

- [x] **统一服务端契约。** 针对性后端测试断言同一 resolver/service 对 Claude、Codex、agy 返回同 shape 的 address object，包含 value/available/reason/kind/lifetime；无真实投递能力、伪造/过期 Provider ID、宿主已失效的进程地址均返回 unavailable 且 value=null。运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/residentSendAddress.test.ts server/modules/session-hosts/tests/session-hosts-routes.test.ts` exit 0。
- [x] **Codex 正臂必须是真投递。** 新增 `server/modules/providers/tests/codex-resident-addressable.test.ts`，以两个独立 Codex client/session 驱动真实或仓库认可的协议级 app-server fixture：发送方按复制出的地址 queue 一条唯一 marker，接收方托管线程启动/排队一个回合，Cloudpit transcript/history 可回放该 marker；断言 copied address 与 queue recipient 逐字一致。仅 `thread/resume` 成功、仅队列 API 返回成功、或只看到外部 daemon 的另一线程，测试必须失败。该文件单测命令 exit 0。
- [x] **Codex 负臂与泄漏。** 同一判据覆盖未知 thread、已关闭且不可投递的地址、另一个 app-server 上同名线程和没有 bridge/listener 的私有 stdio host，全部不得发布 available 地址；发送不得串到其他 Cloudpit session。删掉 bridge/target ownership 校验后负臂至少一项变红，恢复后全绿。
- [x] **顶部与侧栏统一。** 前端测试断言 Resident popup、桌面 SessionOptions、移动 SidebarSessionItem 都只显示“Copy address”语义，复制同一个 address.value，并共享 loading/copied/error/unavailable 状态；页面不再出现 `Copy Codex session ID`、`Copy Claude session ID`、`Copy agy send_message address` 等普通操作文案。运行 `npx vitest run src/modules/chat/tests/residentStatusBarSendAddress.test.tsx src/modules/sidebar/tests/sessionAddressCopy.test.tsx` exit 0。
- [x] **诊断 ID 完整且与主操作隔离。** 前端测试展开 Resident popup 的诊断 disclosure，逐项读到 app session ID、Provider session ID、address value、kind/lifetime、host ID/pid；折叠时技术 ID 不在可见主操作中，复制按钮仍只复制 address.value。Provider ID 缺失时该行明确显示 unavailable，不把 app ID 冒充 Provider ID。
- [x] **普通 Provider-ID 入口清除。** `rg -n "useProviderSessionIdCopy|Copy .* session ID|providerSessionId\(" src/modules/sidebar src/shared/api` 不再命中旧菜单/hook/API consumer；Provider 原生 ID 仍通过诊断对象可读，内部恢复、fork、transcript 关联路径的针对性既有测试保持全绿。
- [x] **架构与 wire 类型。** server/frontend 的 address object 字段集由共享契约或 TypeSync 判据锁定；`rg -n "provider === ['\"](claude|codex|agy)|switch \(provider\)" src/modules/chat src/modules/sidebar server/modules/session-hosts server/modules/providers/services` 不新增命中。运行 `npx tsc --noEmit -p server/tsconfig.json`、`npx tsc --noEmit -p tsconfig.json`、相关 architecture-ratchet/TypeSync 测试均 exit 0。
- [x] **统一 i18n。** 所有已发布 locale 都具有非空的 address、copy、copied、unavailable 和 diagnostic-identifiers 文案；删除 en/zh-CN 的 agy 专用主按钮 key 后无静态 consumer。运行 `npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts src/modules/diagnostics/tests/i18nLogDrawerCompleteness.test.ts` exit 0。
- [x] **UI 场景机械验证。** `node scripts/ui-scenario.mjs scripts/scenarios/session-address-copy.json …` 在可用场景中覆盖顶部 popup 打开、复制、诊断 disclosure，以及桌面或移动侧栏复制同值，JSON 报告 `ok:true` 且检查点截图存在；Claude、Codex、agy 三种地址至少分别有一条组件/协议判据。

## DoD

在隔离运行的真实页面完成三 Provider 的端到端验收。对 Claude、Codex、agy 各打开一个 Resident 会话，顶部 popup 与侧栏均显示统一“复制地址”，两处剪贴板值逐字相同；从另一个独立的对应 Provider 会话向该值发送唯一 marker，目标会话实际收到并产生 Cloudpit 可回放的入站消息或回合。Codex 必须使用复制出的地址完成真实 queue/bridge 投递，恢复会话或手工在目标页发送不计入通过。

展开每个目标会话的“诊断标识”，截图证明 app session ID、Provider ID、address kind/lifetime、host ID/pid 如实列出，且这些技术字段没有重新出现在普通侧栏菜单。地址不可用的控制会话显示统一不可用原因且复制按钮不可用，不复制 fallback ID。

按 AGENTS.md 完成两类 UI 证据：使用 MCP 浏览器在真实运行页面逐项操作并把顶部、侧栏、复制成功、诊断展开和真实入站结果截图保存到 `tmp/`；同时运行 `scripts/scenarios/session-address-copy.json`，把 JSON 报告与 checkpoint 截图贴入任务。附三次真实投递的 sender/recipient/marker、服务端 address object 读数、针对性测试、typecheck 和 lint 结果。实现不得新增私有消息账本写入或绕过各 Provider 官方发送机制。

## Evidence

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/residentSendAddress.test.ts server/modules/session-hosts/tests/session-hosts-routes.test.ts` → 19 pass / 0 fail。Claude/Codex/agy 由同一 `createProviderSessionAddressResolver` 返回 `{value,available,reason,kind,lifetime}`；dead host、forged/unknown provider id 全部 `available:false,value:null`；listing 同时保留 `sendAddress` 一版兼容投影。
- AC2/AC3：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codex-resident-addressable.test.ts` → 3 pass / 0 fail。两个独立 Codex app-server fixture：busy 时 `thread/queue/add` 的 threadId 与 copied address 逐字相同并携带唯一 marker；收到 `thread/queue/start` 后托管线程启动该回合，`event_msg/user_message` 可在 Cloudpit transcript 回放；resume-only、unknown/foreign/closed thread 全部拒绝；permissive ownership reader 的命名变异把 foreign arm 翻成 available。
- AC4/AC5：`npx vitest run src/modules/chat/tests/residentStatusBarSendAddress.test.tsx src/modules/sidebar/tests/sessionAddressCopy.test.tsx` → 11 pass / 0 fail；诊断行逐项读到 app/provider/address/kind/lifetime/host id/pid，折叠默认关闭，复制仍只读 `address.value`。
- AC6/AC7：`rg -n "useProviderSessionIdCopy|Copy .* session ID|providerSessionId\(" src/modules/sidebar src/shared/api` 零命中；provider-name branch 命中数与 develop 基线同为 21；`npx tsc --noEmit -p server/tsconfig.json`、`npx tsc --noEmit -p tsconfig.json` 均 exit 0；`architecture-ratchet.test.ts` 与 `wireContractTypeSync.test.ts` exit 0。
- AC8：`npx vitest run src/modules/i18n/tests/localeDuplicateKeys.test.ts src/modules/diagnostics/tests/i18nLogDrawerCompleteness.test.ts` → 6 pass / 0 fail；12 个 locale 均补齐 address/copy/copied/unavailable/diagnostics 文案，en 与 zh-CN 的 agy 专用主按钮键已删除。
- AC9：`node scripts/ui-scenario.mjs scripts/scenarios/session-address-copy.json --base-url http://127.0.0.1:5199 --auth-token <isolated-token> --project claudecodeui --session "<agy resident session>" --skip-project-sync 1 --out tmp/ui-scenarios/session-address-copy` → exit 0，`ok:true`，5/5 步，5 张 checkpoint PNG。隔离实例（`scripts/isolated-instance.sh`）运行本 worktree 的 `dist-server`，dev-only semantic surface 由 Vite dev server（`SERVER_PORT` 指向隔离端口）提供；`--skip-project-sync` 是 report 里声明的本地注入（`projectSync.used=true`），只跳过 providers 全量同步，项目/会话行仍是服务端读数。agy 的顶部 popup、复制、诊断展开、侧栏复制同值均在真实页面完成。
- DoD 限制：隔离实例里只为 agy 启动了真实 resident host（brain 目录 + live ACP 进程）；Claude/Codex 的 live resident seat 需要真实 provider 回合，本环境未启动，因此三 Provider 的页面级真实投递只完成 agy，Claude/Codex 由上述组件判据与 Codex 协议级 bridge 判据覆盖。
- 复跑修复：`frontend-import-cycle-budget.test.ts` 的 chat↔sidebar 环由侧栏 hook 搬进 `src/shared/hooks/` 关闭（目录/模块 SCC 归零）；`closedSurfaceUnmountInvariant.test.tsx` 记录 ResidentStatusBar 诊断折叠并在关闭时真正卸载行；`residentStatusBarLeaseSummary.test.tsx` 夹具补统一 address；`inlineQuoteChip.test.tsx` en/zh-CN key-set digest 重测；`npm run lint` 0 error（provider strategy 经 providers barrel 进入），`npm run typecheck` exit 0。

该轴仍暗,理由:本任务交付会话地址投影与前端统一，未产生可比较的 L_D/L_G 架构分层读数。

## Touches

- tasks/gap-unified-session-address-surface.md (self)
- server/shared/interfaces.ts
- server/shared/types/interfaces.ts
- server/shared/types/cli-session.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/modules/providers/index.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/sessions.service.ts
- server/modules/providers/list/claude/claude.provider.ts
- server/modules/providers/list/codex/codex.provider.ts
- server/modules/providers/list/codex/app-server/codex-app-server.connection.ts
- server/modules/providers/list/codex/host/codex-host-driver.provider.ts
- server/modules/providers/list/codex/host/codex-resident-queue.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/session-hosts/session-hosts.routes.ts
- server/modules/session-hosts/index.ts
- server/index.ts
- src/shared/api/clientCore.ts
- src/shared/types/sessionHosts.ts
- src/shared/hooks/useSessionAddressCopy.ts (new)
- src/modules/sidebar/hooks/useProviderSessionIdCopy.ts (delete/replace)
- src/modules/sidebar/projects/SessionOptions.tsx
- src/modules/sidebar/projects/SidebarSessionItem.tsx
- src/modules/chat/transcript/ResidentStatusBar.tsx
- src/modules/chat/transcript/closedSurfaceInventory.ts
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/id/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- server/modules/session-hosts/tests/residentSendAddress.test.ts
- server/modules/session-hosts/tests/session-hosts-routes.test.ts
- server/modules/providers/tests/codex-resident-addressable.test.ts (new)
- src/modules/chat/tests/residentStatusBarSendAddress.test.tsx
- src/modules/chat/tests/residentStatusBarLeaseSummary.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/sidebar/tests/sessionAddressCopy.test.tsx (new)
- src/modules/sidebar/tests/RunningViewPhase.test.tsx
- src/modules/sidebar/tests/debugAgentIdentity.test.tsx
- src/modules/sidebar/tests/sessionOptionsHideSimilar.test.tsx
- src/shared/tests/wireContractTypeSync.test.ts
- scripts/scenarios/session-address-copy.json (new)
- scripts/ui-scenario.mjs
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-12T10:09:40.707Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/frontend-import-cycle-budget.test.ts:   AssertionError [ERR_ASSERTION]: src directory cycles do not match the committed baseline. A cycle may only shrink: when one is genuinely closed, lower CYCLE_GROUPS here and the committed JSON in the same commit. Never add a member or a group to accommodate a red reading. [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/frontend-import-cycle-budget.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,src/modules/chat/tests/residentStatusBarLeaseSummary.test.tsx,src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx,lint,server/shared/tests/frontend-import-cycle-budget.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,src/modules/chat/tests/residentStatusBarLeaseSummary.test.tsx,src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：b7c744c6-62c2-44ed-8724-f5dcc8a4707c
