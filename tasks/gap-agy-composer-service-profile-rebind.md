---
id: gap-agy-composer-service-profile-rebind
title: agy composer 跨 service-profile 切换模型：显式 rebind 确认流、错误可见、默认值不脏与原子 close+rebind
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-profile-bound-model-selection
  - gap-agy-cross-profile-restore-evidence
  - gap-agy-service-profile-settings
  - gap-agy-gateway-acp-binding
---
## Proposal

**缺陷。** agy 会话在 `sessions.service_profile_id` 上绑定一个 service profile（`google-official` 或某个 gateway profile）。composer 的模型菜单会把 Google Official 的 catalog 与每个 gateway profile 的 catalog 合并展示，但每次点击都走普通的 `POST /api/providers/:provider/sessions/:sessionId/active-model`。跨 profile 的模型（例如官方会话里的 `v4.1flash`，其 `binding.id = tokyo-alpha`）会被 `assertAgyModelSwitchAllowed` 以 **409 `AGY_PROFILE_REBIND_REQUIRED`** 拒绝。

后端已经提供显式 rebind 路由 `POST /api/providers/agy/sessions/:sessionId/service-profile`，并且跨 profile 的 `session/load` 历史保留已有隔离实测证据（本仓库的 cross-profile restore harness）。但前端没有任何调用点：`selectProviderModel` 收到 409 后把服务端消息压成一句 generic message，`ChatInterface` 只 `console.error`；更糟的是它在请求前就写了 `localStorage` 的 provider 默认模型。用户看到的是“点 v4.1flash 没反应”，下次新建会话却可能已经默认到 gateway。

**为什么现在做。** 同 profile 内切换（high→xhigh、tokyo-alpha 内 v4.1flash↔v4pro）已正常；唯一不可用且用户高频遇到的是跨 profile。把它做成显式确认后的 rebind，就能在不改变“不得静默更换 endpoint/account”原则的前提下补齐这条路径。

**明确不做。** 不实现 agy 历史消息编辑/重发；不改 `supportsCustomModels`；不把跨 profile 切换改成静默；不在有 in-flight turn 时关闭 resident host；不修改 agy 私有 conversation store。

## Plan

1. **客户端 API。** 在 `src/shared/api/clientCore.ts` 增加 `setSessionServiceProfile(provider, sessionId, { serviceProfileId, model, closeHost? })`，对应 `POST /api/providers/agy/sessions/:sessionId/service-profile`，返回 `{ model, serviceProfileId, profileLabel, changed }`。
2. **状态层。** 在 `useChatProviderState` 中给 `selectProviderModel` 增加 agy 跨 profile 分支。当前 profile 取 `activeSessionSelection.modelProviderId`（agy 的 binding 就是 service profile id）；若点击行的 `binding.id` 不同：
   - 返回 `{ scope: 'rebind-required', model, serviceProfileId }`，不写 `localStorage`、不改 `sessionSelection`；
   - 新增 `rebindProviderServiceProfile(...)`：视图确认后再调用服务端（优先原子 `closeHost: true`；若原子路由尚未就绪，则 `api.sessionHosts.close(sessionId)` 后调用 rebind），成功后用响应更新 `sessionSelection`，最后才调用 `setStoredProviderModel`。
