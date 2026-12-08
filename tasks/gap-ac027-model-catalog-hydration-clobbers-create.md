---
id: gap-ac027-model-catalog-hydration-clobbers-create
title: AC-027 判据在“模型库初始水合 × create”竞态下假红：ModelsContent 的 Promise.all 用整表替换覆盖了刚
  201 的 create（同树 4 绿 1 红）；chat 的 useChatProviderState 同形
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-027
---
## Proposal

AC-027 的判据命令 `npm run test:e2e -- e2e/model-library.spec.ts` 在 tree `bfcf9e74783cb0c82f31995ec670c62bdbb67e24` 上 **10:40 / 10:44 / 10:48 / 10:53 连续四次 exit 0，10:58 第五次 exit 1**（`.quay/gate-events.jsonl` 的 goal gate 记录，same treeSha）。红跑不是启动阶段、也不是功能链缺失：POST `/api/providers/claude/models` 已返回 201 且响应体自带新模型；失败的是它之后 5s 的 `expect(getByRole('button', { name: 'Edit E2E Gateway Model' })).toBeVisible()`。错误上下文里页面一边显示 “E2E Gateway Model was added.”，一边是 “Your models 0 / No custom models yet”。

机制（来自红跑 trace `/home/yale/.cache/quay-e2e-tmp/quay-e2e-eBppkm/test-results/.../trace.zip`，不是从台账尾巴猜）：

- 打开 Models 页时 5 个 provider 的目录水合 GET 同时发出；最慢的 `codex/models` 耗时 691ms，**15.943Z 结束**。
- create 的 POST 15.525Z 发出、406ms，**15.931Z 结束**；201 响应体（trace `resources/b337ed…json`）已含 `recordId:1` 与新目录。
- `ModelsContent` 的 create 走 `apply()`（`ModelsContent.tsx:72`）按 provider 合并；但初始水合的 `Promise.all` 在 `ModelsContent.tsx:64` 用 `setCatalog(Object.fromEntries(...))` **整表替换**。它在 create 之后约 12ms 落地，把新目录覆盖回创建前的目录（水合 GET 响应体 `resources/2ce784…json` 不含新模型）。页面于是永远停在 0 条自定义模型。
- 同一写序在 chat 宿主也存在：`useChatProviderState.ts:304` 的水合整表替换 vs `:920` 的 mutation 合并；只是 AC-027 第三条腿先 reload 再读，才没在那里翻红。

这不是“某一次恰好绿”的启动抖动：四次绿与一次红在同一 SHA，差别只在约 12ms 的请求完成次序。修法不是加等待/重试/重取，而是让水合**不覆盖已被 mutation 写过的 provider**——两处都改成函数式合并（`{ ...hydrated, ...previous }`，`previous` 里的本进程 mutation 结果优先）。

<!-- dedup-ref --> 溯源（仅登记，不构成前置）：AC-027 的既有认领者 `gap-model-library-browser-e2e`、`gap-e2e-onboarding-anchor-seeded-transcripts`、`gap-e2e-hardcoded-ports-collide`、`gap-e2e-shared-vite-dep-cache-invalidates-inflight-page`、`gap-ac027-gateway-wait-weaker-than-assertion`、`gap-model-library-criterion-bounded-boot-guard` 全部 `done`，它们分别交付 UI 链路、登录锚点、端口分配、vite 缓存隔离、等待谓词、启动有界守卫；没有一条触及“目录水合整表替换”这个写序，所以它们完成后本条仍实测翻红。

## AC

- [x] 确定性回归（设置宿主）：在 `src/modules/settings/tests/modelLibrarySave.test.tsx` 新增用例——把 `api.providers.models` 固定为一个未决 Promise（5 个 provider 共用），render 后先走 “Add model”（`createModel` 返回含新模型的目录），再 resolve 水合为“创建前目录”；断言新模型仍在 “Your models” 且 `Edit E2E Gateway Model` 可见。修复前该用例必须红（记录失败断言文本），修复后 `npm run test:client -- src/modules/settings/tests/modelLibrarySave.test.tsx` 退出码 0。
  - 修复前（仅回退两处实现、保留新用例）红：`TestingLibraryElementError: Unable to find a label with the text of: Edit E2E Gateway Model`，exit 1。
  - 修复后：`Tests 6 passed (6)`，exit 0。
