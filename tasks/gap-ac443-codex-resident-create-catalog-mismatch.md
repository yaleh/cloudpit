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

- [x] AC1 **判据入口为绿**：`npx playwright test e2e/codex-resident-ui.spec.ts` 退出 **0**，输出 `4 passed`、`0 failed`，四条腿各自 test 名都在 passed 列表（第一条不再 `did not run`）；完成记录贴出末尾 12 行与整次耗时。红态基线（立案时）：exit 1，`codex declares resident, and the switch-on send creates a resident session` 失败、其余 3 条 `did not run`，页面错误逐字为 `Failed to start a new session: Failed to create session (400)`。
- [x] AC2 **根因读数**：完成记录贴出立案时的复现读数——请求体 `model:"gpt-6.2-sol"` 与响应 `400 MODEL_UNKNOWN` 的逐字 `details.supported`（不含 gpt-6.2-sol），以及隔离 HOME 下 `GET /api/providers/codex/models` 的 `DEFAULT`/`OPTIONS`。
- [x] AC3 **默认值缺员不再落 400 的产品保证**：新增/收紧测试断言「catalog 不含客户端当前默认值时，创建请求携带的 model 不是该未知值（改为 catalog 成员，或省略让服务端用 DEFAULT），且创建成功后的行 model ∈ 服务端 catalog `OPTIONS`」；`npx vitest run src/modules/chat/tests/composerNewSessionSelection.test.tsx` 退出 **0**，贴出 tests/pass/fail 与关键断言行。⛔ 不许放宽成「不报错即可」。
- [x] AC4 **判据不硬编码目录成员**：`grep -nE 'gpt-[0-9]' e2e/codex-resident-ui.spec.ts playwright.config.ts` 无命中（期望值从 `GET /api/providers/codex/models` 读，或完全不出现）；完成记录贴出该命令的空输出或零命中读数。
- [x] AC5 **兄弟判据与类型**：`npx vitest run src/modules/chat/tests/chatProviderModels.test.ts src/modules/chat/tests/composerNewSessionSelection.test.tsx` 退出 **0**；`npm run typecheck` 退出 **0**；完成记录贴出 tests/pass/fail 与 exit 码。
- [x] AC6 **范围与 anti-drift**：anti-drift checker 打印 `ANTI-DRIFT OK`，`git diff --name-only develop...HEAD` 只含 `## Touches` 内文件；完成记录贴出两者。

## DoD

判据必须以**真实浏览器 + 真实服务端进程**跑通（隔离 `HOME=<dataDir>`、无真实 OpenAI 凭据）；四条腿读数来自浏览器 DOM 与服务端投影，不是判据自己写的常量。完成记录必须贴出：

(a) AC1 的 exit 码、末尾 12 行、整次耗时；
(b) AC2 的 400 复现读数与 live catalog `DEFAULT`/`OPTIONS`；
(c) AC3 的测试计数与断言行，并说明模型最终以哪个值创建、该值为何是服务端 catalog 成员；
(d) 反向臂：把客户端 fallback 默认值临时改回一个不在服务端 catalog 的 slug（或让测试目录缺该值）⇒ AC1 在创建处红（逐字失败行进记录），还原后 AC1 绿——证明修复是因果，不是跳过断言或改 spec 断言；
(e) AC5 的兄弟判据与 typecheck 读数；
(f) AC6 的 `ANTI-DRIFT OK` 与 diff 清单。

本任务不改 capabilities（AC-442）、不改 queue 协议语义（AC-436）、不改 lifecycle/restore（AC-441）、不改审批（AC-438）；遇到这些面的缺口只登记。

## Verification record（2026-12-08，worker round）

