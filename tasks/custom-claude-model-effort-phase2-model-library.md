---
id: custom-claude-model-effort-phase2-model-library
title: Claude 自定义模型 effort Phase 2：Model Library 声明 UI（勾选组 / payload / 行摘要 /
  duplicate 预填 / Use Claude levels）
status: ready
labels:
  - feature
  - ui
  - model-library
  - effort
parent: null
children: []
extra:
  schema: execution
depends_on:
  - custom-claude-model-effort-phase1-backend
---
## Proposal

Phase 1 已经在合并 catalog 上提供 `EFFORT_LEVELS`，并让自定义行的 `effort` 出现在 `ProviderModelOption` 上。Phase 2 只做 Model Library 的“声明层” UI：让用户为某个自定义模型勾选它支持的 reasoning levels，并把选择持久化到 Phase 1 的 `effort` 字段。composer 的运行时选择器不需要新增 UI，它已经按当前模型的 `effort.values` 渲染 `Reasoning` 段。

范围：只改 `src/modules/model-library/ModelLibraryPanel.tsx` 与 i18n 文案；不改后端、不改 Claude 运行时、不写自动化测试（Phase 3）。

设计：

- 新增 `effortLevels: string[]` state；`resetForm()` 清空；`startEditing(option)` 用 `option.effort?.values.map(v => v.value) ?? []` 预填；`startDuplicating(option)` 同样预填源模型的 levels，保证复制继承。
- `providerEffortLevels = providerModelCatalog[selectedProvider]?.EFFORT_LEVELS ?? []`。空数组时整段不渲染（Cursor / CodeBuddy / agy 自动隐藏）。
- 表单里渲染 `Reasoning levels` fieldset：按 `providerEffortLevels` 的顺序显示 toggle button，`aria-pressed` 反映勾选；点击切换。
- `buildEffortInput()`：
  - provider 词表为空 → 返回 `undefined`（不发送）；
  - 勾选为空 → 返回 `null`（清空）；
  - 否则按 provider 顺序输出 `{ values, default? }`，其中 `editing?.effort?.default` 仍在 values 里时保留。
- create / update / duplicate 的 payload 在 `effort !== undefined` 时带 `effort`；duplicate 由预填保证继承。
- 自定义模型列表行显示 `Reasoning: low · high`（i18n 复数/占位符）。
- Claude 专属快捷按钮 `Use Claude levels`：一键勾选 `providerEffortLevels` 的全部五项；只对 Claude 显示。
- 提示文案：`Cloudpit will send these levels; whether the upstream honors them is not verified.` 避免把“声明”误读成“已测量”。
- 所有新文案加到 12 个 `src/modules/i18n/locales/*/chat.json`；中文用“推理强度”。

## Plan

1. 先改 state / reset / startEditing / startDuplicating / buildEffortInput，跑 typecheck。
2. 在表单中加 fieldset 与 Use Claude levels 按钮；在自定义行加 summary。
3. 补 12 个 locale 的 `modelLibrary.effortLevels` / `effortLevelsHint` / `effortSummary` / `useClaudeLevels` 文案。
4. 浏览器手工闭环：Claude 自定义模型勾选 low/high → 保存 → 列表显示 `Reasoning: low · high` → 打开该模型会话，composer 的 Reasoning 段只出现 low/high；Cursor 的自定义模型没有该段。
5. `npm run typecheck` 与 `npm run lint` 退出 0。

## AC

- [x] AC1 勾选组可见性：initialProvider=claude 时渲染 `Reasoning levels`，按钮顺序逐字等于 `EFFORT_LEVELS`（`low/medium/high/xhigh/max`）；initialProvider=cursor/codebuddy/agy 时不渲染该 group，且 payload 不含 `effort`。
- [x] AC2 编辑预填：编辑一个带 `effort: { values: ['low','high'], default: 'high' }` 的自定义模型时，low/high 两个按钮 `aria-pressed=true`，其它为 false；保存时 payload 仍是 `{ values: ['low','high'], default: 'high' }`。
- [x] AC3 清空语义：编辑时取消全部勾选并保存，payload 的 `effort` 为 `null`；不碰任何 level 时 payload 仍保留原 levels（不能因为只改 env/名称而清空）。
- [x] AC4 duplicate 预填：从带 levels 的源模型进入 copy 状态时，勾选组预填源 levels；保存 duplicate payload 带同一 levels。
- [x] AC5 行摘要：自定义模型行显示 `Reasoning: low · high`；没有 effort 的自定义行不显示 summary；内置模型行不显示。
- [x] AC6 Use Claude levels：Claude 表单出现该按钮，点击后五个 level 全勾选；Cursor/CodeBuddy/agy 不出现该按钮。
- [x] AC7 payload 形状：新建/更新/复制的 `CustomProviderModelInput` 在 provider 支持时带 `effort`，不支持时完全不带该键；`undefined` 与 `null` 的语义与 Phase 1 的 route/service 一致。
- [x] AC8 范围与质量：`git diff --name-only $(git merge-base develop HEAD)` 只含本任务 `## Touches`；`npm run typecheck`、`npm run lint` 退出 0；没有改 `server/**`、composer 或 Claude 运行时。

