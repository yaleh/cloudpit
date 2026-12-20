---
id: gap-settings-tab-reorder-layout
title: Settings tab 重排 + 侧栏滚动 + 分组与文档同步：按心智顺序排列并补 12 locale 标签
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-settings-single-tab-registry
---
## Proposal

<!-- dedup-ref -->**前置与去重（立案时实测，2026-12-20，HEAD e6327c6af）**：本任务建立在 `gap-settings-single-tab-registry` 的单一注册表上，`depends_on` 已声明；提前读该任务会看到 registry 的 17 项元数据与 `visibleSettingsTabs` 判据。两条任务分开立案的理由是验收不同：前一条只证同源与 ID 不变，本任务证真实可达性、分组、移动端形态和文档同步，且必须在**未改顺序的树**上先取基线读数。`task-granularity-advice` 无其他在办 peer。

**目标顺序（唯一）**：

- Agents & models：agents → inference → voice → cockpit
- Personal：appearance → thisDevice → notifications
- Identity & access：account → git → api → remoteAccess → sharedInstanceUsers
- Tools & extensions：browser → tasks → plugins
- System：about → diagnostics

**改法**：

1. 只改 `SETTINGS_MAIN_TABS` 的数组顺序与 `group` 值（`models | personal | access | tools | system`）；id 不变，sidebar 与 palette 自动跟随。空 group 不渲染标题：Owner/Writer/single-user 显示 5 组，Reader 只显示有可见项的 personal（appearance/thisDevice）、access（account）、system（about）。
2. 桌面侧栏（>=768px）：按 group 渲染分组标题与分隔线；`aside` / `nav` 加 `overflow-y-auto`（以及必要的 `min-h-0`），保证 1366×768 与 1600×900 下最后一项（Diagnostics，Owner 另加 Users & Roles）可滚到并点击。分组标题用 `t('settingsGroups.<group>')` + en `defaultValue`；同批把 5 个 key 写进 12 个 locale。
3. 移动端（<768px）：17 个 pill 的单行 `overflow-x-auto` + `scrollbar-hide` 已达上限。默认复用移动端 workspace 的 trigger + Dialog 分组列表：trigger 显示当前 section 与 chevron，Dialog 内按 5 组列出全部可见项，空组不渲染，Escape/遮罩关闭、关闭后焦点回到 trigger；若实测选择分组换行 pill 等其它形态，必须在 evidence README 写明理由与读数，但「所有可见 tab 无需依赖隐藏横向滚动条即可发现、≤2 次操作到 Diagnostics」不变。
4. **先量基线再动生产代码**：在未改顺序的 worktree dev server（隔离实例，不用 live 3001/3002）上，1366×768 与 1600×900 记录 `nav.scrollHeight` / `nav.clientHeight`、Settings dialog rect、17 个 tab 的 rect、最后可见项与是否有裁切，并截屏；落地后同场景复测。基线/复测 JSON 与截图放 `docs/evidence/settings-tab-reorder/`，README 写明采集时间、命令与前后差异。
5. 文档同步：`README.md:128` 的 17 标签句子改成新顺序；`docs/user/settings-and-diagnostics.md` 的表格补 Remote Access 与 Users & Roles 到 17 行，按新顺序，计数保持 seventeen。给这张表与新 README 顺序加 docs-check：期望 id/标签/顺序/行数从 `SETTINGS_MAIN_TABS` 派生，不另写一份列表；实现放在 facts 事实检查里，并给 `--self-test` 加 settings-bad 臂（删一行、换两个标签、换 README 顺序都要 exit 1）。
6. 12 locale：补 `mainTabs.thisDevice` / `mainTabs.remoteAccess`。建议值（以各 locale 既有术语为准）：en This device / Remote Access；zh-CN 本设备 / 远程访问；zh-TW 本裝置 / 遠端存取；ja このデバイス / リモートアクセス；ko 이 기기 / 원격 액세스；de Dieses Gerät / Remote-Zugriff；fr Cet appareil / Accès distant；es Este dispositivo / Acceso remoto；it Questo dispositivo / Accesso remoto；ru Это устройство / Удалённый доступ；tr Bu cihaz / Uzak erişim；id Perangkat ini / Akses jarak jauh。同批补 5 个 `settingsGroups.*` 标题。
7. **ID 与选择器不变**：不改 `e2e/**` 既有 `data-settings-tab`、不改 `scripts/docs/capture-plan.mjs`、不改 `openSettings('<id>')` / `initialTab="<id>"` 调用；`src/shared/tests/settingsTabConsumers.test.ts` 保持绿。

## AC