3. **视图。** `ComposerModelMenu` 把“当前 profile”传给行渲染；`ChatInterface` 的 `handleSelectComposerModel` 收到 `rebind-required` 时弹出确认框，文案说明会关闭当前 Antigravity 进程、在新 profile 上重新加载同一段会话、历史保留。`isProcessing` 为真时直接显示“当前轮次运行中，结束本轮后再切换”，不关闭 host。
4. **错误面。** `selectProviderModel` / `rebindProviderServiceProfile` 解析响应体的 `code` / `message` 并抛出携带这两项的 error；`ChatInterface` 在 composer 上方渲染 `role="alert"` 的可见 notice，不得只 `console.error`。若服务端仍返回 `AGY_PROFILE_REBIND_REQUIRED`，把它当作“需要确认 rebind”的信号，而不是普通失败。
5. **默认值。** 会话内模型切换失败时不得改变 `${provider}-model` / `${provider}-model-provider`；成功后才提交。新建会话（无 sessionId）仍可立即写入默认值。
6. **服务端原子增强。** 在 `agy-profile-session-routes.ts` 的 rebind body 增加显式 `closeHost: true`（或等价的 `confirmServiceProfileChange: true`）。服务端在写绑定前：
   - 校验 `(serviceProfileId, model)` 是 catalog offer；
   - 读取 `sessionHostManager.liveHostForSession(sessionId)`；`host.state === 'busy'` ⇒ 409 `AGY_PROFILE_REBIND_HOST_BUSY`，不关闭进程、不写绑定；
   - 非 busy 且有 live host ⇒ `sessionHostManager.closeHost(host.hostId, 'superseded')`，然后写 binding；
   - 未传 `closeHost` 时保持现有“必须已关闭 host”的行为（旧调用者不受影响）。
   服务层可参照 `sessionsService.switchSessionLifecycleMode` 的“先查 busy → 关 host → 再写”顺序。
7. **i18n。** 确认框、运行中拒绝、错误 notice 的文案进 12 个 `chat.json`。

## AC

- [x] **AC1（客户端 API + 跨 profile 分流）** `src/shared/api/clientCore.ts` 有 `setSessionServiceProfile`，请求体包含 `serviceProfileId` 与 `model`；`useChatProviderState` 在 agy 会话上点击不同 `binding.id` 的 offer 时**不调用** `setSessionActiveModel`，而是返回 `scope: 'rebind-required'`，且该路径下 `localStorage` 的 `agy-model` 与 `agy-model-provider` 未改变。判据：`npx vitest run src/modules/chat/tests/agyServiceProfileRebind.test.tsx` 退出码 0，新增用例名可见；`rg -n "setSessionServiceProfile|rebind-required" src/shared/api/clientCore.ts src/modules/chat-session/hooks/useChatProviderState.ts` 退出码 0。
- [x] **AC2（确认后 close → rebind → 更新选择）** 前端测试用 fake api 记录调用顺序：确认前无 close/rebind；确认后先 `sessionHosts.close(sessionId)`（非 force）再 `setSessionServiceProfile`；成功后 composer 显示的 model 与 profile 变为 `v4.1flash` / `tokyo-alpha`，`sessionSelection` 更新且无需 reload；取消则三者都不发生。判据同 AC1 的 vitest 命令，退出码 0。
- [x] **AC3（busy 守卫）** `isProcessing` 为真时点击跨 profile 行：不调用 `sessionHosts.close`、不调用 rebind，显示“当前轮次运行中”的可见 notice。服务端原子路由在 `host.state === 'busy'` 时返回 409 `AGY_PROFILE_REBIND_HOST_BUSY`，进程仍存活且 binding 未变。判据：前端 vitest 用例 + `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-session-rebind.test.ts` 退出码 0。
- [x] **AC4（错误可见 + 默认值不脏）** 服务端返回 409 时，页面出现包含服务端 `code` / `message` 的 `role="alert"` notice（不是仅 console）；失败后 `agy-model` 与 `agy-model-provider` 仍为点击前的值。判据：vitest 用例断言 `document.querySelector('[role="alert"]')` 文本包含 `AGY_PROFILE_REBIND`，且 `localStorage.getItem('agy-model')` 等于旧值；退出码 0。
- [x] **AC5（服务端原子 close+rebind）** `POST /api/providers/agy/sessions/:sessionId/service-profile` 在 body `{ serviceProfileId, model, closeHost: true }` 时：offer 校验失败 ⇒ 400 且不关 host；host busy ⇒ 409 `AGY_PROFILE_REBIND_HOST_BUSY` 且 pid 不变；host idle ⇒ 先关闭（`HostCloseReason` 为 `superseded`）再写 `model` + `service_profile_id`，响应 `changed: true`；不传 `closeHost` 时 live host ⇒ 409 `AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST`（保持旧契约）。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-session-rebind.test.ts` 退出码 0，输出含上述四个分支。
- [x] **AC6（真实 app 验证）** 在真实运行的 app 上，用一个 binding 为 `google-official` 的 agy 会话：点击 `v4.1flash · tokyo-alpha` ⇒ 出现确认框；确认后 host 关闭并 rebind；composer 显示 `v4.1flash` / `Tokyo Alpha`；下一条 prompt 真实走 `v4.1flash`，且 `session/load` 回放历史（至少能看到上一轮 user/assistant 文本）。贴出浏览器截图、`GET /api/providers/agy/sessions/:id/active-model` 的 `{ model, serviceProfileId }` 读数、以及服务端/ACP 日志中 `set_model v4.1flash` 的证据。若 `v4.1flash` 在 catalog 中缺失，先给出 `GET /api/providers/agy/models` 的读数并停在 blocker，不得伪造。
- [x] **AC7（不回归 + 范围）** `npm run typecheck` 退出码 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-profile-binding.test.ts` 退出码 0；`git diff develop --name-only` 的全部改动都落在 `## Touches` 内。

