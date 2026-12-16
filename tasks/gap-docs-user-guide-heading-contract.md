---
id: gap-docs-user-guide-heading-contract
title: 恢复 12 篇用户指南的中文 H2 字面契约并重新对齐真实 UI
status: ready
labels:
  - gap
  - docs
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-525
---
## Proposal

GOAL-065 的 AC-525 criterion 逐文件断言四个中文字面二级标题（`## 这个功能是什么`、`## 怎么用`、`## 常见问题`、`## 相关`）。当前 `docs/user/` 下 12 篇全部使用英文标题 `## What this is` / `## How to use it` / `## Common questions` / `## Related`，所以 criterion 在第一篇就红：`Error: getting-started.md missing ## 这个功能是什么`，exit 1。

前一轮为什么没站住：`docs-user-guide`（status: done，顶层 `goal_ac: AC-525`）的 `## Plan` 第 3 条明确要求每页固定结构为四个中文标题，但执行者在 `## Notes` 里把它们单方面改写成英文等价物，并把任务 AC1 重述成「按这四个英文标题断言」。goal criterion 从未跟着改，于是任务 done、AC 仍假。执行者不能单方面放宽验收定义；本轮按 criterion 的字面要求恢复标题，不改 criterion 本身。

修复方式：正文保持英文。`docs/README.md` 的既有政策是 user/admin/reference 指南 English-only，12 语言只覆盖 README；`docs/user/screenshots.md` 也是英文。因此四个 H2 采用「中文字面 token + 英文注释」的双语形式，例如 `## 这个功能是什么（What this is）`。它满足 criterion 的 `includes('## 这个功能是什么')`，同时不破坏英文读者的结构与 GitHub 渲染。不整篇翻译，不移除英文正文。

同一条 AC 的 expect 还有四臂需要一起复验：12 篇全部从 `docs/README.md` 链接；引用截图全部来自 T2 的 `docs/screenshots/manifest.json`；新会话、resident、voice 三条流程在真实隔离实例上用 MCP 浏览器走通并附读数；Provider 名、tab 名、命令、默认值与代码实读一致。前一轮对这些臂留下过读数，但「任务 done 而 AC 假」说明需要一次端到端复验后再交付。

机制判重：全部任务中只有 `docs-user-guide` 声明 `goal_ac: AC-525`，其 status 为 done；没有 todo/ready 任务声明它。`task-granularity-advice` 对 12 篇加 `docs/README.md` 报 `peers=[]`；`docs-readme-rebuild`（ready）只在正文提到 docs/README.md，未声明这 12 篇，故本任务独立立案。机械验收就是 AC-525 的原 criterion 本身；本任务不新建 suite 测试文件——新增 server 测试会牵动 duration baseline 与其它在飞任务，代价与本 docs 交付不成比例。

## Plan

1. 重读 AC-525 criterion 与 12 篇当前 H2；逐文件只改四个二级标题为规定双语形式，保留正文、相对链接、图片引用与行文不改。
2. 跑 AC-525 的原 criterion（逐字复制）并要求 exit 0；再用 `node -e` 断言每个文件恰好 4 个 H2，且四个中文字面串都在。
3. 校验 `docs/README.md` 的 User guide 表仍链接 12 篇（grep 缺失 0）；12 篇内相对链接走一遍 0 死链；所有图片引用路径都在 `docs/screenshots/manifest.json` 的条目集合内。manifest 当前顶层键是 `screenshots`；若 AC-523 的 gap 任务已改键，按当时的实际键读取并记录。
4. 重建隔离实例并重走三条流程：按 `docs/operations/isolated-acceptance-environment.md` 用 `node scripts/acceptance-instance.mjs start --worktree "$(git rev-parse --show-toplevel)" --state-dir "$PWD/tmp/isolated-acceptance-environment/state" --candidate "$(git rev-parse HEAD)" --json` 启动，用 `node scripts/docs-demo-seed.mjs --state-dir <state> --verify --json` 种演示态；再用 MCP `ui_visible_context` 读新会话、resident、voice 三处，把 route、可见标签、session id 与关键读数写进 Notes。
5. 对照代码实读文案事实：`server/modules/providers/provider.registry.ts`、`src/modules/settings`、`src/modules/i18n/languages.ts`、`src/modules/project-workspace/WorkspaceTabs.tsx`、`.env.example`；设置 tab 数以运行实例实读为准（前一轮实测 14，任务正文的 13 是陈旧读数），记录实际值。
6. 提交 12 篇改动；`git diff --name-only develop...HEAD` 只允许 12 篇 docs/user 文件与 `tasks/gap-docs-user-guide-heading-contract.md`。

## AC

- [ ] AC1：逐字运行 AC-525 的原 criterion（`node -e "..."`，12 个文件名与四个中文 H2 原样）exit 0，无 missing 报错。
- [ ] AC2：`node -e` 断言 12 篇每篇恰好 4 个 H2，且四行分别是 `## 这个功能是什么（What this is）`、`## 怎么用（How to use it）`、`## 常见问题（Common questions）`、`## 相关（Related）`；exit 0。
- [ ] AC3：`docs/README.md` User guide 表的 12 个 `./user/<slug>.md` 链接缺失 0；12 篇内相对链接 0 死链；图片引用全部命中 `docs/screenshots/manifest.json` 条目（输出 missing=0，并记录所用 manifest 键名）。
- [ ] AC4：隔离实例（记录 URL、buildSha、私有 state 路径）上新会话、resident、voice 三条流程各走通一次，Notes 附每条的 MCP `ui_visible_context` 读数与可见标签；至少记录一条真实失败/降级读数（如未登录 provider 的 error 帧或 voice 未配置的 disconnected 文案），不只写成功路径。
- [ ] AC5：Provider 名（7 个）、设置 tab 数、工作区 tab 名、文档中出现的命令与默认值与代码及运行实例实读一致，Notes 附实读值；settings tab 数以实测为准并注明与旧文案 13 的差异。
- [ ] AC6：`git diff --name-only develop...HEAD` 只列 12 篇 `docs/user/*.md` 与 `tasks/gap-docs-user-guide-heading-contract.md`，不含产品代码。

## DoD

- 在干净树上跑 AC-525 原 criterion 得到 exit 0；GitHub 渲染下每篇四节连续可读，双语标题不打断英文正文。
- 三条流程是在真实隔离实例上走通的，不是静态断言；给出启动/种子命令、实例 buildSha 与可复现的 MCP 读数。
- 截图只来自 T2 manifest；不新增未登记截图，不写未在运行界面出现的菜单路径。
- 不改 goal criterion，不改 `scripts/docs-check.mjs`（由 docs-readme-rebuild 与 docs-check-ci 持有），不新增 suite 测试文件。

## Touches

- docs/user/getting-started.md
- docs/user/workspace-and-sessions.md
- docs/user/chat-and-composer.md
- docs/user/providers-and-models.md
- docs/user/resident-sessions.md
- docs/user/voice.md
- docs/user/workspace-tabs.md
- docs/user/cockpit.md
- docs/user/quay.md
- docs/user/architecture.md
- docs/user/settings-and-diagnostics.md
- docs/user/mobile-and-desktop.md
- tasks/gap-docs-user-guide-heading-contract.md
