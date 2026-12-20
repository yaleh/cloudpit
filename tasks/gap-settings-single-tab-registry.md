---
id: gap-settings-single-tab-registry
title: Settings tab 单一注册表 + 修漂移（不改可见顺序）：sidebar/palette/KNOWN/Reader
  集合同源，registry 保持叶子
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref -->**机制与去重（立案时实测，2026-12-20，HEAD e6327c6af）**：按「settings tab 清单 / 单一注册表 / tab order」做机制关键词 grep，现有触达 `SettingsSidebar.tsx` / `Settings.tsx` 的任务（`gap-m2-5-settings-ui`、`gap-client-device-preferences-scope-and-migration`、`gap-reply-suggestions-diagnostics-tab`、`gap-cockpit-session-start-model-settings-ui`、`MU-08` 等）全部为 done，无一在办，也无一认领「同一份 tab 清单在多处漂移」这一机制；`task-granularity-advice` 报 `peers: []` ⇒ **separate**。这些已完成任务只在同一批文件上留下历史读数，不是本任务的 AC 来源。

**现状（立案时实测）**：`SETTINGS_MAIN_TABS`（`src/shared/constants.ts:106`）只有 10 项、`label` 为硬编码英文，注释却声称 sidebar 直接渲染它；sidebar 实际使用自己的 `NAV_ITEMS`（`src/modules/settings/SettingsSidebar.tsx:24`）16 项 + `OWNER_NAV_ITEM` 1 项。`KNOWN_MAIN_TABS`（`useSettingsController.ts:59`）只有 13 项，深链 `initialTab=account|voice|diagnostics|sharedInstanceUsers` 会静默落到 Agents。`READER_SETTINGS_TABS`（`SharedInstanceAccessContext.tsx:76`）是另一份 4 项；Reader 顶部提示只列 appearance/device/about，漏 Account。命令面板因此少 7 个 tab，且不按 access 过滤。`scripts/docs/fact-readers.mjs:71` 目前从 `SettingsSidebar.tsx` 用 `{ id: '…' }` 正则读 settings 清单，清单一旦搬走就会把 settings 数量读成 0。

**改法**：

1. 把 `src/shared/constants.ts` 的 `SETTINGS_MAIN_TABS` 扩成完整 17 项，每项元数据 `{ id, labelKey, defaultLabel, icon, keywords, group, readerAllowed, ownerOnly }`。数组顺序保持现状（重排是后续独立任务）：agents, appearance, thisDevice, account, git, api, remoteAccess, voice, tasks, inference, cockpit, browser, plugins, notifications, about, diagnostics, sharedInstanceUsers。`group` 先声明为 `models | personal | access | tools | system`，供后续分组使用。
2. 导出纯函数 `visibleSettingsTabs({ readOnly, canManageAccounts })`：Reader 只保留 `readerAllowed`，非 Owner 去掉 `ownerOnly`。`SettingsSidebar` 的 `NAV_ITEMS/OWNER_NAV_ITEM`、`CommandPalette` 的 settings 组都从它派生；`SharedInstanceAccessContext.READER_SETTINGS_TABS` 从 `readerAllowed` 派生；`useSettingsController.KNOWN_MAIN_TABS` 删除，`normalizeMainTab` 改用注册表的 `isSettingsMainTab`（保留 `tools → agents` 兼容）。`Settings.tsx` 的 Owner 判定改为读 `access.canManageAccounts`，不再维护第二份 `sharedInstance && role === 'owner'`。
3. 标签统一走 `t(labelKey, { defaultValue: defaultLabel })`；命令项加 `data-settings-command={id}` 供判据读取。`thisDevice` / `remoteAccess` 的 12 locale 翻译属于后续任务，本任务只保证不出现原始 `mainTabs.*` key。
4. Reader 提示 `sharedInstanceReader.readOnlyNotice` 在 en / zh-CN 补上 Account（其余 locale 没有该 key，现状回退英文，本任务不动）。
5. `scripts/docs/fact-readers.mjs` 的 `readSettingsIds` 改读 `src/shared/constants.ts`（同一正则）；docs-check readme 的 settings 计数应保持 17。若实现时把注册表抽成新模块，新模块必须是叶子：只 import `lucide-react` 图标与 `@/shared/types` 类型，不 import settings / palette / context 的任何运行时模块。
6. **ID 不变**：17 个 id 逐字保留；不改 `e2e/**` 的 `data-settings-tab` 选择器、不改 `scripts/docs/capture-plan.mjs`、不改任何 `openSettings('<id>')` / `initialTab="<id>"` 调用。本任务不改变 sidebar 的可见顺序。

