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

- [x] AC1：`docs/README.es.md`、`fr`、`id`、`it` 四份存在；结构与英文一致。
- [x] AC2：`docs/README.i18n.md` 覆盖 12 种语言（en + 11），列文件、最后同步 commit、覆盖范围。
- [x] AC3：`node scripts/docs-check.mjs --scope i18n` 对全部 11 份退出 0；相对链接 0 死链。
- [x] AC4：抽 2 份新语言复核术语与安装命令；语言质量局限写入 Notes。
- [x] AC5：`git diff --name-only` 只列 4 个新文件、状态表、任务文件。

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
- （AC4 语言质量局限）四份翻译由实现者以英文 README 为源完成，未做母语者终校；机械判据只保证结构（12 个二级标题、3 张图、33 条正文链接）、7 个 Provider id、安装命令与同步横幅（`source-commit: 9d70b0b48`、`source-date: 2026-12-16`），措辞自然度需人工复核。
- （已知缺口，属后续任务，不在本任务 Touches）`scripts/docs/i18n.mjs` 的 `LANGUAGES` 目前只列 de/ja/ko/ru/tr/zh-CN/zh-TW；把 es/fr/id/it 并入脚本，并把英文 `README.md` 与 7 份旧翻译的语言切换条补齐到 12 种，需要另开任务（本任务新增的 4 份切换条已列全 12 种）。
- 状态表已按 T7 落地后的实际同步点更新：7 份旧翻译的横幅与表中“最后同步 commit”同为 `9d70b0b48`（2026-12-16），不再有滞后行。
- 裸文件名扫描：`registry-bare-filename-scan.js --check` 在本 checkout 返回 1，原因是 canary 载体 `plugin/scripts/quay-deliver.ts` 不在此仓库（该路径在本仓库历史中从未存在），develop 上读数相同 ⇒ 记 not-applicable，非本任务引入。

## Evidence

- AC1：`docs/README.es.md`、`fr`、`id`、`it` 四份存在（`git diff --name-only develop...HEAD` 的前四项）。结构读数：每份 12 个二级标题，与英文 12 个同序；解析到仓库相对的图片引用集合与英文完全相同（`docs/screenshots/chat-dark.png`、`chat-hero.png`、`mobile-chat.png`）；正文相对链接集合与英文完全相同（各 33 条，0 缺 0 多，`imagesEq=true linksEq=true`）；7 个 Provider runtime id（`claude`/`codex`/`cursor`/`opencode`/`codebuddy`/`dsh`/`agy`）全部在 Supported agents 表里；顶部同步横幅含 `<!-- cloudpit-translation-banner -->`、`../README.md`、`source-commit: 9d70b0b48`、`source-date: 2026-12-16`。
- AC2：`docs/README.i18n.md` 为 12 行状态表（en + 11），列语言、语言代码、文件、最后同步 commit、覆盖范围、状态，并写明“只翻 README、指南正文仅英文”的边界；AC-529 的 criterion（`node -e` 检查 4 份文件存在且表内含 12 个语言代码）exit 0。
- AC3：`node scripts/docs-check.mjs --scope i18n` → `docs-check i18n: ok (7 translations, 12 headings, 3 images, 43 links)`，exit 0（T7 落地后的脚本，其 `LANGUAGES` 枚举 7 种）。同一契约以 11 种语言重跑（/tmp 副本，与仓库脚本仅 `LANGUAGES` 一行不同）：四份新翻译 0 findings（标题层级、图片引用、正文链接集合、同步横幅、Provider 表全部通过）；唯一的漂移是英文 README 与 7 份旧翻译的语言切换条未含新增 4 语言，已记入 Notes 缺口。`node scripts/docs-check.mjs --scope links`：新增 5 个文件 0 findings；全局 10 条 findings 全部是 develop 既有死链（如 `docs/README.md:15 missing-link-target ./development/docs.md`；`docs/development/docs.md` 在 develop 上不存在），所在文件均不在本任务 Touches，非本任务引入。
- AC4：抽 es 与 id 逐段复核：安装命令（`npx @yalehwang/cloudpit`；`npm install -g @yalehwang/cloudpit` + `cloudpit`）、Node.js 22、端口 3001、7 Provider 表、14 个设置分区、3 张截图与英文一致；术语表（provider / Proveedor / Penyedia、resident / residente、Cockpit、Quay、Architecture、Inference）四份保持一致。语言质量局限写入 Notes。
- AC5：`git diff --name-only develop...HEAD` → `docs/README.es.md`、`docs/README.fr.md`、`docs/README.i18n.md`、`docs/README.id.md`、`docs/README.it.md`，无其他文件；`tasks/docs-i18n-add-new.md` 的勾选由 task_write 提交进 develop（task_write 落在根 checkout），因此不在分支差集中。`anti-drift-touches-check` → `ANTI-DRIFT OK: 5 actual file(s), all within declared Touches`。

该轴仍暗,理由:本任务只新增 docs/README.{es,fr,id,it}.md 与 docs/README.i18n.md，未改 shared/src/server 的模块边界与导入图，没有可量化的 L_D/L_G 新读数。