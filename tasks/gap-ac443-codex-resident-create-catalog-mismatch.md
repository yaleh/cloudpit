---
id: gap-ac443-codex-resident-create-catalog-mismatch
title: "AC-443 green again: Codex resident e2e first send must survive a model
  default absent from the isolated-HOME catalog"
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-443
---
## Proposal

<!-- dedup-ref --> 机制去重（2026-12-08，root=/data/home/yale/work/claudecodeui）：`grep -l '^goal_ac: *AC-443' tasks/*.md` 只命中 `gap-ac443-codex-resident-ui-e2e`（status=done，2026-10-30 落地）——done 不是重复，是本轮判据再次变红的证据；todo/ready/needs-human 中没有任何任务声明 AC-443。相关但不同机制、已落地的 `gap-codex-model-catalog-drift`（done，2026-12-08）只同步了 curated 目录与前端 fallback，未改 e2e/playwright（见下）。`task-granularity-advice --touches ... --json` → `peers: []`、`mentions: []`、`reasons: []`。决定：无在飞 peer，独立立案。

**判据与当下读数。** AC-443 的 criterion 是 `npx playwright test e2e/codex-resident-ui.spec.ts`。2026-12-08T11:49:15Z 的驱动复跑 exit 1：`1 failed ... codex declares resident, and the switch-on send creates a resident session`，其后 3 条 `did not run`。失败的不是任何常驻 UI 断言，而是 `expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/session\/[^/]+$/)` 超时：页面停在 `/`，DOM 里是 `Failed to start a new session: Failed to create session (400)`。

**根因（本轮直接复现，不是推断）。** 该次运行的 Playwright trace（`~/.cache/quay-e2e-tmp/quay-e2e-695sNm/test-results/.../trace.zip`）里，`POST /api/providers/sessions` 的请求体逐字为：

```
{"provider":"codex","projectPath":"<dataDir>/codex-resident-workspace","initialMessage":"hold-the-turn codex resident first turn","model":"gpt-6.2-sol","modelProviderId":null,"effort":"default","permissionMode":"default"}
```

响应 400（content-length 382）。用同一份 auth.db 启动 e2e server bundle（隔离 `HOME=<dataDir>`、无 `~/.codex/auth.json`），重放同一请求得到：

```
{"success":false,"error":{"code":"MODEL_UNKNOWN","message":"Unknown codex model \"gpt-6.2-sol\". Supported models: gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-6.1-terra, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5.", ...}}
```

同一 server 的 `GET /api/providers/codex/models` 返回 `DEFAULT=gpt-6.1-sol`、`OPTIONS=[gpt-6.1-sol,gpt-6-astra,gpt-6-sol,gpt-6-luna,gpt-5.6-sol,gpt-6.1-terra,gpt-5.6-terra,gpt-5.6-luna,gpt-5.5]` —— 这是**打包 CLI 的 bundled 目录**（隔离 HOME 无账户刷新）；`gpt-6.2-sol` 只存在于**账户刷新后的 curated 目录**。客户端 `FALLBACK_DEFAULT_MODEL.codex` 在 `src/modules/chat-session/hooks/useChatProviderState.ts:31-37` 是 `gpt-6.2-sol`，`useChatComposerState.ts` 在 catalog 尚未 hydrate 时就把 `currentProviderModel` 原样写进创建请求（`src/modules/chat-composer/hooks/useChatComposerState.ts:657-673`）；catalog 到达后的 reconciliation（`useChatProviderState.ts` 的 `pickStoredOrCurrent` effect）还没来得及把 6.2 改成 6.1，发送已经发生。服务端 `prepareSessionLaunchSelection` → `assertSelectableModel` 用同一路径的 live 目录拒绝未知模型（400），行尚未创建，页面永远到不了 `/session/<id>`。

**为什么 2026-10-30 的修复没有守住。** 早先的 `gap-ac443-codex-resident-ui-e2e` 绿在一个偶然对齐上：当时客户端 fallback 默认值（`gpt-5.6-sol` 一系）恰好是 bundled 目录成员，隔离 HOME 下的 create 能过。2026-12-08 07:31 的 `1f6840436 codex: align curated model catalog with packaged CLI account reading` 把 `FALLBACK_DEFAULT_MODEL.codex` 改成账户实测默认 `gpt-6.2-sol`（同一落地的 `gap-codex-model-catalog-drift` 证据记录 bundled visible 9 项**不含** 6.2-*）；该 commit 的 `--name-only` 没有任何 `e2e/` 或 `playwright` 文件。于是 e2e 的隔离 world 里，客户端默认值不再是服务端能解析的成员，判据从第一条腿就红。