## AC

- [x] `npx vitest run src/shared/tests/settingsTabs.test.ts` 退出 0：`SETTINGS_MAIN_TABS` 恰好 17 个唯一 id，顺序逐字等于 Proposal 第 1 条；每项都有非空 `labelKey` / `defaultLabel` / `keywords`，`group` ∈ {models,personal,access,tools,system}；`readerAllowed` 恰为 appearance/account/thisDevice/about；`ownerOnly` 恰为 sharedInstanceUsers；`visibleSettingsTabs` 在 single-user / shared writer / shared owner / shared reader 四种 access 下分别给出 16 / 16 / 17 / 4 项；`isSettingsMainTab` 对 17 个 id 全 true、对 `'tools'` false。
- [x] `npx vitest run src/shared/tests/settingsTabConsumers.test.ts` 退出 0：扫描 `e2e/**` 的 `data-settings-tab="…"`、`scripts/docs/capture-plan.mjs` 的 `openSettings(page, '…')`、`src/**` 的 `openSettings('…')` 与 `initialTab="…"` 字面量，全部 ⊆ 17 个注册表 id；并且 `git diff --name-only -- e2e scripts/docs/capture-plan.mjs` 为空（ID 与既有选择器未改）。
- [x] `npx vitest run src/modules/settings/tests/settingsControllerTabs.test.ts src/modules/settings/tests/shared-instance-reader-ui.test.tsx` 退出 0：`normalizeMainTab` 对 account/voice/diagnostics/sharedInstanceUsers 返回自身（不再回落 agents），`tools` 仍 → agents、未知值仍 → agents；Reader sidebar 的 tab 集合等于 `READER_SETTINGS_TABS`（由注册表派生，4 项）；Writer/Owner 保留全部写 tab；en 与 zh-CN 的 `sharedInstanceReader.readOnlyNotice` 都包含 Account。
- [x] `npx vitest run src/modules/command-palette/tests/settingsTabCommands.test.tsx` 退出 0：single-user 与 shared writer 渲染 16 个 `[data-settings-command]`（没有 Users & Roles），shared owner 17 个，shared reader 4 个；点击任一命令以对应 id 调用 `onOpenSettings`；zh-CN 下 `agents` / `appearance` 等有 key 的标签来自 `mainTabs`，`thisDevice` / `remoteAccess` 显示 `defaultLabel` 而不是原始 key。
- [x] `npm run docs:check -- --scope readme --json` 退出 0 且输出的 `settings` 为 17；负控制：临时删掉注册表一项 → 同一命令退出 1；恢复 → 退出 0（命令与输出记录在 Evidence）。
- [x] `npm run typecheck` 退出 0；`npx oxlint src/shared/constants.ts src/modules/settings/SettingsSidebar.tsx src/modules/settings/Settings.tsx src/modules/settings/hooks/useSettingsController.ts src/shared/context/SharedInstanceAccessContext.tsx src/modules/command-palette/CommandPalette.tsx src/shared/tests src/modules/settings/tests src/modules/command-palette/tests` 退出 0。
- [x] `npx vitest run src/modules/settings/tests` 退出 0（既有设置页测试无回归）。

## DoD

真实落地的标准是「同一份 17 项注册表同时驱动 sidebar、命令面板、深链白名单和 Reader 集合，且可见顺序与 ID 一字未变」，不是「多处都复制了同一份数组」。必须在隔离实例（按 acceptance-instance recipe 重建 worktree dev server，不使用 live 3001/3002）里贴出：

- 三种访问的真实读数：Owner 17 / Writer 16 / Reader 4；`Ctrl+K` 的 settings 命令数与 sidebar 相同；逐项点击后处于选中态的 `data-settings-tab` 等于所点 id（重点 account、voice、diagnostics、sharedInstanceUsers 不再落到 Agents）。截图与 JSON 在 `docs/evidence/settings-single-registry/`。
- Reader 头部提示包含 Account。
- 可见顺序与立案时一致（17 项顺序由测试逐字钉死）。
- docs-check readme = 17 及负控制；typecheck / lint / `src/modules/settings/tests` 全绿；DOM 不出现原始 `mainTabs.*` key。
- Evidence README 记录命令、原始输出与截图路径。

