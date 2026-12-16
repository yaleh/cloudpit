---
id: docs-i18n-add-new
title: 新增 es/fr/id/it 四份 README 翻译并建立 12 语言状态表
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
goal_ac: AC-529
---
## Proposal

应用已有 12 个 locale（en/de/es/fr/id/it/ja/ko/ru/tr/zh-CN/zh-TW），README 却只有 7 份翻译，缺 es/fr/id/it。用户要求翻译补到 12 种语言（英文 canonical + 11 份翻译）。本任务新增 4 份，并建立 `docs/README.i18n.md` 状态表，明确“README 已翻译、指南正文仅英文”的覆盖边界。

## Plan

1. 以 T6 英文 README 为源，复用 T7 的术语表与同步横幅格式。
2. 新增 `docs/README.es.md`、`fr`、`id`、`it`，结构与英文一致。
3. 写 `docs/README.i18n.md`：12 行（en + 11），列语言、文件、最后同步 commit、覆盖范围。
4. 跑 `scripts/docs-check.mjs --scope i18n` 覆盖全部 11 份；跑链接检查。
5. 抽 2 份新语言复核术语与安装命令；在 Notes 明示语言质量需人工复核。

## AC

- [ ] AC1：`docs/README.es.md`、`fr`、`id`、`it` 四份存在；结构与英文一致。
- [ ] AC2：`docs/README.i18n.md` 覆盖 12 种语言（en + 11），列文件、最后同步 commit、覆盖范围。
- [ ] AC3：`node scripts/docs-check.mjs --scope i18n` 对全部 11 份退出 0；相对链接 0 死链。
- [ ] AC4：抽 2 份新语言复核术语与安装命令；语言质量局限写入 Notes。
- [ ] AC5：`git diff --name-only` 只列 4 个新文件、状态表、任务文件。

## DoD

- 12 种语言的状态表是唯一权威；缺翻译/滞后可一眼看出。
- 新翻译的安装命令、Provider 列表、截图引用与英文一致。
- 不改应用内 locale 文件；只改 README 翻译。

## Touches

- docs/README.es.md (new)
- docs/README.fr.md (new)
- docs/README.id.md (new)
- docs/README.it.md (new)
- docs/README.i18n.md (new)
- tasks/docs-i18n-add-new.md

## Notes

- “12 份”按 12 种语言理解：英文 + 11 份翻译。若实际想要 12 份翻译文件，需要再指定第 13 种语言。
- 状态表必须覆盖 T7 的 7 份，避免两条翻译任务各自维护一份表。