## DoD

真实落地判据，不是“测试绿了”：

1. **跨 profile 切换真的可用。** 在真实运行的 app 里，一个 `google-official` 绑定的 agy 会话点击 `v4.1flash`（Tokyo Alpha）时先看到确认框；确认后 resident host 被关闭、binding 写成 `tokyo-alpha`、composer 显示 `v4.1flash` / `Tokyo Alpha`；下一条 prompt 在 ACP 日志里真实出现 `session/set_model` 的 `v4.1flash`，并且 `session/load` 回放了切换前的 user/assistant 历史。⛔ 只改 DB 而没有 `set_model` 读数不算。
2. **三条负路径都有可见反馈且不脏状态。** 取消：无 close、无 rebind、model/profile 不变；运行中：无 close、无 rebind、出现“当前轮次运行中”；服务端错误：页面显示服务端 `code`/`message`，`agy-model` / `agy-model-provider` 仍是旧值。⛔ 只 `console.error` 不算。
3. **原子路由四分支有测试读数。** offer 无效 400、host busy 409 且 pid 不变、host idle 关闭后写入、未传 `closeHost` 时 live host 409；贴出测试输出。
4. **证据齐全。** AC6 的截图、active-model JSON 读数、ACP `set_model` 日志；AC1–AC5 的测试命令与退出码。

## Evidence

实现提交：`c741c7e77`（worktree `task/gap-agy-composer-service-profile-rebind`）。

- AC1/AC2/AC3/AC4 前端：`npx vitest run src/modules/chat/tests/agyServiceProfileRebind.test.tsx` → **exit 0，4 passed**。渲染的是真实 `ChatInterface` + 真实 `useChatProviderState` + 真实 `ComposerModelMenu`，transport 为记录型 fake `@/shared/api`。
  - AC1：点击 tokyo-alpha 行后 `setSessionActiveModel` 调用数为 0，`agy-model` 仍为 `gemini-4-hydrogen-high`、`agy-model-provider` 仍为 null。
  - AC2：取消后无 close/rebind 且 trigger 仍为旧 model；确认后调用顺序为 `sessionHosts.close`（无 force）→ `setSessionServiceProfile`，trigger 变为 `v4.1flash (Tokyo Alpha)`；默认值只在成功后才写入。
  - AC3：`isProcessing=true` 时只出现 `role="alert"` 的 “current turn is still running” notice，无 close/rebind。
  - AC4：fake rebind 返回 409 `AGY_PROFILE_REBIND_HOST_BUSY` 后，`role="alert"` 文本含 code 与 message，`agy-model` / `agy-model-provider` 保持旧值。
