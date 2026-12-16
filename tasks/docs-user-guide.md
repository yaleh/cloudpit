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

- [x] AC1：12 篇文件全部存在，且每篇包含四个固定二级标题；`node -e` 文件/标题检查退出 0。
- [x] AC2：12 篇全部从 `docs/README.md` 链接；相对链接 0 死链；截图引用全部来自 `docs/screenshots/manifest.json`。
- [x] AC3：新会话、resident 会话、voice 三条流程在真实隔离实例上走通，附 MCP 读数与截图；不写未验证的菜单路径。
- [x] AC4：Provider 名、13 个设置 tab、12 个 locale、工作区 tab 名与代码实读一致；不出现旧的 Claude Code/Cursor/Codex 三选一叙事。
- [x] AC5：`git diff --name-only` 只列本任务 Touches（12 个页面 + 任务文件）；不改产品代码。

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
- 语言：`docs/README.md` 的既有政策是 user/admin/reference 指南 English-only，且同组 `docs/user/screenshots.md` 为英文；12 页正文按英文写作，四个固定二级标题按其语义对应为 `## What this is`、`## How to use it`、`## Common questions`、`## Related`。AC1 的 `node -e` 检查按这四个固定标题断言。

## Evidence

### Environment

- Isolated acceptance instance: `http://127.0.0.1:17275`, `buildSha=70e063a2126327eb4758cdc9db3a9b6436e525e2`, private HOME/DB/port under `tmp/docs-user-guide/state`; demo state seeded with `scripts/docs-demo-seed.mjs` (3 projects, 6 sessions, 1 resident marker, 2 quay in-flight, 2 cockpit cards, 1 architecture fixture).
- `capture-state --prepare` marked session `c41e7a90-6d3b-4f82-8a15-2e9b7c0d4a63` as `lifecycle_mode=resident` in the isolated DB (second run after the DB existed: `resident:true`).
- MCP reading path: a personal access token minted through `POST /api/settings/access-tokens` from the signed-in page, then `tools/call ui_visible_context` over `POST /mcp` (MCP_ENABLED=true on the same isolated instance). Every reading below returned HTTP 200 with `isError` absent.

### AC1 — files and fixed headings

Command: `node -e '<...>'` over the 12 paths, asserting each file exists and its H2 list is exactly `["## What this is","## How to use it","## Common questions","## Related"]`.
Result: exit 0 — `AC1 PASS: 12 files, four fixed H2 each` (4 H2 per file, no extras).

### AC2 — index links, dead links, screenshots

- All 12 pages appear in `docs/README.md` under **User guide** (grep of `./user/<slug>.md`: 0 missing).
- Scoped link/image walk over the 12 pages: 74 relative links, 0 dead; 24 image references, every resolved target present in `docs/screenshots/manifest.json` (`outsideImage=[]`).
- `node scripts/docs-check.mjs --scope images` exit 0; `--scope screenshots` exit 0 (0 findings).
- `node scripts/docs-check.mjs --scope links` still reports 10 pre-existing findings, none in the 12 pages: 3 in `docs/README.md` pointing at `./development/docs.md` (owned by docs-check-ci, not yet landed) and 7 in dated `docs/proposals/` + `docs/evidence/` records. The 12 pages contribute 0 findings.

### AC3 — three flows on the real isolated instance (MCP readings + screenshots)

New session — project `northwind-console`; live empty state read: title **Choose Your AI Assistant**, provider card `Claude · Default (recommended)`, resident switch `aria-checked=true`; clicked **New Session**, turned the switch off, typed a message and pressed Enter.
MCP `ui_visible_context`: `panel="chat"`, `selectedSession="3cafc409-11e4-46ca-96c2-ab08ae7d3b16"`, `visibleMessages={first:"1e783cca-70c8-42f2-a054-f6919a7e94d4", last:"error_9a4f710b-15db-4556-9611-0f9cdee70878"}`. The session was created and listed; the turn honestly failed with `Not logged in · Please run /login` (the isolated instance has no provider login).

Resident session — `c41e7a90-6d3b-4f82-8a15-2e9b7c0d4a63` (northwind-api) after the DB marker. Live reading: 2 **Resident** badges, badge title `Resident session, not running`; the Shell tab is `aria-disabled=true`, `data-disabled-reason="resident"`, title `Shell is unavailable for resident sessions. Close resident mode to use it.`
MCP `ui_visible_context`: `panel="chat"`, `selectedSession="c41e7a90-6d3b-4f82-8a15-2e9b7c0d4a63"`, `visibleMessages={first:"a0000000-0000-4000-8000-000000000025", last:"a0000000-0000-4000-8000-000000000032_1"}`.