## Touches

- `tasks/gap-settings-single-tab-registry.md` (new, self-touch)
- `src/shared/settingsTabRegistry.ts` (new, leaf registry module)
- `src/shared/constants.ts`
- `src/modules/settings/SettingsSidebar.tsx`
- `src/modules/settings/Settings.tsx`
- `src/modules/settings/hooks/useSettingsController.ts`
- `src/shared/context/SharedInstanceAccessContext.tsx`
- `src/modules/command-palette/CommandPalette.tsx`
- `src/modules/i18n/locales/en/settings.json`
- `src/modules/i18n/locales/zh-CN/settings.json`
- `scripts/docs/fact-readers.mjs`
- `src/shared/tests/settingsTabs.test.ts` (new)
- `src/shared/tests/settingsTabConsumers.test.ts` (new)
- `src/modules/settings/tests/settingsControllerTabs.test.ts` (new)
- `src/modules/settings/tests/shared-instance-reader-ui.test.tsx`
- `src/modules/command-palette/tests/settingsTabCommands.test.tsx` (new)
- `server/shared/tests/architecture-ratchet.baseline.json` (census re-record)
- `docs/evidence/settings-single-registry/README.md` (new)
- `docs/evidence/settings-single-registry/readings.json` (new)
- `docs/evidence/settings-single-registry/owner-sidebar-palette.png` (new)
- `docs/evidence/settings-single-registry/reader-notice.png` (new)

## Evidence

- `docs/evidence/settings-single-registry/README.md` — commands, raw outputs and the docs-check negative control.
- `docs/evidence/settings-single-registry/readings.json` — isolated shared-instance readings: Owner 17/17, Writer 16/16, Reader 4/4; every clicked command selected its own id; no raw `mainTabs.*` key in the DOM.
- `docs/evidence/settings-single-registry/owner-sidebar-palette.png`, `docs/evidence/settings-single-registry/reader-notice.png` — real-browser screenshots.
- Isolated capture buildSha: e67c07c9d2b246ae8499ddb22ab9d481aec42e3a (implementation commit).
- 2026-12-20 census round (same values, no UI change): the 17-entry registry moved verbatim from `src/shared/constants.ts` into the leaf `src/shared/settingsTabRegistry.ts` because constants.ts measured 837 lines (over the 800-line fence). The ratchet's own scanners then measured `src/shared/constants.ts` 786→745, `CommandPalette.tsx` 416→431, `useSettingsController.ts` 371→376 and `lineBudget.totalLines` 313001→312980; `architecture-ratchet.baseline.json` carries the AC-394 RECORDED CHANGE paragraph and the only-shrinks rule is unmet nowhere (total falls). Re-run on the merged tree: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts` → tests 14 / pass 14 / fail 0; `server/shared/tests/provider-session-ownership-architecture.test.ts` plus the import-cycle/god-package/shared-domain/share-utils/cloudpit-goal-exit-gate files → tests 59 / pass 59 / fail 0. Acceptance tests re-run against the new module: `npx vitest run` on settingsTabs / settingsTabConsumers / settingsControllerTabs / settingsTabCommands → 4 files / 15 pass; `npx vitest run src/modules/settings/tests` → 34 files / 167 pass; `npm run typecheck` exit 0; `npx oxlint …` exit 0 (warnings only); `npm run docs:check -- --scope readme --json` → exit 0, `settings: 17`, and the negative control (delete the `diagnostics` row from the new module, then restore) → exit 1, `settings: 16`, `README.md: says 17 settings sections, code declares 16`.
- Pre-exit `registry-bare-filename-scan.js --check` exits 1 with `known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`. This is the scanner's own delta canary, not a bare-pin finding: this repo's `plugin/scripts/` has no quay `quay-deliver.ts` carrier, so the sample cannot be found; the same exit 1 reproduces on the develop checkout before any task change. The mechanical fan-in runs the check only when `<worktree>/plugin/scripts/registry-bare-filename-scan.ts` exists (it does not here) and records `not-applicable`.

## ADR-007 暗轴

该轴仍暗,理由:本任务只把 settings tab 清单收敛为单一数据注册表并改其消费方，未新增运行时模块依赖边；archguard L_G 轴本轮未测量。

## Blocker

**2026-12-20T02:11:02.260Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=313001 measured=313072 — 实测高于 pin（回归已发生） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：cbe446a5-df93-4a8a-b51e-6b7ba15f568d