- [x] `npx vitest run src/shared/tests/settingsTabs.test.ts src/modules/settings/tests/settingsSidebarOrder.test.tsx` 退出 0：注册表数组顺序逐字等于 Proposal 中的 17 项顺序；`group` 映射为 models: agents/inference/voice/cockpit，personal: appearance/thisDevice/notifications，access: account/git/api/remoteAccess/sharedInstanceUsers，tools: browser/tasks/plugins，system: about/diagnostics；Owner/Writer/single-user 的桌面 sidebar 渲染 5 个 `[data-settings-group]` 标题与 17/16/16 个 `[data-settings-tab]`，Reader 只渲染 3 个非空组与 4 个 tab。
- [x] `npx vitest run src/modules/settings/tests/settingsSidebarLocales.test.tsx` 退出 0：12 个 locale 的 `mainTabs.thisDevice` / `mainTabs.remoteAccess` / `settingsGroups.*` 均为非空 string；zh-CN 的 thisDevice/remoteAccess 不是英文默认（不是 `This device` / `Remote Access`）；`i18n.changeLanguage('zh-CN')` 渲染 sidebar 时显示 `本设备` / `远程访问`。
- [x] `npx playwright test e2e/settings-sidebar-reachability.spec.ts` 退出 0（隔离实例）：1366×768 与 1600×900 下 Owner 的 17 项全部可点击，点击 Diagnostics 与 Users & Roles 后选中态 id 正确；当 `nav.scrollHeight > nav.clientHeight` 时可通过侧栏滚动到达，最后一项 rect 在 dialog rect 内；390×844 下存在可发现的入口（trigger 或分组换行），打开后列出全部可见项，≤2 次操作到 Diagnostics，active trigger 显示当前 section；Escape/遮罩关闭后焦点回到 trigger。截图与 JSON 写 `docs/evidence/settings-tab-reorder/`。
- [x] `docs/evidence/settings-tab-reorder/before-1366x768.json` 与 `before-1600x900.json` 存在，包含 viewport、`nav.scrollHeight`、`nav.clientHeight`、dialog rect、17 个 tab rect、最后可见项与裁切读数；README 写明基线是在生产代码改动前采集（含时间与命令）。同场景 after JSON 存在且逐项可对比。
- [x] `npm run docs:check` 退出 0；`npm run docs:check -- --self-test` 退出 0。负控制（每项记录 exit 1 后恢复 0）：(a) 从 docs 表格删掉 Users & Roles 行；(b) 交换 README 句中两个标签的顺序；(c) 把表格一行改成旧标签名。检查的期望 id/标签/顺序/行数必须从 `SETTINGS_MAIN_TABS` 派生，不得手写第二份列表。
- [x] `npm run typecheck` 退出 0；`npx oxlint src/shared/constants.ts src/modules/settings/SettingsSidebar.tsx src/modules/settings/Settings.tsx` 退出 0。
- [x] `npx vitest run src/shared/tests/settingsTabConsumers.test.ts src/modules/settings/tests/shared-instance-reader-ui.test.tsx src/modules/settings/tests` 退出 0；`git diff --name-only -- e2e/cloudpit-brand-preview.spec.ts e2e/cockpit-task-history-report.spec.ts e2e/shared-instance-account-logout.spec.ts e2e/shared-instance-multi-browser.spec.ts scripts/docs/capture-plan.mjs` 为空。

## DoD

真实落地的标准是「在真实隔离实例里，1366×768 / 1600×900 与 390×844 都能到达全部可见 section，桌面有分组和可滚动侧栏，移动端不再依赖隐藏横向滚动条」，不是「数组换了个顺序」。必须贴出：

- 事前基线（未改顺序的树）与事后复测的 JSON + 截图；两档桌面视口都显示最后一项可达。若事前已不裁切，也保留读数并在 README 说明为何仍需要滚动/分组（Owner 17 项、更矮窗口或字号放大）。
- 桌面 5 组标题与 17 项顺序；Owner 的 Users & Roles 在 Identity & access 组；Diagnostics 仍在最后；空组不渲染。
- 390×844 的实际形态（trigger + Dialog 或分组换行）与 ≤2 次操作可达证据；active trigger 显示当前 section。
- zh-CN 真实 UI 显示「本设备 / 远程访问」与中文分组标题（非英文默认），en 仍正确。
- docs-check 全绿 + 三个负控制；README / 文档表 17 行新顺序；typecheck / lint / 设置测试全绿；17 个 id 与既有 e2e 选择器未变。
- Evidence README 记录命令、原始输出与截图路径。

## Touches

