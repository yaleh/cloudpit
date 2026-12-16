---
id: docs-screenshot-capture
title: 用 MCP 浏览器在隔离实例采集 16 张文档截图
status: ready
labels:
  - docs
  - feature
  - ui
parent: null
children: []
extra: {}
depends_on:
  - docs-demo-fixture
goal_ac: AC-523
---
## Proposal

README 与用户指南需要 16 张真实界面截图，但现有 `public/screenshots/` 是 2025-07/2026-03 的三 CLI 时代图片（品牌仍为 Claude Code UI）。本任务用 MCP 浏览器在 `docs-demo-fixture` 的隔离实例上按固定路线、视口、主题采集，写入 `docs/screenshots/` 与 manifest；每张图记录来源与状态，禁止使用 live 数据或后期合成。

## Plan

1. 用 `scripts/acceptance-instance.mjs start` 启动 T1 的 state，读取 `<state>/credentials.json` 登录；确认 `/api/projects` 是 3 个演示项目。
2. 固定 `locale=en-US`、`timezone=UTC`、`reducedMotion=reduce`；桌面用 1440×900，手机用 390×844；主题按清单切换。
3. 按清单逐张导航、点击展开必要面板、等待就绪标记；每张先 `browser_evaluate` 读 route/theme/viewport/可见标记，再 `browser_take_screenshot` 存 `docs/screenshots/<slug>.png`。
4. 生成 `docs/screenshots/manifest.json`（16 条：slug、file、route、state、viewport、theme、seed、sourceSha、capturedAt、可选 substitutedFor）。
5. 生成 `docs/user/screenshots.md` 画廊，引用全部 16 张。
6. 运行 DOM 文本 forbidden 扫描与 `node scripts/docs-check.mjs --scope screenshots`；把每张读数与 2 张原尺寸复核记录写入 Notes。

## AC

- [ ] AC1：16 张 PNG 位于 `docs/screenshots/`，桌面 1440×900、手机 390×844，非空，SHA-256 互异；`node scripts/docs-check.mjs --scope screenshots` 退出 0。
- [ ] AC2：manifest 16 条，字段齐全；每条 `file` 存在；`docs/user/screenshots.md` 引用全部 16 张。
- [ ] AC3：DOM 文本 forbidden 扫描 0 命中：`/home/`、`yale`、真实项目名、`Bearer `、`sk-`、token。
- [ ] AC4：每张图的 MCP 读数（route、theme、viewport、可见性标记）与来源 URL（127.0.0.1:nonce）记入 Notes。
- [ ] AC5：无法确定性复现的状态必须记 `substitutedFor` + 原因，不得用 live 页面或合成图；替代屏也必须在 16 张清单内。
- [ ] AC6：截图只来自隔离实例；live 3001 未登录、未截取、DB mtime 不变。

## DoD

- 16 张全部来自真实运行的隔离实例；至少 2 张按原尺寸人工复核（文字不糊、无敏感信息、无 loading/spinner）。
- manifest 可由 `docs-check` 重读；重跑采集时尺寸/主题/route 可复现。
- 不把截图提交到 `public/screenshots/`；不引用旧图。

## Touches

- docs/screenshots/home-overview.png (new)
- docs/screenshots/chat-hero.png (new)
- docs/screenshots/chat-dark.png (new)
- docs/screenshots/new-session.png (new)
- docs/screenshots/agents-settings.png (new)
- docs/screenshots/resident-running.png (new)
- docs/screenshots/cockpit-stage.png (new)
- docs/screenshots/quay-panel.png (new)
- docs/screenshots/architecture.png (new)
- docs/screenshots/workspace-tabs.png (new)
- docs/screenshots/inference-profiles.png (new)
- docs/screenshots/diagnostics.png (new)
- docs/screenshots/onboarding.png (new)
- docs/screenshots/mobile-chat.png (new)
- docs/screenshots/mobile-tabs.png (new)
- docs/screenshots/cockpit-remote.png (new)
- docs/screenshots/manifest.json (new)
- docs/user/screenshots.md (new)
- scripts/docs-check.mjs (screenshots scope)
- scripts/docs/manifest.mjs (new)
- scripts/docs/capture-plan.mjs (new)
- scripts/docs/capture-state.mjs (new)
- scripts/docs/capture-screenshots.mjs (new)
- scripts/fixtures/docs-demo/quay/tasks.json (new)
- .gitignore (docs demo fixture un-ignore)
- tasks/docs-screenshot-capture.md

## Notes

- 截图清单：home-overview、chat-hero、chat-dark、new-session、agents-settings、resident-running、cockpit-stage、quay-panel、architecture、workspace-tabs、inference-profiles、diagnostics、onboarding、mobile-chat、mobile-tabs、cockpit-remote。
- 若 MCP 浏览器被占用，可终止冲突的浏览器进程后重试；不得改用 live 实例。
- 本任务必须在具备 Playwright MCP 的会话执行；普通 worker 缺该工具时 park needs-human。
