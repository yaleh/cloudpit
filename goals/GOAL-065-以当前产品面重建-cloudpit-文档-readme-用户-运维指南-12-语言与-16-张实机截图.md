---
id: GOAL-065
title: 以当前产品面重建 Cloudpit 文档：README、用户/运维指南、12 语言与 16 张实机截图
status: achieved
kind: goal
origin: 用户 yale 2026-12-16：基于 v3.1.0..develop 的 5,070 个提交与 375
  个完成任务复核，确认做完整用户/运维指南、README 图片只用相对路径（只保证 GitHub）、翻译补到 12 种语言、纯 Markdown +
  docs/README.md 索引、用 MCP 浏览器截 16 张建议截图；要求创建 goal 并激活。
activatedAt: 2026-12-16T08:13:59.046Z
statusLog:
  - at: 2026-12-16T22:44:13.433Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

v3.1.0（2026-11-22）是上次发布。此后 develop 增加 5,070 个提交（3,634 个非台账）、2,334 个文件、+353,884/−42,664 行；375 个唯一任务翻 done。产品已有 7 个 Provider（claude/codex/cursor/opencode/codebuddy/dsh/agy）、12 个 locale、13 个设置 tab，以及 Cockpit、Quay、Architecture、Inference profiles、诊断日志等表面。README 仍按 Claude Code/Cursor/Codex 三 CLI 叙事，4 张截图停留在 2025-07/2026-03，7 份翻译跟随 upstream，docs/ 161 个 Markdown 无索引。

用户 yale 于 2026-12-16 确认：做完整用户/运维指南；README 图片只用相对路径（只保证 GitHub）；翻译补到 12 种语言；纯 Markdown + docs/README.md 索引；用 MCP 浏览器截 16 张建议截图。

## 范围

- 英文 README 重建（13 节），更新 package.json description/keywords 与 index.html meta。
- docs/README.md 索引；docs/user 12 篇、docs/admin 5 篇、docs/reference 3 篇、docs/development/docs.md。
- 隔离演示状态 + MCP 浏览器 16 张截图 + docs/screenshots/manifest.json。
- 12 种语言 README（英文 + 11 份翻译）与状态表。
- scripts/docs-check.mjs + docs.yml CI + 发布钩子。

## 非目标

- 不建 VitePress/Docusaurus；不改绝对图片 URL；不全量翻译指南正文。
- 不搬迁 docs/evidence、proposals、plans、experiments、analysis、architecture 的既有路径。
- 不截 live 3001，不使用真实用户数据；不伪造无法复现的界面状态。
- 不写自动化 Playwright 截图 spec；截图以 MCP 浏览器为采集方式。
- 不改产品运行时代码；只新增文档、夹具与检查脚本。

## 发布可见性

GitHub 默认分支保持 `main`；每次发布成功后由独立任务 `release-ff-main-after-publish` 把 `main` 快进到新 release tag（不 merge、不 force，不能 ff 则发布失败）。该任务是本 goal 的外部前置，不属于 9 条 AC；它保证相对图片与 README 在 GitHub 首页可见。

## 退出条件

- AC-522：隔离演示状态可复现且只写 state dir；判据读取 `docs/evidence/docs-demo-state/verify.json`。
- AC-523：16 张截图由 MCP 浏览器在隔离实例采集；判据读取 `docs/screenshots/manifest.json` 与 PNG 尺寸/哈希。
- AC-524：docs/README.md 覆盖全部顶层目录并标注内部记录；链接 0 死链。
- AC-525：12 篇用户指南存在、互链、结构一致，3 条代表流程经真实 UI 走通。
- AC-526：8 篇运维/参考文档存在，命令/路由/配置实读验证。
- AC-527：README 重建为当前产品面，7 Provider、无过期数字、相对图片全部存在。
- AC-528：现有 7 份翻译与新 README 结构同步。
- AC-529：新增 4 份翻译，12 语言状态表完整。
- AC-530：`npm run docs:check` 退出 0；三类负控各自非 0；CI 与发布钩子生效。

任一 AC 未通过时 goal 保持 active；merge、计划、会话记录都不算证据。