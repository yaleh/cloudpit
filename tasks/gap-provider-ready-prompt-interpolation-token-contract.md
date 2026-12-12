---
id: gap-provider-ready-prompt-interpolation-token-contract
title: 消除 readyPrompt 占位符原文：合并模板、补 count、空值守卫，并以双向令牌契约测试钉住整类缺陷
status: ready
labels:
  - gap
  - defect
  - i18n
  - frontend
parent: null
children: []
extra:
  schema: execution
  touches:
    - src/modules/i18n/tests/localeInterpolationTokens.test.ts
    - src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
    - src/modules/chat/tests/newSessionModelProviderOption.test.tsx
    - src/modules/architecture/render/curation/ArchitectureCurationManager.tsx
    - src/modules/i18n/locales/en/chat.json
    - src/modules/ui-scenario/chatSurface.ts
    - src/modules/ui-scenario/scenarioSurface.ts
    - src/modules/ui-scenario/tests/scenarioSurface.test.ts
    - server/modules/providers/tests/helpers/ready-prompt-copy.ts
    - server/modules/providers/tests/agy-read-facets.test.ts
    - server/modules/providers/tests/dsh-frontend.test.ts
    - server/modules/providers/tests/codebuddy-frontend.test.ts
    - scripts/ui-scenario.mjs
    - scripts/ui-scenario.test.mjs
    - scripts/scenarios/provider-ready-prompt.json
    - tasks/gap-provider-ready-prompt-interpolation-token-contract.md
---
## Proposal

新会话空态卡片曾向用户显示 `Ready to use {{provider}} with v4.1flash. Start typing your message below.` —— 占位符原文。根因不是某一个 key 写错，而是**一整类可静默通过的缺陷**：

1. i18next 初始化用 `escapeValue: false`，于是 `skipOnVariables` 生效：声明的 `{{变量}}` **未被**调用处提供时，原文占位符被逐字返回，不报错、不置空。漏传一个变量 = 用户直接读到模板。
2. `providerSelection.readyPrompt` 被写成 **7 个 provider 的 map**（× 12 locale = 84 条），7 条只差 provider 名字。`agy` 那条声明了 `{{provider}}`，唯一调用处只传 `{ model }` —— 「同构 7 份、只错一份」正是它漂移的土壤。
3. 同族第二处：`architecture.curation.managerTitle` 声明 `{{count}}`，`role="tablist"` 的 `aria-label` 调用处不传 `count`（同一元素上方的 dialog label 传了）。
4. 同族第三处（本轮由场景 step 1 冷启动截图暴露）：`{{model}}` 传**空字符串**时句子出现 `with .` —— 令牌全都「提供了」，所以令牌契约测试看不见。

修复分四层：合并模板 + 补 count + 双向令牌契约检查器 + 空值守卫。单独任一层都不能阻止复发。

<!-- dedup-ref -->
按机制去重后的结论：`task_list` 无 `readyPrompt` 相关任务，`tasks/` 内无同名文件（两个候选 id 均为 FREE），无开放任务 Touches 与本次文件重叠 ⇒ 无可合并 peer，也非重复机制，故**单独立案**。

## AC