**实现（产品侧收口，均在 Touches 内）。**
- `src/modules/chat-session/utils/session/sessionCreation.ts`：`createChatSession` 在 mint row 之前读取**服务端同一个 catalog**（`GET /api/providers/:provider/models`，与 `assertSelectableModel` 同源 `providerModelsService.getProviderModels`）。请求的 model 是成员 ⇒ 原样携带；不是成员 ⇒ 换成 catalog 的 `DEFAULT`（正是 `pickStoredOrCurrent` hydration 后把 picker 归到的值，故显示与存储一致）；catalog 不可读/未 hydrate ⇒ 不带 model，由服务端声明默认兜底。创建结果新增返回实际给出的 model。
- `src/modules/chat-composer/hooks/useChatComposerState.ts`：**首个 `chat.send` 携带创建实际给出的同一 model**。`chat.send` 会把帧里的 model 写回行（`provider-models.service.ts` 的 `setSessionModel`：「Called from chat.send on every turn」），不改这里行会被立刻覆写回被 catalog 拒绝的值。
- `src/modules/chat/tests/composerNewSessionSelection.test.tsx`：三条腿——成员 model 原样；缺员 → catalog 成员（创建 + 首发送）；catalog 不可读 → 创建与首发送都不带 model。
- `src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx`：被波及的兄弟测试（它的 `@/shared/api` mock 缺 `models`，新目录读取把它读成「不可读 ⇒ 不带 model」，令其 `payload.model` 断言红）。补上与该 mocked world 一致的 catalog（`DEFAULT/OPTIONS = claude-sonnet-4-5`）——生产行为未因此放宽。
- `e2e/codex-resident-ui.spec.ts`、`playwright.config.ts` 未改（本就不含目录成员硬编码）。

### (a) AC1

`npx playwright test e2e/codex-resident-ui.spec.ts` → **exit 0**；末尾 12 行：

```
queue.withdrawVisible=true queue.withdrawnAfter=true
queue.queueDeleteCalls=1 (thread/queue/delete shared=1) queue.depthBefore=0 queue.depthAfter=0
  ✓  3 e2e/codex-resident-ui.spec.ts:410:1 › a busy send is a withdrawable row, and withdrawing empties the process queue (251ms)
seeded.sessionId=e2e-codex-resident-shell lifecycle_mode=resident
shell.nav=1079ms failure=null url=http://127.0.0.1:9799/session/e2e-codex-resident-shell
shell.nav.sidebarLink=true url=http://127.0.0.1:9799/session/e2e-codex-resident-shell
shell.tab.aria-disabled=null data-disabled-reason=null aria-describedby=null notice.count=0
shell.launch=argv0=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-fake-bin/codex args=[] cwd=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-resident-workspace
shell.shim.calls=["argv0=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-fake-bin/codex args=[--version] cwd=/data/home/yale/work/claudecodeui-worktrees/gap-ac443-codex-resident-create-catalog-mismatch","argv0=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-fake-bin/codex args=[--version] cwd=/data/home/yale/work/claudecodeui-worktrees/gap-ac443-codex-resident-create-catalog-mismatch","argv0=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-fake-bin/codex args=[] cwd=/home/yale/.cache/quay-e2e-tmp/quay-e2e-fPOcAr/codex-resident-workspace"]
  ✓  4 e2e/codex-resident-ui.spec.ts:482:1 › a codex resident session keeps an ordinary Shell tab that launches the bare CLI (3.0s)

  4 passed (23.8s)
```

整次耗时 **23.8s**（含两 webServer 启动）。四条腿全在 passed 列表：`cit:327 ... creates a resident session (2.5s)`、`385 transcript pill ... (278ms)`、`410 busy send ... (251ms)`、`482 Shell tab ... (3.0s)`；`0 failed`、无 `did not run`。`created.sessionId=5836cbce-8a42-4d6e-9fa2-36ca62e4bdaf`。

### (b) AC2

同一 run 的隔离 HOME e2e server（`HOME=<dataDir>`、无 `~/.codex/auth.json`）实读（临时探针 spec，读后已删除、未提交）：

```
AC2_CATALOG_DEFAULT=gpt-6.1-sol
AC2_CATALOG_OPTIONS=["gpt-6.1-sol","gpt-6-astra","gpt-6-sol","gpt-6-luna","gpt-5.6-sol","gpt-6.1-terra","gpt-5.6-terra","gpt-5.6-luna","gpt-5.5"]
AC2_REQUEST_BODY={"provider":"codex","projectPath":"<dataDir>/ac2-probe-workspace","initialMessage":"ac2 probe first turn","model":"gpt-6.2-sol","modelProviderId":null,"effort":"default","permissionMode":"default"}
AC2_CREATE_STATUS=400
AC2_CREATE_BODY={"success":false,"error":{"code":"MODEL_UNKNOWN","message":"Unknown codex model \"gpt-6.2-sol\". Supported models: gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-6.1-terra, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5.","details":{"supported":["gpt-6.1-sol","gpt-6-astra","gpt-6-sol","gpt-6-luna","gpt-5.6-sol","gpt-6.1-terra","gpt-5.6-terra","gpt-5.6-luna","gpt-5.5"]}}}
```

