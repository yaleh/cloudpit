---
id: gap-client-device-preferences-scope-and-migration
title: 客户端设备级偏好集中与迁移
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal
将客户端偏好范围明确为三项设备级设置：深色/浅色主题、语音快捷键、发送快捷键；其余客户端偏好继续按用户级保存与同步。新增设置窗口“此设备”区域统一管理和说明这三项。Appearance 页面保留主题快捷入口，工作区菜单保留主题和发送快捷键入口，Voice 页面保留语音快捷键入口；所有入口必须读写同一份设备级设置，避免状态分叉。设备偏好保存在当前浏览器/设备的本地持久化中，不新增服务端设备身份。

<!-- dedup-ref -->既有任务 `gap-voice-keyboard-shortcut-toggle`、`gap-voice-shortcut-options`、`gap-workspace-header-overflow-menu-replaces-edge-controls` 与 `gap-composer-send-key-touch-scoped` 已分别覆盖快捷键功能、菜单入口及触摸设备发送行为；本任务只调整设置范围、统一入口与迁移机制，不重复实现这些功能。

迁移须以每台设备为单位仅执行一次：优先将该设备已有的旧本地值作为初始设备值；若该设备没有旧本地值，首次迁移可用旧用户级服务端值作本地初值。持久化迁移标记后，设备设置不得再从用户级值回退或被登录后的用户偏好 hydration 覆盖，也不得再写入用户偏好 API。`theme` 从用户偏好键、迁移和服务端写入路径移除；`sendByCtrlEnter` 从 `uiPreferences` 拆分，`uiPreferences` 其余字段仍为用户级；`voiceShortcuts` 改走设备级存储。其余客户端偏好保持用户级；账号凭据、服务端配置等非客户端偏好继续由现有所有者管理。

## Plan
1. 定义单一设备偏好存储及一次性迁移语义，覆盖本地旧值优先、无本地旧值时从旧服务端值初始化、迁移后不回退且不再同步写回。
2. 将主题、发送快捷键和语音快捷键接入该存储；从 user preference key 集合和 `uiPreferences` 中移除对应字段，但保留其余用户级字段的 hydration、镜像和同步行为。
3. 在 Settings 中加入“此设备”集中区域，提供三项设置；Appearance 与工作区菜单、Voice 页面保留快捷入口并共用同一状态与持久化读写路径。
4. 补单元/组件/浏览器验证，检查两设备隔离、升级迁移、服务端 hydration 后的隔离、快捷入口同源和其它用户级偏好的同步。

## AC
- [x] `npx vitest run src/shared/tests/deviceSettings.test.ts src/shared/tests/userSettings.test.ts src/shared/tests/uiPreferencesContext.test.tsx src/shared/tests/themeContext.test.tsx src/shared/tests/voiceShortcuts.test.ts` 退出码为 0；测试断言三项设备设置本地持久化、设备隔离、旧值首次迁移、重复启动不重迁移，且主题、`sendByCtrlEnter`、`voiceShortcuts` 不进入用户偏好写入；`uiPreferences` 其余字段仍由用户偏好存储读写。
- [x] `npx vitest run src/modules/settings/tests/thisDeviceSettings.test.tsx src/modules/settings/tests/voiceShortcutsSettings.test.tsx src/modules/project-workspace/tests/workspaceMenuDeviceSettings.test.tsx` 退出码为 0；测试断言“此设备”区域显示三项设置，Appearance 的主题入口、工作区菜单的主题/发送快捷入口及 Voice 的快捷键入口都调用同一设备设置读写面。
- [x] `npx playwright test e2e/device-settings.spec.ts` 退出码为 0；以两个隔离浏览器上下文登录同一测试用户，分别修改主题、语音快捷键和发送快捷键，断言各自重载后保留本地值、相互不覆盖，同时修改一项用户级偏好后另一上下文能读到该值。
- [x] `npm run typecheck` 退出码为 0；客户端与服务端均无类型错误，且生产客户端调用中三项设备级设置不再调用 `writeUserPreference(s)` 或用户偏好 PATCH 写入。

## DoD
在真实应用设置界面通过两个彼此隔离的浏览器配置，以同一账号执行迁移前旧值、首次升级、后续重载与跨设备修改流程；观察三项设置各自在本设备稳定保留而不影响另一设备，确认用户级设置仍正常跨设备同步。Appearance、工作区菜单、Voice 页的快捷入口对同一设备设置产生一致读写结果；用户看到“此设备”统一说明。所有 AC 实测通过，迁移后的用户偏好记录不再被三项设备设置写回。

## Touches
- src/shared/settings/deviceSettings.ts (new)
- src/shared/settings/userSettings.ts
- src/shared/settings/uiPreferences.ts
- src/shared/context/ThemeContext.tsx
- src/shared/context/UiPreferencesContext.tsx
- src/shared/voice/voiceShortcuts.ts
- src/shared/constants.ts
- src/shared/types.ts
- src/modules/settings/Settings.tsx
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/hooks/useSettingsController.ts
- src/modules/settings/tabs/ThisDeviceSettingsTab.tsx (new)
- src/modules/settings/tabs/AppearanceSettingsTab.tsx
- src/modules/settings/tabs/VoiceSettingsTab.tsx
- src/modules/settings/tabs/VoiceShortcutsSection.tsx
- src/modules/project-workspace/WorkspaceMenu.tsx
- src/modules/project-workspace/WorkspaceMain.tsx
- src/modules/chat-support/hooks/useVoiceShortcuts.ts
- src/shared/tests/deviceSettings.test.ts (new)
- src/shared/tests/userSettings.test.ts
- src/shared/tests/uiPreferencesContext.test.tsx
- src/shared/tests/themeContext.test.tsx
- src/shared/tests/voiceShortcuts.test.ts
- src/shared/tests/uiPreferences.test.ts
- src/shared/tests/selectedProvider.test.ts
- src/modules/git-panel/tests/selectedProviderSync.test.tsx
- src/modules/chat/tests/sendOnEnter.test.tsx
- src/modules/settings/tests/thisDeviceSettings.test.tsx (new)
- src/modules/settings/tests/voiceShortcutsSettings.test.tsx
- src/modules/project-workspace/tests/workspaceMenuDeviceSettings.test.tsx (new)
- e2e/device-settings.spec.ts (new)
- shared/asr/list/sensevoice-core/index.ts (collateral: 逐字取自 task/gap-ac332-typecheck-red-sensevoice-core-falcon-import 的 cb9cbb8e2)
- shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts (new)
- tasks/gap-client-device-preferences-scope-and-migration.md