- [x] `providerSelection.readyPrompt` 已由 7 个 provider 的 map 合并为**每条 locale 一条**模板（`{{provider}}` + `{{model}}`），唯一调用处统一传两个变量：`grep -rn "readyPrompt" src server --include=*.ts --include=*.tsx | grep -v tests/` 只剩 1 处命中（`ProviderSelectionEmptyState.tsx:484`）。
- [x] 12 个 locale 的 `chat.json` 一次只改一个 key，`git diff --stat` 对该批文件读出 `12 files changed, 12 insertions(+), 114 deletions(-)`（无消费者、随 map 一并删除的 `readyPrompt.default` 计入）。
- [x] `ArchitectureCurationManager.tsx` 的 `role="tablist"` `aria-label` 补 `count: total`；浏览器实测读数 `Manual adjustments (0)` 且无 `{{`。
- [x] 新增 `src/modules/i18n/tests/localeInterpolationTokens.test.ts` 双向断言：(a) 每个字面量 key 的调用处提供 `en` 模板声明的每个 token；(b) 每个 locale 的 token 集合按 namespace 与 `en` 逐一相等；含反空洞守卫（`englishIndex.size > 2000`、`callSites.length > 2000`、`locales.length > 1`）。红→绿实测：修前 `2 failed`（正是两处真缺陷），修后 `4 passed`。
- [x] 三处服务端断言改为「token 集合 + 真实 i18next 渲染」并共用 `server/modules/providers/tests/helpers/ready-prompt-copy.ts`；`--test` 三文件跑出 `18 / 7 / 5 passed, 0 fail`。
- [x] 空模型守卫：`currentModel !== ""` 时才渲染该句；确定性双臂测试（有模型 → `Ready to use Codex with gpt-5.6-terra.`；空模型 → 该段落不存在）。
- [x] 场景运行器可真正判红该类缺陷：新增 `readyPrompt` 读数与 `readyPromptPresent` / `readyPromptIncludes` / `readyPromptLeavesNoPlaceholder` 三个 key，并带 `{{provider}}` 原文的反臂单测（`node --test scripts/ui-scenario.test.mjs` → 8 passed）。
- [x] UI DoD 两腿都跑通：MCP 浏览器实操截图 `tmp/i18n-token-evidence/01-ready-prompt-codebuddy.png`、`02-curation-manager-count.png`；`scripts/scenarios/provider-ready-prompt.json` 4/4 步绿、2 checkpoint，`tmp/scenario-ready-prompt/report.json`。
- [x] 全套验证绿：`vitest` 30 passed、`tsc` 双项目 exit 0、`oxlint`（9 文件）0 warnings/0 errors、`brand-allowlist-check.mjs` `violations=0`。

## DoD

**真实落地 = 一个真人在真实页面上读到的那句话里不含任何模板痕迹，且这句话只有在被故意破坏时才会红。** 本轮已实测：

1. 真实浏览器（隔离实例 `:3199` + Vite `:5199`）选 `codebuddy / hy4std` 后，段落读数为 `Ready to use CodeBuddy with hy4std. Start typing your message below.`，`document.body.innerText` 对 `/\{\{/` 命中 `false`；架构面板打开 `Adjusted` 管理面板后，`[role="dialog"]` 与内层 `[role="tablist"]` 的 `aria-label` 同为 `Manual adjustments (0)`。
2. 场景运行器 `provider-ready-prompt.json` `exit=0`、`ok True`、4 步全绿、2 checkpoint；且第一次跑时 step 3 确实判红过（`selectedProviderIs: expected "codebuddy", read null`），证明这些断言会红、不是摆设。
3. 新的双向契约检查器在**未修**代码上确实红 2 处（`agy` 缺 `{provider}`、`managerTitle` 缺 `{count}`），修后转为 `4 passed`；反空洞守卫保证它不是空跑。

文件/fixture 只是必要不充分：判据是上面的真实页面读数与真实判红记录。

## 证据（红 → 绿）

| 检查器 | 修前 | 修后 |
|---|---|---|
| `localeInterpolationTokens.test.ts` | 2 failed（2 处真缺陷） | 4 passed |
| `scripts/ui-scenario.test.mjs` | — | 8 passed |
| `vitest`（4 文件） | — | 30 passed |
| `tsc -p tsconfig.json` / `-p server/tsconfig.json` | — | exit 0 / exit 0 |
| `oxlint`（9 文件） | — | 0 warnings, 0 errors |
| `brand-allowlist-check.mjs` | — | violations=0 |
| `ui-scenario.mjs provider-ready-prompt.json` | step 3 红过一次 | exit=0, ok True, 4/4 steps, 2 checkpoints |

## Touches

- `src/modules/i18n/tests/localeInterpolationTokens.test.ts`
- `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx`
- `src/modules/chat/tests/newSessionModelProviderOption.test.tsx`
- `src/modules/architecture/render/curation/ArchitectureCurationManager.tsx`
- `src/modules/i18n/locales/en/chat.json`
- `src/modules/ui-scenario/chatSurface.ts`
- `src/modules/ui-scenario/scenarioSurface.ts`
- `src/modules/ui-scenario/tests/scenarioSurface.test.ts`
- `server/modules/providers/tests/helpers/ready-prompt-copy.ts`
- `server/modules/providers/tests/agy-read-facets.test.ts`
- `server/modules/providers/tests/dsh-frontend.test.ts`
- `server/modules/providers/tests/codebuddy-frontend.test.ts`
- `scripts/ui-scenario.mjs`
- `scripts/ui-scenario.test.mjs`
- `scripts/scenarios/provider-ready-prompt.json`
- `tasks/gap-provider-ready-prompt-interpolation-token-contract.md`