- AC3/AC5 服务端：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-session-rebind.test.ts` → **exit 0，pass 1**，输出四分支：
  - (a) invalid offer -> 400, host untouched, binding unchanged
  - (b) busy host -> 409 `AGY_PROFILE_REBIND_HOST_BUSY`, pid=4242 unchanged, no close
  - (c) idle host -> close(`superseded`) BEFORE the write, `changed=true`
  - (d) live host without `closeHost` -> 409 `AGY_PROFILE_REBIND_REQUIRES_CLOSED_HOST`
  - 附加 (e) `google-official` 作为合法 rebind 目标 -> 200，pair 写入。
- AC6 真实 app（worktree 的 Vite dev server :5174，API/WS 代理到真实 server :3001，真实 DB `~/.cloudpit/auth.db`；会话 `b9a4dfa2-82d8-487e-891b-2ec78e6d037e`，切换前 `google-official` / `gemini-4-hydrogen-xhigh`，live resident host pid 3983754 idle）：
  - 确认框截图：`/data/home/yale/agy-rebind-evidence/03-confirm.png`（“Switch service profile? … Tokyo Alpha … the history is kept.”）。
  - 确认后：`POST /api/session-hosts/<id>/close` → 200（旧 host pid 3983754 之后不存在，closeReason=`user`）；`POST /api/providers/agy/sessions/<id>/service-profile` body `{"serviceProfileId":"tokyo-alpha","model":"v4.1flash","closeHost":true}` → 200；composer trigger 变为 `v4.1flash (Tokyo Alpha)`（`06-final-reply.png` 底部）。
  - `GET .../active-model` 读数：`{"model":"v4.1flash","serviceProfileId":"tokyo-alpha"}`（`/data/home/yale/agy-rebind-evidence/active-model.json`）。
  - ACP 日志 `/home/yale/.gemini/antigravity-cli/log/acp-server-20261209_110714-243081.log`（副本在 evidence 目录）：`ACP Request received: session/load` → `Loading/Resuming session eef56c41-…` → `ACP Request received: session/set_model` → `Switching model in session … to: v4.1flash` → `Making Gateway streaming request to http://127.0.0.1:26510/v1/chat/completions`（tokyo-alpha gateway）。
  - 下一条 prompt `Reply with exactly: REBIND_E2E_OK` 的真实 assistant 回复为 `REBIND_E2E_OK`（messages API 与截图 `06-final-reply.png`）；切换前的 user/assistant 历史仍在同一会话中。
- AC7：`npm run typecheck` → **exit 0**；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-profile-binding.test.ts` → **exit 0，4 passed**；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → **exit 0**（两个 oversize pin 上调，baseline note 已写 RECORDED CHANGE 理由）。`git diff develop --name-only` 全部文件都在本文件 `## Touches` 内（anti-drift 通过）。
- 实现说明：客户端确认路径先调用 `sessionHosts.close`（非 force），再调用带 `closeHost: true` 的原子 rebind（此时服务端已无 live host，直接写 binding）。服务端原子分支自身的 busy/idle/`superseded` 行为由 AC5 测试独立覆盖，不依赖客户端先关闭。
- suite 修复（2026-12-09）：本任务有意向 12 个 locale 增加 `composer.serviceProfileRebind` 键，导致 `src/modules/chat/tests/inlineQuoteChip.test.tsx` 的 en/zh-CN 整文件 leaf-key digest pin 失效（该文件注释本就规定“有意增键后重测”）。按既有先例重测并更新 `EN_KEY_SET_DIGEST`（`05255836…dd57`）/`ZH_KEY_SET_DIGEST`（`92b2b4c0…cbd3`）；`npx vitest run src/modules/chat/tests/inlineQuoteChip.test.tsx` → **exit 0，5 passed**。该测试文件已登记进 `## Touches`。

## ADR-007

- L_G server-file-graph: files=751 resolvedEdges=2531 sccs=[15,8,3,2]（`server-import-cycle-budget.test.ts` exit 0；本任务未新增目录/文件级 SCC）
- L_D phase-declare: 该轴仍暗,理由:本任务只改既有 agy provider 文件与既有前端模块，不新增 phase 声明，故无 L_D 读数可采。

## Touches

- src/shared/api/clientCore.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat/tests/agyServiceProfileRebind.test.tsx (new)
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- src/modules/i18n/locales/id/chat.json
- server/modules/providers/agy-profile-session-routes.ts
- server/modules/providers/agy-session-profile-binding.ts
- server/modules/providers/tests/agy-profile-session-rebind.test.ts (new)
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-agy-composer-service-profile-rebind.md

## Blocker

**2026-12-09T03:16:28.804Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/inlineQuoteChip.test.tsx: AssertionError [ERR_ASSERTION]: en key set unchanged [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/inlineQuoteChip.test.tsx,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：dc645b9d-a4df-47a9-9c71-3f5218c0aefe
