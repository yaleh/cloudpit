---
id: architecture-empty-state-scope-causes
title: 架构空状态作用域修正：以 hidden 读数说明当前视图为何为空，把 session 级 unresolved 降为次级说明
status: ready
labels:
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get architecture-empty-state-scope-causes` → no such task；`task_list prefix=architecture-empty-state` → 0；磁盘无同名文件。相邻任务边界：`architecture-landscape-phone-layout` 只在 Evidence 里提到空态截图，不拥有文案；`architecture-scope-hygiene` 拥有 scope 合并、`architecture-refresh-staging-project-root` 拥有刷新 staging，都不拥有空状态的作用域。无重复，按独立任务立案。

**问题（真实会话 `410b3e6b-5316-4796-8cec-60c179a2bbda` 的只读复现）**：UI 默认 entity 请求（`kinds=[class,interface,enum,abstract]`、`relations=dependency`、`hideIsolated=true`）返回 `entityNodes=0 / entityTotal=0`，但同一 payload 已携带 `kindCounts.function=107`、`hidden.byKind.function=107`、`hidden.mentionedByKind.function=5`、`hidden.byRelation.call=54`、`isolated=0`；`unresolved.files` 恰好 4 个（`en/chat.json` + 三个 `.worktrees/**` 副本），与当前 kind 过滤无关。空状态当前只把 `stats.unresolved.files` 拼进 `emptyViewMessage`（`src/modules/architecture/render/ArchitecturePanel.tsx:1249-1269`），因此把 session 级事实当成 view 级空图原因，读者会读成 cache miss；真正解释空图的 `hiddenReading` 只出现在展开的 readout（`src/modules/architecture/render/architecturePanelReadout.tsx:547-585`）和折叠行小按钮（同文件 `:473-488`），空状态不消费。

**目标（方案 A + D 的作用域原则）**：
- 新增纯分类器 `emptyStateCause.ts`，按 view 级原因优先输出 tagged cause：`filter-hidden` / `relation-hidden` / `isolated-hidden` / `detail-cut` / `seeds-unresolved` / `no-seeds` / `granularity-empty`；
- 空状态主因只讲 view 级（优先使用由 `stats.hidden` 经 `addHidden` 合成的 `hiddenReading`，含 `mentioned` 子集）；动作复用现有 `showHiddenMentioned` / `showAllFilter` / `changeGranularity`；
- session 级 unresolved 降为 `sessionNote`/footer 的次级说明，使用 scope-accurate 措辞（不再说 “analysis cache”），不进入主因；
- 不修改 `server/modules/architecture/**`，不新增/修改请求参数字段，不触碰 `.archguard`。

**为什么 `stats.hidden` 应进入空状态**：它是唯一区分“分析里本来有、但当前视图的元素/关系/孤立过滤拿掉了”与“session seed 不在合并索引”的字段；服务端已在 `server/modules/architecture/generator.ts:1158-1188` 计算 `hidden.byKind`/`mentionedByKind`，客户端已在 `ArchitecturePanel.tsx:535-538` 用 `addHidden` 合成 `hiddenReading`（`src/modules/architecture/layout/panel/panelFilters.ts:94-137`）；readout 已用同一读数与 `mentionedByKind` 子集（`architecturePanelReadout.tsx:110-153`）。空状态复用它可避免两处数字/措辞漂移；`mentionedByKind.function=5` 还给出了一键恢复路径。

**非目标**：不改服务端/API；不做 unresolved reason taxonomy（JSON vs out-of-scope vs stale 的服务端精确分类，后续另立任务）；不改默认 filter（functions 仍默认关闭）；不修 cache/refresh；不修改 `.archguard` 或请求参数字段。

## Plan

1. 新增 `src/modules/architecture/dom/readout/emptyStateCause.ts`（纯函数，无 React/DOM）：输入 `{ drawnEmpty, hasSeeds, granularity, hidden, detailReading?, truncation?, alternateTotal, unresolved }`，输出 `{ cause, primary, actions, sessionNote }`（或等价 tagged union）。优先级：kind 隐藏 → relation 隐藏 → isolated 隐藏 → detail cut → seeds-unresolved → no-seeds → granularity-empty/unknown。`filter-hidden` 的 `primary` 逐字复用 readout 的 hidden kind 格式化结果（例如 `107 functions (5 mentioned in this session)`）；从 `architecturePanelReadout.tsx` 抽出共享 formatter，禁止两份实现。
2. 扩展 `ArchitectureEmptyState`：保留现有 `message`（noSeeds/noSession 调用点不变），新增可选 `primary` / `actions` / `sessionNote` / `cause` / `unresolvedCount`；渲染 `data-architecture-empty-cause` 与 `data-architecture-empty-unresolved-count`。`architecturePanelCanvas.tsx` 在 `hasSeeds && drawnEmpty` 分支使用分类器结果；`ArchitecturePanel.tsx` 构造模型；`architecturePanelModel.ts` 补类型。
3. 主因动作：`Show mentioned (5)` 调 `showHiddenMentioned`（只把 hidden 的 mentioned kinds 加进 `keepMentionedKinds`）；`Show all` 调 `showAllFilter(filter)`；仅当 `filter` 不等于 `ARCHITECTURE_DEFAULT_FILTER` 时才把 `Reset filters` 作为恢复动作（默认 filter 下 reset 是 no-op）。文件粒度切换保留，但不要把过滤后的 `fileTotal=5` 当作按钮计数（改为不带计数或使用切换后请求的计数）。
4. sessionNote：4 个 unresolved 路径只在次因/footer；把 `architecture.emptyView.unresolvedFiles` 与 footer 的 `architecture.source.unresolved`/`unresolvedShort` 改为 scope-accurate 措辞（例如 “not part of the analyzed source graph”），12 个 locale 同步；主因文案不含 “analysis cache”，也不含具体 unresolved 路径。
5. 测试：新增 `src/modules/architecture/tests/emptyStateCause.test.ts`（纯分类器）；扩 `architectureTab.test.tsx`（组件行为）；`i18nArchitectureTabCompleteness.test.ts`（新 key）；必要时跑 `mobileCompactToolbar.test.tsx` 回归，不修改它。
6. 真实浏览器验证（AC3）当前会话默认视图；点 `Show mentioned (5)` 后 `entityNodes > 0`；截图；确认没有 `.archguard` 写入。
7. `npm run typecheck`、相关 vitest、anti-drift（若执行者在 worktree）。

## AC

- [ ] AC1 **纯分类器单测（当前会话真实读数 fixture）**：`npx vitest run src/modules/architecture/tests/emptyStateCause.test.ts` exit 0。核心 fixture 逐字为：
  `{ drawnEmpty: true, hasSeeds: true, granularity: 'entity', hidden: { byKind: { function: 107 }, mentionedByKind: { function: 5 }, byRelation: { call: 54 }, isolated: 0 }, unresolved: { files: ['src/modules/i18n/locales/en/chat.json', '.worktrees/gap-agy-resident-custom-model-experiment/src/modules/chat/transcript/ProviderSelectionEmptyState.tsx', '.worktrees/gap-agy-resident-custom-model-experiment/src/modules/i18n/locales/en/chat.json', '.worktrees/.gap-chat-turn-range-assumes-user-row-clientroot-cache/2409230eb3d26bef/src/modules/chat/transcript/ProviderSelectionEmptyState.tsx'], identifiers: [] } }`（`unresolved` 计数为 4）。
  断言：`cause.kind === 'filter-hidden'`；`primary` 逐字为 `107 functions (5 mentioned in this session)`；`sessionNote` 含这 4 个路径且不含 `analysis cache`；`primary` 不含这 4 个路径。同一测试文件追加：hidden 全空 + 4 unresolved → `seeds-unresolved`；hidden 全空 + 无 unresolved + `hasSeeds=false` → `no-seeds`；`hidden.byRelation.call>0` 且 `byKind` 全空 → `relation-hidden`；file 视图（无 kinds）不得产生 `107 functions` 文案。
- [ ] AC2 **组件行为**：`npx vitest run src/modules/architecture/tests/architectureTab.test.tsx` exit 0。`filter-hidden` 空状态包含 `Show mentioned (5)` 与 `Show all`；点前者调用 `changeFilter` 后 `keepMentionedKinds` 含 `function`，点后者得到 `showAllFilter(filter)` 的形状；当 `filter` 深等于 `ARCHITECTURE_DEFAULT_FILTER` 时 `Reset filters` 不作为恢复动作渲染；4 个 unresolved 路径只出现在 `data-architecture-empty-session-note` / footer，主因与 session note 均不含 `analysis cache`；组件带 `data-architecture-empty-cause="filter-hidden"` 与 `data-architecture-empty-unresolved-count="4"`。
- [ ] AC3 **真实浏览器读数**：用仓库的 Playwright/浏览器通道打开会话 `410b3e6b-5316-4796-8cec-60c179a2bbda` 的 Architecture tab（默认 filter）。断言 `[data-architecture-empty-cause="filter-hidden"]` 存在、`[data-architecture-empty-unresolved-count="4"]` 存在、主因文本含 `107 functions` 与 `5 mentioned`、4 个路径只在 session note/footer 且不含 `analysis cache`；点 `Show mentioned (5)` 并等待新读数后 `entityNodes > 0`（从 graph API 响应或 `[data-entity-id]` 计数读取，记录点击前后读数）；截图存 `tmp/` 并在完成记录贴路径。
- [ ] AC4 **不改服务端/请求参数/缓存**：`git diff --name-only <base>...HEAD` 不含 `server/modules/architecture/**`；请求参数字段形状不变（仍只用现有 `kinds` / `relations` / `keepMentionedKinds`，不新增字段）；`.archguard/query/manifest.json` 的 SHA-256 与 mtime 在单测、组件测试、浏览器验证前后不变（验证过程不触发 refresh、不写 cache）；`npm run typecheck` exit 0；`npx vitest run src/modules/architecture/tests/emptyStateCause.test.ts src/modules/architecture/tests/architectureTab.test.tsx src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0。完成记录贴 diff 文件清单、manifest 前后读数、typecheck 退出码与 tests/pass/fail。

## DoD

真实落地（不是“测试绿了就算”）：在交付树合并最新 develop 后，用真实浏览器打开会话 `410b3e6b-5316-4796-8cec-60c179a2bbda` 的 Architecture tab，按 AC3 采集：

(a) 空状态主因是 view 级 `filter-hidden`，逐字包含 `107 functions (5 mentioned in this session)`，不再把 unresolved 文件当作主因；
(b) 4 个 unresolved 路径只在 session note/footer，文案不含 “analysis cache”；
(c) 点 `Show mentioned (5)` 前后的 `entityNodes` 读数（后者 > 0），必要时再点 `Show all` 记录 entity/file 节点数；
(d) AC1–AC4 的逐条输出、diff 文件清单、manifest 前后 SHA-256/mtime、typecheck 退出码；
(e) 至少一张 `tmp/` 下的真实浏览器截图，并在任务里贴出路径；若浏览器通道不可用，不得以组件测试代替，任务保持未完成并说明缺失的验证手段。

## Touches

- src/modules/architecture/dom/readout/emptyStateCause.ts (new)
- src/modules/architecture/render/ArchitectureEmptyState.tsx
- src/modules/architecture/render/ArchitecturePanel.tsx
- src/modules/architecture/render/architecturePanelCanvas.tsx
- src/modules/architecture/render/architecturePanelModel.ts
- src/modules/architecture/render/architecturePanelReadout.tsx
- src/modules/architecture/tests/emptyStateCause.test.ts (new)
- src/modules/architecture/tests/architectureTab.test.tsx
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts
- src/modules/i18n/locales/en/common.json
- src/modules/i18n/locales/de/common.json
- src/modules/i18n/locales/es/common.json
- src/modules/i18n/locales/fr/common.json
- src/modules/i18n/locales/id/common.json
- src/modules/i18n/locales/it/common.json
- src/modules/i18n/locales/ja/common.json
- src/modules/i18n/locales/ko/common.json
- src/modules/i18n/locales/ru/common.json
- src/modules/i18n/locales/tr/common.json
- src/modules/i18n/locales/zh-CN/common.json
- src/modules/i18n/locales/zh-TW/common.json
- tasks/architecture-empty-state-scope-causes.md