## DoD

在真实浏览器里完成一次 UI 闭环：Settings → Agents → Models（或 chat 的 Model Library）选择 Claude，创建一个自定义模型并勾选 `low`/`high`，保存后列表显示 `Reasoning: low · high`；打开该模型的会话，composer 模型菜单出现 `Reasoning` 且只有 `Default / low / high`；把该模型复制一份，副本预填同一组 levels；切到 Cursor 的自定义模型，表单没有 `Reasoning levels`，保存 payload 不含 `effort`。完成记录写明：本任务只做声明 UI，运行时发送由 Phase 1 的元数据 + 现有 Claude 运行时完成；效果验证由 Phase 3/后续 probe 负责。

⛔ 不得在 UI 里硬编码 provider id 来决定 level 列表（必须读 `EFFORT_LEVELS`）；不得自动给已有模型补 levels；不得把 `ultracode` 加进自定义模型词表；不得用 UI 本地校验代替服务端校验。

## Evidence

- 真实浏览器闭环（isolated instance，由本 worktree 的 `npm run build` 产物启动；Claude catalog `EFFORT_LEVELS=['low','medium','high','xhigh','max']`，Cursor `[]`）：Settings → Agents → Models → Claude 渲染 `Reasoning levels`，按钮文本顺序 `low,medium,high,xhigh,max`；Use Claude levels 点击后五个 `aria-pressed=true`；勾选 low/high 后创建 payload `{"model":"DOD Effort Probe","id":"dod-phase2-effort","effort":{"values":["low","high"]}}`；列表行摘要 `Reasoning: low · high`（截图 `14-row-summary-visible.png`）；编辑预填 low/high=true，未改动保存 payload 仍为 `{"values":["low","high"]}`；Duplicate 预填 low/high=true，副本 payload `{"model":"DOD Effort Probe (copy)","id":"dod-phase2-effort-copy","effort":{"values":["low","high"]}}`；切到 Cursor 后表单 `[data-testid=model-effort-levels]` 数量 0、Use Claude levels 数量 0，创建 payload `{"model":"DOD Cursor Probe","id":"dod-phase2-cursor"}` 无 `effort` 键。
- composer 闭环：在 New Session composer 选择 `DOD Effort Probe` 后，Reasoning 菜单条目逐字为 `Default / low / high`（截图 `13-composer-reasoning.png`）。
- 临时进程内 AC 探针（7 个用例，验证后删除，Phase 3 才提交测试）：`zz-phase2-ac-probe.test.tsx` → 7 passed。
- `npm run typecheck` exit 0；`npm run lint` exit 0；既有 `modelLibraryDuplicate.test.tsx` 5 passed；i18n locale 测试 13 passed。
- 范围：`git diff --name-only $(git merge-base develop HEAD)` 为 13 个文件，全部在 `## Touches`；无 `server/**`、composer、Claude 运行时改动。
- 2026-12-15 fan-in 红回归修复（一）：`ModelLibraryPanel.tsx` 的新增声明 UI 压紧 23 行（786→763），把 develop 燃烧后的 `lineBudget` 总行数从 313305 降到 313280（pinned 313291 之下）；`server/shared/tests/architecture-ratchet.test.ts` 9/9 passed。
- 2026-12-15 fan-in 红回归修复（二）：12 个 locale 新增 `modelLibrary.*` 键后重新测量 `src/modules/chat/tests/inlineQuoteChip.test.tsx` 的 key-set digest（en `4887a54c…`→`8df39cf8…`、zh-CN `d61e59f2…`→`d889bfe1…`），该文件已加入 `## Touches`；5/5 passed。

DoD 完成记录：本任务只做声明 UI；运行时发送由 Phase 1 的元数据与现有 Claude 运行时完成，效果验证由 Phase 3/后续 probe 负责。

## ADR-007

该轴仍暗,理由:本任务只改 Model Library 声明 UI 与 12 个 locale 文案，未触碰服务端或架构图，无新的 L_D/L_G 读数

## Touches

- src/modules/model-library/ModelLibraryPanel.tsx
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
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- tasks/custom-claude-model-effort-phase2-model-library.md

## Blocker

**2026-12-14T17:48:35.086Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget <total> 313291→313305 — pinned 总行数只降不升 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：9aa4ac80-b747-4271-ba8b-a4ccff00db9b
