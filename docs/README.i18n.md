<!-- README 翻译状态表：12 种语言的唯一权威 -->
# README 翻译状态

Cloudpit 的界面提供 12 种语言（`en`、`de`、`es`、`fr`、`id`、`it`、`ja`、`ko`、`ru`、`tr`、`zh-CN`、`zh-TW`）。本表是 README 翻译状态的唯一权威：哪份已翻译、最近一次跟随英文的 commit、以及每份覆盖到哪里。

**覆盖边界**：只有 README 被翻译。`docs/user/`、`docs/admin/`、`docs/reference/` 等指南正文目前**仅提供英文**；本表中的“仅 README”即指该语言只有落地页是本地化文本，点进任何指南都会回到英文原文。

英文 [`README.md`](../README.md) 是唯一事实来源；任何翻译与英文冲突时，以英文为准。

## 状态表

| 语言 | 语言代码 | 文件 | 最后同步 commit | 覆盖范围 | 状态 |
| --- | --- | --- | --- | --- | --- |
| English | `en` | [README.md](../README.md) | `9d70b0b48` (2026-12-16) | README + 全部指南（权威源） | 当前 |
| Deutsch | `de` | [README.de.md](./README.de.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| Español | `es` | [README.es.md](./README.es.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前；语言质量待人工复核 |
| Français | `fr` | [README.fr.md](./README.fr.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前；语言质量待人工复核 |
| Bahasa Indonesia | `id` | [README.id.md](./README.id.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前；语言质量待人工复核 |
| Italiano | `it` | [README.it.md](./README.it.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前；语言质量待人工复核 |
| 日本語 | `ja` | [README.ja.md](./README.ja.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| 한국어 | `ko` | [README.ko.md](./README.ko.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| Русский | `ru` | [README.ru.md](./README.ru.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| Türkçe | `tr` | [README.tr.md](./README.tr.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| 简体中文 | `zh-CN` | [README.zh-CN.md](./README.zh-CN.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |
| 繁體中文 | `zh-TW` | [README.zh-TW.md](./README.zh-TW.md) | `9d70b0b48` (2026-12-16) | 仅 README | 当前 |

“最后同步 commit”指该翻译最后一次对齐的英文 README commit；每份翻译顶部的同步横幅也记录同一个 `source-commit`。英文 README 变更后，对应翻译需要重新对齐并更新本表与横幅。

## 已知缺口（后续任务）

- `scripts/docs/i18n.mjs` 的 `LANGUAGES` 目前只列 de/ja/ko/ru/tr/zh-CN/zh-TW 七种；es/fr/id/it 的结构检查由本任务单独用同一契约核验（12 个二级标题、3 张图、33 条正文链接、同步横幅、7 个 Provider id 全部一致），把四种新语言并入脚本的 `LANGUAGES` 属后续任务。
- 英文 `README.md` 与 T7 同步的 7 份翻译，其语言切换条仍只列 7 种；本任务新增的 4 份切换条已列全 12 种。把英文与其余 7 份的切换条补齐到 12 种，同属后续任务（不在本任务 Touches 内）。

## 术语与结构约定

- **不翻译的专名**：Cloudpit、Claude Code、Codex、Cursor、OpenCode、CodeBuddy、DeepSeek、Antigravity、Cockpit、Quay、Architecture、TaskMaster、MCP、ACP、TLS、git。
- **统一译法**：Provider → 各语言的 provider/Proveedor/Fournisseur/Penyedia；“resident session” → 各语言的 resident/residente/résidente 形式；“Inference” → 推理/Inferencia/Inférence/Inferensi/Inferenza。
- **结构对齐**：每份翻译与英文保持相同的二级标题数量与顺序、相同的图片引用集合（`screenshots/chat-dark.png`、`chat-hero.png`、`mobile-chat.png`）、相同的相对链接集合；文件都放在 `docs/` 下，因此英文的 `docs/...` 路径在翻译里写作 `./...`。
- **同步横幅**：每份翻译开头写明所跟随的英文 commit 与日期，并链接回英文 README。

## 维护与检查

1. 英文 README 变更后，更新对应翻译，并把“最后同步 commit”改为新的英文 commit。
2. 新增语言时在表中加一行，并保持 12 种语言一一对应（应用 locale 文件里已有的语言才加）。
3. 运行结构检查与链接检查：

```bash
node scripts/docs-check.mjs --scope i18n   # 结构检查（当前枚举 7 种；es/fr/id/it 见“已知缺口”）
node scripts/docs-check.mjs --scope links  # 全部相对链接
```

语言质量（语气、术语自然度）无法由脚本证明；本表只记录“对齐到哪个 commit、覆盖到哪里”，人工复核结果另行记录。