`details.supported` **不含** `gpt-6.2-sol`；`DEFAULT`/`OPTIONS` 与立案记录逐字一致。

### (c) AC3

`npx vitest run src/modules/chat/tests/composerNewSessionSelection.test.tsx` → **exit 0**，`Tests 6 passed (6)`、`Test Files 1 passed (1)`。关键断言：

- 缺员臂：`payload.model === serverCatalog.DEFAULT`（`catalog-default-model`），`assert.notEqual(payload.model, 'gpt-6.2-sol-from-another-catalog')`，且 `serverCatalog.OPTIONS.some(o => o.value === payload.model)`。
- 同一成员随首个 `chat.send`：`firstFrameOptions.model === serverCatalog.DEFAULT`，并再验 ∈ OPTIONS。
- catalog 不可读臂：`'model' in payload === false`、`'modelProviderId' in payload === false`，`'model' in firstFrameOptions === false`。
- 对照腿：成员 model（`v4.1flash`）创建与首发送都原样不改写。

模型最终以 **`gpt-6.1-sol`** 创建——它就是服务端 catalog 的 `DEFAULT` ∈ `OPTIONS`。e2e 最终轮从隔离 server 的 `auth.db` 读回创建行（首个 `chat.send` 后）：`{"session_id":"5836cbce-8a42-4d6e-9fa2-36ca62e4bdaf","provider":"codex","model":"gpt-6.1-sol","model_provider_id":null,"effort":"default","lifecycle_mode":"resident"}` ⇒ 行 model ∈ 服务端 catalog `OPTIONS`。修复前同一条读数是 `gpt-6.2-sol`（首个 send 覆写）。

### (d) 反向臂

临时把 `createChatSession` 恢复为「按请求原样携带 model」（pre-fix 路径；客户端 fallback 仍是服务端 catalog 不含的 `gpt-6.2-sol`），`npx playwright test e2e/codex-resident-ui.spec.ts` → **exit 1**，逐字失败：

```
Error: expect(received).toMatch(expected)
Expected pattern: /^\/session\/[^/]+$/
Received string:  "/"
Call Log:
- Timeout 5000ms exceeded while waiting on the predicate
    at /data/.../e2e/codex-resident-ui.spec.ts:371:57
  1 failed
    e2e/codex-resident-ui.spec.ts:327:1 › codex declares resident, and the switch-on send creates a resident session
  3 did not run
```

页面快照逐字含 `"Failed to start a new session: Failed to create session (400)"`（error-context.md:209）。结合 (b) 的 400 响应体（`MODEL_UNKNOWN`，supported 不含 6.2-sol），失败发生在创建、row 尚未存在 ⇒ 红在创建处。用 `cp` 还原修复版（sha256 `cee35e73…`，与备份一致，非 `git checkout`）后 AC1 绿（本轮共两次：`4 passed (23.0s)` 与 `4 passed (23.8s)`）。说明：修复是对 catalog 的通用成员判定、不是对 6.2 的特判，因此把 fallback 换成另一个未知 slug 也会被同一判定收口（这正是产品保证）；因果证明取「移除判定 ⇒ 创建处红，恢复判定 ⇒ 绿」。

### (e) AC5

`npx vitest run src/modules/chat/tests/chatProviderModels.test.ts src/modules/chat/tests/composerNewSessionSelection.test.tsx` → **exit 0**，`Test Files 2 passed (2)`、`Tests 15 passed (15)`（9 + 6），`0 failed`。
`npm run typecheck` → **exit 0**（`tsc --noEmit -p tsconfig.json && -p server/tsconfig.json && -p scripts/tsconfig.json` 三段全绿）。
被波及的兄弟纠偏后单独复跑：`npx vitest run src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx` → exit 0，`Tests 1 passed (1)`。