- `tasks/gap-settings-tab-reorder-layout.md` (new, self-touch)
- `src/shared/constants.ts`
- `src/shared/settingsTabRegistry.ts` (the registry the predecessor moved out of `constants.ts`)
- `src/modules/settings/SettingsSidebar.tsx`
- `src/modules/settings/Settings.tsx`
- `src/shared/tests/settingsTabs.test.ts`
- `src/modules/settings/tests/settingsSidebarOrder.test.tsx` (new)
- `src/modules/settings/tests/settingsSidebarLocales.test.tsx` (new)
- `src/modules/command-palette/tests/settingsTabCommands.test.tsx` (the palette label test; zh-CN now translates every mainTabs entry, so its untranslated-default assertion must follow)
- `e2e/settings-sidebar-reachability.spec.ts` (new)
- `playwright.config.ts`
- `README.md`
- `docs/user/settings-and-diagnostics.md`
- `scripts/docs/facts.mjs`
- `scripts/docs/fact-readers.mjs`
- `scripts/docs/selftest.mjs`
- `scripts/docs/settings-facts.mjs` (new)
- `src/modules/i18n/locales/de/settings.json`
- `src/modules/i18n/locales/en/settings.json`
- `src/modules/i18n/locales/es/settings.json`
- `src/modules/i18n/locales/fr/settings.json`
- `src/modules/i18n/locales/id/settings.json`
- `src/modules/i18n/locales/it/settings.json`
- `src/modules/i18n/locales/ja/settings.json`
- `src/modules/i18n/locales/ko/settings.json`
- `src/modules/i18n/locales/ru/settings.json`
- `src/modules/i18n/locales/tr/settings.json`
- `src/modules/i18n/locales/zh-CN/settings.json`
- `src/modules/i18n/locales/zh-TW/settings.json`
- `docs/evidence/settings-tab-reorder/README.md` (new)
- `docs/evidence/settings-tab-reorder/before-1366x768.json` (new)
- `docs/evidence/settings-tab-reorder/before-1600x900.json` (new)
- `docs/evidence/settings-tab-reorder/after-1366x768.json` (new)
- `docs/evidence/settings-tab-reorder/after-1600x900.json` (new)
- `docs/evidence/settings-tab-reorder/after-1366x768.png` (new)
- `docs/evidence/settings-tab-reorder/after-1600x900.png` (new)
- `docs/evidence/settings-tab-reorder/after-390x844.png` (new)

## 验证记录

- 2026-12-20：在合并 develop 后的 worktree 上逐条复跑 AC。
- AC1 `npx vitest run src/shared/tests/settingsTabs.test.ts src/modules/settings/tests/settingsSidebarOrder.test.tsx` → 2 files / 11 tests passed。
- AC2 `npx vitest run src/modules/settings/tests/settingsSidebarLocales.test.tsx` → 3 tests passed。
- AC3 `npx playwright test e2e/settings-sidebar-reachability.spec.ts` → 1 passed (21.6s)：自起隔离 shared-instance Owner（provision-accounts + SHARED_INSTANCE=1 + Vite），1366×768/1600×900 的 17 项 trial-click、Diagnostics 与 Users & Roles 选中、最后项滚入 Dialog，以及 390×844 trigger+dialog 两次操作、Escape/遮罩关闭与焦点回归全部断言通过。
- AC4 `docs/evidence/settings-tab-reorder/` 的 before/after JSON 存在：baseline 在实现前的 `fecc1ecb5` 树采集（1366 对话框裁掉 about/diagnostics/sharedInstanceUsers；1600 裁掉 sharedInstanceUsers；nav 不是滚动容器），after 在同一 spec 的隔离实例复测（1366 nav 969/624、scrollTop=345；1600 nav 969/743、scrollTop=226；最后项同时在 nav 与 dialog 内）。
- AC5 `npm run docs:check` → 0；`npm run docs:check -- --self-test` → 0（含删行、换 README 顺序、换旧标签三个 settings 负控制）；期望 id/标签/顺序/行数由 `readSettingsTabs` 从 `SETTINGS_MAIN_TABS` 解析。
- AC6 `npm run typecheck` → 0；`npx oxlint src/shared/constants.ts src/modules/settings/SettingsSidebar.tsx src/modules/settings/Settings.tsx` → 0。
- AC7 `npx vitest run src/shared/tests/settingsTabConsumers.test.ts src/modules/settings/tests/shared-instance-reader-ui.test.tsx src/modules/settings/tests` → 37 files / 176 tests passed；指定 e2e 文件与 `scripts/docs/capture-plan.mjs` 的 `git diff --name-only` 为空。
- 附加读数：`registry-bare-filename-scan --check` exit 1，其 canary carrier 固定为 quay 源码树的 `plugin/scripts/quay-deliver.ts`（本工作区无此树）⇒ 按共享教训记 not-applicable，不伪造 carrier。
- ADR-007 记录：
该轴仍暗,理由:本任务只重排 leaf 注册表条目并改设置侧栏渲染，未新增模块导入边，本会话未运行 archguard 图分析，故无 L_D/L_G 读数。
- 2026-12-20（续做轮）：上一轮 suite 红 `src/modules/command-palette/tests/settingsTabCommands.test.tsx` 是本任务引入的真红——该测试断言 zh-CN 的 `mainTabs.thisDevice` 未翻译、回退英文默认 `This device`，而本任务 AC2 要求 12 locale 全部翻译（zh-CN = `本设备` / `远程访问`）。按新意图更新该测试的两条断言并保留「不出现裸 key」不变量；`npx vitest run src/modules/command-palette/tests/settingsTabCommands.test.tsx` → 3 tests passed。

## Blocker

**2026-12-20T03:05:17.562Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/command-palette/tests/settingsTabCommands.test.tsx: AssertionError: expected 'Settings: 本设备' to contain 'This device' [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/command-palette/tests/settingsTabCommands.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：c476ff5c-7cd4-477f-83a8-ff9a85f05d87