- [x] 确定性回归（chat 宿主）：在 `src/modules/chat/tests/chatProviderModels.test.ts` 新增同序用例——初始 `api.providers.models` 未决 → 调 `providerModelActions.create('claude', …)` → 再 resolve 旧目录；断言 `providerModelCatalog.claude.OPTIONS` 仍含新模型。`npm run test:client -- src/modules/chat/tests/chatProviderModels.test.ts` 退出码 0。
  - 修复前（仅回退两处实现、保留新用例）红：`AssertionError: hydration must merge under the mutation, not replace the catalog with its pre-create snapshot`，exit 1。
  - 修复后：`Tests 9 passed (9)`，exit 0。
- [x] 抗假绿负控制：把两处修复临时改回整表替换，两条新用例都真跑变红（记录两份失败断言文本与退出码），恢复修复后重新绿；证明绿来自合并写序，而不是用例没覆盖到。
  - 负控制：`git stash push` 两处实现文件后，settings 用例 `Unable to find a label with the text of: Edit E2E Gateway Model` exit 1；chat 用例 `AssertionError: hydration must merge under the mutation…` exit 1；`git stash pop` 恢复后分别 6/6、9/9 绿，exit 0。
- [x] 判据可重复：在修复后的交付树上按原命令 `npm run test:e2e -- e2e/model-library.spec.ts` **连续 ≥3 次退出 0**；每次记录 `criterion-wall-ms=`（三次都低于门的上限），并记录三条用例通过数与末条用例的 `hits/token-hits/model-hits` 读数。
  - 第 1 次：exit 0，`3 passed (21.9s)`，`criterion-wall-ms=20077`，`hits=3 token-hits=2 model-hits=1`。
  - 第 2 次：exit 0，`3 passed (20.3s)`，`criterion-wall-ms=18554`，`hits=3 token-hits=2 model-hits=1`。
  - 第 3 次：exit 0，`3 passed (18.9s)`，`criterion-wall-ms=17110`，`hits=3 token-hits=2 model-hits=1`。三次均低于 60000ms 的 gate 上限。
- [x] 判据不被弱化：`git diff` 显示 `e2e/model-library.spec.ts` 未新增 reload / refetch / retry / 固定 sleep 来掩盖竞态；三条用例的断言文案与等待谓词不变。
  - `git diff -- e2e/model-library.spec.ts` 输出 0 行；该文件未修改。
- [x] `npm run typecheck` 与 `npm run lint` 退出码 0。
  - typecheck exit 0；lint exit 0（仅有仓库既有 warning，无 error）。

## ADR-007 暗轴读数

- L_G server-import-cycle-budget: dirSccs=0 files=740 staticEdges=2973 dynamicEdges=4
  - 本次只改前端目录水合写序，未新增 server 模块或依赖边；目录级 SCC 仍为 0，与 develop 基线一致。

## DoD

- 真实浏览器 + 真实服务：登录 → Settings > Agents > Claude > Models → 用“LLM 网关”模板建模型 → Add 后**无需刷新**即出现 `Edit E2E Gateway Model`；随后刷新只显示“已设置”、token 不出现在页面文本或网络响应，composer 能选中它并让 mock 收到带该 token 的请求（三条用例全绿）。
  - 三次连续 e2e 各 3/3 绿（见 AC 第 4 条），末条即 composer 选中 + gateway 收到带 token 请求（`model-hits=1` 与 `token-hits=2` 同现）。
- 红跑可归因：修复前的红跑 trace（`quay-e2e-eBppkm`）时间戳与两份响应体作为“不是启动抖动”的证据写进完成记录；修复后的确定性用例在未修复树上真红、在已修复树上真绿。
  - trace 归因见 Proposal：create 201 于 15.931Z 返回、水合于 15.943Z 覆盖；两份响应体 `b337ed…json`（含 recordId:1）与 `2ce784…json`（不含新模型）。
- 不是“三次恰好绿”：≥3 次连续 e2e 绿 + 两条确定性单测 + 负控制红，四类读数齐备；不得以重试、`reuseExistingServer`、延长等待或删断言换绿。
- 只改 Touches 列出的文件（`git diff --stat` 逐条对齐）；不改与目录写序无关的 `src/` 实现。
  - 实际改动 4 个代码/测试文件，全部在 Touches 内；anti-drift-touches-check：`ANTI-DRIFT OK … 4 actual file(s), all within declared Touches`。

## Touches

- `src/modules/settings/tabs/agents-settings/sections/content/ModelsContent.tsx`
- `src/modules/settings/tests/modelLibrarySave.test.tsx`
- `src/modules/chat-session/hooks/useChatProviderState.ts`
- `src/modules/chat/tests/chatProviderModels.test.ts`
- `tasks/gap-ac027-model-catalog-hydration-clobbers-create.md`

## Blocker

**2026-12-08T11:15:17.077Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/hooks/useChatProviderState.ts 1062→1065 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：dd535b01-d525-42c7-9515-31607091e3d5