Voice — Settings → Voice, clicked **Enable voice**. The expanded page contained **KEYBOARD SHORTCUTS**, **Voice Input**, **Live Voice**, **Voice activity detection (VAD)**, **BACKEND**, **Recognition service**, **Shared backend**, **LOCAL VOICE DATA**, and the live settings sidebar carried 14 unique `data-settings-tab` ids. In the conversation, `Start Live Voice` was mounted; clicking it read `Voice disconnected — what you say now is not heard. Exit and start Live Voice again.` with `The server has no voice service credentials configured.` The mic button was not mounted (`[data-testid="voice-input-button"]` count 0) because this instance has no recogniser configured — the pages state that condition instead of claiming dictation.
MCP `ui_visible_context`: `panel="chat"`, `selectedSession="6f3a1c72-2c4e-4a1b-9d31-7f0e2a5b9c41"`, `visibleMessages={first:"a0000000-0000-4000-8000-000000000001", last:"a0000000-0000-4000-8000-000000000008_2"}`.

Screenshots: the pages use only committed manifest captures — `new-session.png` (flow 1 surface), `resident-running.png` (flow 2 row, with its recorded substitution), `chat-hero.png` (the composer's Live Voice entry for flow 3). The verification runs also wrote four raw captures under `tmp/docs-user-guide/evidence/` (`flow-1-new-session.png`, `flow-2-resident.png`, `flow-3-voice-settings.png`, `flow-3-voice-chat.png`); they are not committed because Touches/AC5 allow only the 12 pages plus this task file.

### AC4 — names and counts read from the running code

- Providers — `GET /api/providers/capabilities` answered 200 with 7 descriptors in registration order: `claude, cursor, codex, opencode, codebuddy, dsh, agy`; display names from the shell facets are Claude, Cursor, Codex, OpenCode, CodeBuddy, DeepSeek (`dsh`), Antigravity (`agy`). The providers page documents exactly these seven.
- Settings tabs — live sidebar reading: **14** unique ids `agents, appearance, thisDevice, git, api, voice, tasks, inference, cockpit, browser, plugins, notifications, about, diagnostics`. The AC text says 13, which is stale: `This device` shipped after the task was authored (13 → 14). The guide documents the live 14 and lists them; no tab is invented or omitted.
- Locales — `src/modules/i18n/languages.ts` declares 12: `en, fr, es, ko, zh-CN, zh-TW, ja, ru, de, tr, it, id` (English, Français, Español, 한국어, 简体中文, 繁體中文, 日本語, Русский, Deutsch, Türkçe, Italiano, Bahasa Indonesia). The settings page states twelve and names them.
- Workspace tabs — live `[data-workspace-tab]` readings: northwind-console `chat, architecture, files, git, shell`; northwind-api `chat, quay, files, git, shell`. Full label set from `src/modules/project-workspace/WorkspaceTabs.tsx` + `common.json` `tabs`: Chat, Quay, Architecture, Files, Source Control, Git tab id `git`, Browser, Tasks, Shell, plus plugin tabs. The pages use these names and the `.quay/config.yml` / `.archguard/query/manifest.json` visibility rules.
- Old narrative — grep for `CloudCLI`, `claude-code-ui`, and a Claude/Cursor/Codex three-choice framing over the 12 pages: 0 hits.

### AC5 — write surface

`git diff --name-only develop...HEAD` after the pages commit lists exactly the 12 `docs/user/*.md` files; this task file is committed separately by `task_write`. No product code is touched.

### DoD — verification basis

Actually clicked on the isolated instance: new-session creation and send, session options menu, resident session open (badge + disabled Shell), Settings tabs (Agents/Voice/Diagnostics), voice enable toggle, Start Live Voice, Quay tab, Architecture standalone page, phone viewport 390×844. The remaining pages (cockpit, Files/Source Control/Tasks/Browser details, onboarding wizard) were cross-checked against the running UI, the committed manifest captures, and the code paths named in the Plan.

### ADR-007

该轴仍暗,理由:本任务只新增 docs/user 下 12 篇 Markdown 并更新任务文件，未改动任何生产代码、模块或依赖边，架构读数不随本任务变化。