## Evidence

### AC1 — 设备存储与用户偏好拆分单测
`npx vitest run src/shared/tests/deviceSettings.test.ts src/shared/tests/userSettings.test.ts src/shared/tests/uiPreferencesContext.test.tsx src/shared/tests/themeContext.test.tsx src/shared/tests/voiceShortcuts.test.ts`
→ exit 0；`Test Files 5 passed (5)` / `Tests 51 passed (51)`（2026-11-29）。

断言覆盖：三项设备值本地持久化、两个独立 storage 的设备隔离、旧本地值首次迁移优先、无本地值时取旧服务端值、迁移标记后重复加载/re-hydrate 不回退；`userSettings` 的 hydrate 把 theme/voiceShortcuts/`uiPreferences.sendByCtrlEnter` 从账号记录剔除，且迁移 PATCH 中不再出现三者；`uiPreferences` 其余字段仍经 `readUserPreference`/`writeUserPreference` 读写。

### AC2 — “此设备”区域与三处快捷入口同源
`npx vitest run src/modules/settings/tests/thisDeviceSettings.test.tsx src/modules/settings/tests/voiceShortcutsSettings.test.tsx src/modules/project-workspace/tests/workspaceMenuDeviceSettings.test.tsx`
→ exit 0；`Test Files 3 passed (3)` / `Tests 17 passed (17)`（2026-11-29）。

`thisDeviceSettings` 断言区域显示主题/发送键/语音快捷键三个 switch，Appearance 的 DarkModeToggle 写入同一 device blob；`voiceShortcutsSettings` 断言快捷键只写 device blob、`savePreferences` 调用数为 0；`workspaceMenuDeviceSettings` 断言菜单的暗色与发送键行读写同一 device store。

### AC3 — 两个隔离浏览器上下文 + 首次升级
`npx playwright test e2e/device-settings.spec.ts`
→ exit 0；`1 passed (26.6s)`（2026-11-29，boot 3597ms）。

同一账号；A 选 dark/send=on/voice=on，B 选 light/send=off/voice=off；各自 reload 后保持；A 改 projectSortOrder=date 后 B reload 读到 date，而 B 的 device blob 未被覆盖。第三个隔离上下文预置旧形态（raw `theme=dark`、legacy `uiPreferences.sendByCtrlEnter=true`、镜像 `voiceShortcuts.enabled=true`）后首次加载：三项在“此设备”即为旧值、`device-settings:migrated=1` 落盘，reload 后保持 ⇒ DoD 的“迁移前旧值 / 首次升级 / 后续重载”在真实浏览器成立。

### AC4 — typecheck
`npm run typecheck` → exit 0（客户端、server、scripts 三条 tsc 全过，2026-11-29）。

develop 上原有的 `shared/asr/list/sensevoice-core` TS2307 是兄弟任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 尚未落地的基线红；本分支按 quay 的 mutually-gating 处理方式逐字取来其已验证修复 `cb9cbb8e2` 的两个文件（`shared/asr/list/sensevoice-core/index.ts`、新增 `falcon-sensevoice.d.ts`），与兄弟分支 `git diff` 为空，并已声明进 Touches。本任务自身的生产调用中 `writeUserPreference(s)`/用户偏好 PATCH 不再涉及 theme、sendByCtrlEnter、voiceShortcuts。

### 更广回归
- `npx vitest run src/modules/settings src/modules/project-workspace src/shared/tests` → 89 files / 585 tests pass。
- `npx vitest run src/modules/chat src/modules/chat-support src/modules/chat-composer src/modules/git-panel` → 171 files / 1520 passed + 1 skipped。
- `architecture-ratchet.test.ts` 35/35、`frontend-import-cycle-budget.test.ts` 15/15、`server-import-cycle-budget.test.ts` 14/14、`cloudpit-goal-exit-gate.test.ts` + `resident-legacy-path-ratchet.test.ts` 7/7 pass。

### ADR-007 暗轴
该轴仍暗,理由:本任务只改客户端设备级偏好范围与一次性迁移，不涉及架构图、依赖分析或 L_D/L_G 读数。

## Notes
- 迁移实现：`deviceSettings` 在构造时读取 device blob/标记与旧本地值；`userSettings.hydrate` 在成功拉到账号偏好后调用一次 `finalizeDeviceSettingsMigration`，把账号旧值作为最后兜底并写入标记；此后任何 hydrate 都是 no-op。
- 未改动 `e2e/mobile-composer-send-key.spec.ts`：它只测默认（账号无 sendByCtrlEnter）的触摸/键盘腿，设备默认值同样为 off，语义仍成立。

## Blocker

**2026-11-29T12:02:35.034Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：656c7acf-5a58-42f7-9533-38fdd6eef47b