**要建的东西（方向，非唯一实现）。** 让「前端在 catalog hydrate 之前拿到的默认模型」永远不可能把新会话创建打成 400：优先在产品侧收口——创建请求不携带一个服务端解析目录不接受的 model（catalog 未就绪时不带 model、让服务端用自身 DEFAULT；或对 `MODEL_UNKNOWN` 以不带 model 重试一次并记录），且 picker 显示值与实际创建/存储值一致。测试侧可从服务端自己的 `GET /api/providers/:provider/models` 派生期望值，⛔ 不在 spec/playwright.config 里硬编码 `gpt-6.x` 等目录成员，否则下一次账户目录漂移会再次静默打红或假绿。服务端的「未知模型 400」语义本身不改。

## AC

- [ ] AC1 **判据入口为绿**：`npx playwright test e2e/codex-resident-ui.spec.ts` 退出 **0**，输出 `4 passed`、`0 failed`，四条腿各自 test 名都在 passed 列表（第一条不再 `did not run`）；完成记录贴出末尾 12 行与整次耗时。红态基线（立案时）：exit 1，`codex declares resident, and the switch-on send creates a resident session` 失败、其余 3 条 `did not run`，页面错误逐字为 `Failed to start a new session: Failed to create session (400)`。
- [ ] AC2 **根因读数**：完成记录贴出立案时的复现读数——请求体 `model:"gpt-6.2-sol"` 与响应 `400 MODEL_UNKNOWN` 的逐字 `details.supported`（不含 gpt-6.2-sol），以及隔离 HOME 下 `GET /api/providers/codex/models` 的 `DEFAULT`/`OPTIONS`。
- [ ] AC3 **默认值缺员不再落 400 的产品保证**：新增/收紧测试断言「catalog 不含客户端当前默认值时，创建请求携带的 model 不是该未知值（改为 catalog 成员，或省略让服务端用 DEFAULT），且创建成功后的行 model ∈ 服务端 catalog `OPTIONS`」；`npx vitest run src/modules/chat/tests/composerNewSessionSelection.test.tsx` 退出 **0**，贴出 tests/pass/fail 与关键断言行。⛔ 不许放宽成「不报错即可」。
- [ ] AC4 **判据不硬编码目录成员**：`grep -nE 'gpt-[0-9]' e2e/codex-resident-ui.spec.ts playwright.config.ts` 无命中（期望值从 `GET /api/providers/codex/models` 读，或完全不出现）；完成记录贴出该命令的空输出或零命中读数。
- [ ] AC5 **兄弟判据与类型**：`npx vitest run src/modules/chat/tests/chatProviderModels.test.ts src/modules/chat/tests/composerNewSessionSelection.test.tsx` 退出 **0**；`npm run typecheck` 退出 **0**；完成记录贴出 tests/pass/fail 与 exit 码。
- [ ] AC6 **范围与 anti-drift**：anti-drift checker 打印 `ANTI-DRIFT OK`，`git diff --name-only develop...HEAD` 只含 `## Touches` 内文件；完成记录贴出两者。

## DoD

判据必须以**真实浏览器 + 真实服务端进程**跑通（隔离 `HOME=<dataDir>`、无真实 OpenAI 凭据）；四条腿读数来自浏览器 DOM 与服务端投影，不是判据自己写的常量。完成记录必须贴出：

(a) AC1 的 exit 码、末尾 12 行、整次耗时；
(b) AC2 的 400 复现读数与 live catalog `DEFAULT`/`OPTIONS`；
(c) AC3 的测试计数与断言行，并说明模型最终以哪个值创建、该值为何是服务端 catalog 成员；
(d) 反向臂：把客户端 fallback 默认值临时改回一个不在服务端 catalog 的 slug（或让测试目录缺该值）⇒ AC1 在创建处红（逐字失败行进记录），还原后 AC1 绿——证明修复是因果，不是跳过断言或改 spec 断言；
(e) AC5 的兄弟判据与 typecheck 读数；
(f) AC6 的 `ANTI-DRIFT OK` 与 diff 清单。

本任务不改 capabilities（AC-442）、不改 queue 协议语义（AC-436）、不改 lifecycle/restore（AC-441）、不改审批（AC-438）；遇到这些面的缺口只登记。

## Touches

- e2e/codex-resident-ui.spec.ts
- playwright.config.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-session/utils/session/sessionCreation.ts
- src/modules/chat/tests/chatProviderModels.test.ts
- src/modules/chat/tests/composerNewSessionSelection.test.tsx
- tasks/gap-ac443-codex-resident-create-catalog-mismatch.md

若修复最终落在其他文件，先经 `task_write` 把该文件补进 Touches 再改（anti-drift 只认本任务声明的路径）。
