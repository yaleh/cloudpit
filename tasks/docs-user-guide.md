---
id: docs-user-guide
title: 编写 12 篇用户指南并逐页对齐真实 UI
status: ready
labels:
  - docs
  - feature
parent: null
children: []
extra: {}
depends_on:
  - docs-screenshot-capture
  - docs-index
goal_ac: AC-525
---
## Proposal

README 只做落地页；用户需要能按页面完成实际操作的指南。当前产品有 7 个 Provider、13 个设置 tab、resident/voice/Cockpit/Quay/Architecture 等表面，但没有任何用户文档。本任务写 12 篇 Markdown，统一结构，引用 T2 的 16 张截图，并在真实隔离实例上走通三条代表流程，确保文案不是从代码猜出来的。

## Plan

1. 先读 `docs/README.md`（T3）、T2 的 manifest 与 `docs/screenshots/`，确定每页可用的截图与链接。
2. 按产品面写 12 页：getting-started、workspace-and-sessions、chat-and-composer、providers-and-models、resident-sessions、voice、workspace-tabs、cockpit、quay、architecture、settings-and-diagnostics、mobile-and-desktop。
3. 每页固定结构：`## 这个功能是什么`、`## 怎么用`、`## 常见问题`、`## 相关`；步骤写真实菜单/按钮名。
4. 在隔离实例上用 MCP 浏览器走通：新建项目/会话、开启 resident、打开 voice；把 route、可见标签、读数写进 Notes。
5. 对照 `server/modules/providers/provider.registry.ts`、`src/modules/settings`、`src/modules/i18n/locales`、`src/modules/project-workspace/WorkspaceTabs.tsx` 核对事实。
6. 在 `docs/README.md` 的 user 组链接全部 12 页；跑链接检查。

## AC

- [ ] AC1：12 篇文件全部存在，且每篇包含四个固定二级标题；`node -e` 文件/标题检查退出 0。
- [ ] AC2：12 篇全部从 `docs/README.md` 链接；相对链接 0 死链；截图引用全部来自 `docs/screenshots/manifest.json`。
- [ ] AC3：新会话、resident 会话、voice 三条流程在真实隔离实例上走通，附 MCP 读数与截图；不写未验证的菜单路径。
- [ ] AC4：Provider 名、13 个设置 tab、12 个 locale、工作区 tab 名与代码实读一致；不出现旧的 Claude Code/Cursor/Codex 三选一叙事。
- [ ] AC5：`git diff --name-only` 只列本任务 Touches（12 个页面 + 任务文件）；不改产品代码。

## DoD

- 每页的 UI 标签逐字来自真实界面；至少 3 页的步骤由实际点击验证，其余页面由代码 + 运行界面交叉核对。
- 页面不复制 README 的营销文案；下载/安装细节链到 getting-started 或 admin。
- 截图 alt 文本可独立表达信息。

## Touches

- docs/user/getting-started.md (new)
- docs/user/workspace-and-sessions.md (new)
- docs/user/chat-and-composer.md (new)
- docs/user/providers-and-models.md (new)
- docs/user/resident-sessions.md (new)
- docs/user/voice.md (new)
- docs/user/workspace-tabs.md (new)
- docs/user/cockpit.md (new)
- docs/user/quay.md (new)
- docs/user/architecture.md (new)
- docs/user/settings-and-diagnostics.md (new)
- docs/user/mobile-and-desktop.md (new)
- tasks/docs-user-guide.md

## Notes

- `docs/user/screenshots.md` 由 T2 创建，本任务只链接，不重复创建。
- 不在本任务翻译指南正文；12 语言只覆盖 README（T7/T8）。
