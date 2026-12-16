---
id: docs-i18n-sync-existing
title: 将现有 7 份 README 翻译同步到新英文结构
status: ready
labels:
  - docs
  - feature
  - i18n
parent: null
children: []
extra: {}
depends_on:
  - docs-readme-rebuild
goal_ac: AC-528
---
## Proposal

现有 7 份翻译（de/ja/ko/ru/tr/zh-CN/zh-TW）最后触碰 2026-11-02，每份开头明确写跟随 upstream README，内容仍是三 CLI 时代；之后 5,000 个提交、7 Provider、Cockpit/Quay/Architecture 等都没有进入翻译。本任务按新英文 README 重写这 7 份，保留语言切换与同步横幅，删除旧 upstream 叙事，并用结构检查保证不漂移。

## Plan

1. 以 T6 的新 README 为唯一源，提取 Hero、Quick start、Supported agents、Feature tour、链接与图片引用。
2. 逐份重写 7 个文件；保留原语言风格，统一术语表（Provider、resident、Cockpit、Quay、Architecture、Inference profiles 等）。
3. 每份顶部写同步横幅（源 commit/日期）与英文链接；移除 “follows the upstream README” 旧句。
4. 用英文结构做机械对齐：二级标题数量/顺序、图片引用集合、相对链接集合。
5. 实现 `scripts/docs/i18n.mjs` 的结构检查，并接入 `scripts/docs-check.mjs --scope i18n`。
6. 抽 2 份做人工可读性复核，把局限写入 Notes。

## AC

- [ ] AC1：de/ja/ko/ru/tr/zh-CN/zh-TW 7 份文件存在；移除 `follows the upstream README` 旧叙事；每份含英文 README 链接。
- [ ] AC2：`node scripts/docs-check.mjs --scope i18n` 退出 0；7 份的标题层级/数量、图片引用、链接集合与英文一致。
- [ ] AC3：不再出现 Claude Code/Cursor/Codex 三 CLI 时代句子或 `public/screenshots/` 旧路径。
- [ ] AC4：抽 2 份人工复核可读性；语言质量无法机械证明的部分在 Notes 明示。
- [ ] AC5：`git diff --name-only` 只列 7 个翻译文件、scripts/docs/i18n.mjs、scripts/docs-check.mjs、任务文件。

## DoD

- 翻译内容与英文 README 的事实一致（7 Provider、16 张截图、安装命令、链接）。
- 不机翻整篇指南；只翻 README。
- 结构检查能对“少一个标题/少一张图”报错，而不是只看文件存在。

## Touches

- docs/README.de.md
- docs/README.ja.md
- docs/README.ko.md
- docs/README.ru.md
- docs/README.tr.md
- docs/README.zh-CN.md
- docs/README.zh-TW.md
- scripts/docs/i18n.mjs (new)
- scripts/docs-check.mjs (i18n scope)
- tasks/docs-i18n-sync-existing.md

## Notes

- 现有翻译 banner 在 `docs/README.<lang>.md` 顶部，可直接替换为同步横幅。
- 不在本任务新增语言；es/fr/id/it 由 T8 负责。