### (f) AC6

Touches 更新后（4 文件）复跑：

```
$ node --no-warnings .../anti-drift-touches-check.js --task gap-ac443-codex-resident-create-catalog-mismatch --worktree <wt> --merge-target develop
ANTI-DRIFT OK: task gap-ac443-codex-resident-create-catalog-mismatch — 4 actual file(s), all within declared Touches (9 glob(s))

$ git -C <wt> diff --name-only develop...HEAD
src/modules/chat-composer/hooks/useChatComposerState.ts
src/modules/chat-session/utils/session/sessionCreation.ts
src/modules/chat/tests/composerNewSessionSelection.test.tsx
src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx
```

四者均在 `## Touches` 内。（加入兄弟 mock 前的首个提交读数为 `ANTI-DRIFT OK ... 3 actual file(s)`，diff 即前三项。）

### (g) suite ratchet reconciliation

The first fan-in suite run reddened only `server/shared/tests/architecture-ratchet.test.ts`: `ratchet: oversizeFiles src/modules/chat-composer/hooks/useChatComposerState.ts 1253→1280 — 基线内读数不得上调（此基线只允许下降）`. Reproduced in isolation (`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 1 fail) and fixed through the ratchet's sanctioned RECORDED CHANGE path: the baseline note now records why the composer hook's +29 lines (develop tip 1251 → 1280) are the honest shape of the first-turn selection deliverable, and the `oversizeFiles` entry is raised 1253→1280. With the record in place the same isolated run is `tests 6 / pass 6 / fail 0`. `server/shared/tests/architecture-ratchet.baseline.json` is declared in `## Touches` (fifth code file in the develop...HEAD diff, alongside the four in (f)).

### ADR-007

该轴仍暗,理由:本任务只在前端会话创建/首发送处收口 model 选择，不新建模块或 import 边，L_D/L_G 的 import 图读数不在本任务判据内，未产生新的 cycle 面。

## Touches

- e2e/codex-resident-ui.spec.ts
- playwright.config.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-composer/hooks/useChatComposerState.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat-session/utils/session/sessionCreation.ts
- src/modules/chat/tests/chatProviderModels.test.ts
- src/modules/chat/tests/composerNewSessionSelection.test.tsx
- src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx
- tasks/gap-ac443-codex-resident-create-catalog-mismatch.md

若修复最终落在其他文件，先经 `task_write` 把该文件补进 Touches 再改（anti-drift 只认本任务声明的路径）。

## Needs-Human

**执行 2026-12-08T12:40:13.732Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=ff: fan-in-ff-merge:    M server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- run_id：wk-prod-anchor
- session_id：79499109-2673-41bb-a4da-cd80c6e8756c
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-ac443-codex-resident-create-catalog-mismatch-wk-prod-anchor.log


## 解阻复核（2026-12-12）

- 旧停派判词的真因：fan-in 的 `ff` 被主检出已跟踪修改挡住（`step=ff: fan-in-ff-merge:    M server/modules/providers/tests/agy-profile-load-fail-closed.test.ts`），不是本任务实现红；该文件是当时的他人 WIP，主检出现已是干净树。
- 必要性复核：2026-12-12 在 develop 上实跑判据 `npx playwright test e2e/codex-resident-ui.spec.ts` → **exit 1**，`1 failed / 3 did not run`，页面错误仍为 `Failed to start a new session: Failed to create session (400)`，与立案时快照一致 ⇒ 任务仍必要，未被他任务顺带修复。
- 分支状态：`task/gap-ac443-codex-resident-create-catalog-mismatch` 相对 develop **13 ahead / 1398 behind**；`git merge-tree HEAD develop` 报**两处内容冲突**：
  1. `server/shared/tests/architecture-ratchet.baseline.json`（合并后按实测行数重新登记，遵守只降不升 + RECORDED CHANGE）
  2. `src/modules/chat-composer/hooks/useChatComposerState.ts`（develop 侧已有大量改动，按语义并集保留「首个 `chat.send` 携带创建实际 model」这条腿）
- 重发裁决：人类授权 `needs-human → todo` 重新排队；worker 合并 develop、解决上述两处冲突，并按现有 Verification Record 复跑 e2e 与兄弟判据后走 fan-in。⛔ 不得以「分支旧」为由丢弃 AC3/AC4 的产品保证。



## 复验记录（2026-12-12，merge develop 后 final tree @ 8f87cc22b）

冲突解决：3 处内容冲突按语义并集解决——(1) `useChatComposerState.ts` 保留 develop 的 `buildSendOptions(messageContent, committedSelection)` 两参签名，再叠加本分支 `firstTurnSelection` 对首发送 model 的覆写；(2) `composerNewSessionSelection.test.tsx` overrides 类型并集保留 `currentProviderModel` 与 develop 的 `provider`/`modelProviderId`；(3) `architecture-ratchet.baseline.json` 以 develop 为基座，`useChatComposerState.ts` 按合并实测 1406 行经 RECORDED CHANGE 上调（1377→1406，develop 侧 1377 是本分支 +29 行的基座），note 并集追加本任务段落，measuredAt=2026-12-12。

final tree 复跑读数：AC1 `npx playwright test e2e/codex-resident-ui.spec.ts` → exit 0，`4 passed (22.0s)`、0 failed；AC3 `npx vitest run src/modules/chat/tests/composerNewSessionSelection.test.tsx` → exit 0，7 passed；AC5 `npx vitest run ...chatProviderModels.test.ts ...composerNewSessionSelection.test.tsx` → 18 passed，`npm run typecheck` → exit 0；AC4 grep 零命中；AC6 `ANTI-DRIFT OK ... 6 actual file(s)`，diff 6 文件全在 Touches。ratchet 隔离复跑 6/6 green。developed 先进 13 提交后再 merge 一次，worktree clean 且 develop 为 HEAD 祖先（ff-able）。

## Blocker

**2026-12-12T04:06:56.309Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx,src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：ac08ae16-98fb-4238-a284-699b3f399013

## 复验记录（2026-12-12，第三轮：suite 红根因与修正）

- 上一轮 suite 红的逐字读数：`src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx` → `AssertionError: Expected values to be strictly equal: + 'claude-sonnet-4-5' - 'v4.1flash'`，行 `assert.equal(state.createSessionPayloads[0].model, 'v4.1flash')`（test: `the Live Voice entry carries an agy gateway profile binding on allocation`）。
- 真因：上一轮给该文件 `@/shared/api` 补 catalog 时写成 **provider 无关** 的单一目录（`DEFAULT/OPTIONS = claude-sonnet-4-5`）。该用例 `provider='agy'`、`model='v4.1flash'`，于是 `resolveLaunchModelSelection` 把 v4.1flash 判为非成员并替换为 catalog DEFAULT ⇒ 断言红。产品侧选择逻辑本身正确，未予放宽。
- 修正（仅测试夹具）：mock 的 `api.providers.models(provider)` 按 provider 返回各自目录——agy ⇒ `DEFAULT/OPTIONS = v4.1flash`，claude ⇒ `DEFAULT/OPTIONS = claude-sonnet-4-5`，使被测世界与页面选择一致。
- 复跑读数（merge develop @ `92e12ba22` 之后的 final tree）：`npx vitest run src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx` → exit 0，`2 passed`；三文件合跑 `composerNewSessionSelection`(7) + `chatProviderModels`(11) + 本文件(2) = `20 passed`，0 failed；`npm run typecheck` → exit 0；AC1 `npx playwright test e2e/codex-resident-ui.spec.ts` → exit 0，`4 passed (24.1s)`，0 failed；AC4 grep `gpt-[0-9]` 零命中；ratchet 隔离复跑 `tests 6 / pass 6 / fail 0`；AC6 `ANTI-DRIFT OK ... 5 actual file(s)`，`git diff --name-only develop...HEAD` 5 文件全在 Touches。
- 任务文件合并：develop 侧 `status: ready` 逐字保留（6/6 AC ticks 与本文记录均在 develop 版本中），分支旧 `Blocker` 段不覆盖 develop 的新读法。
