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

- [x] AC1：de/ja/ko/ru/tr/zh-CN/zh-TW 7 份文件存在；移除 `follows the upstream README` 旧叙事；每份含英文 README 链接。
- [x] AC2：`node scripts/docs-check.mjs --scope i18n` 退出 0；7 份的标题层级/数量、图片引用、链接集合与英文一致。
- [x] AC3：不再出现 Claude Code/Cursor/Codex 三 CLI 时代句子或 `public/screenshots/` 旧路径。
- [x] AC4：抽 2 份人工复核可读性；语言质量无法机械证明的部分在 Notes 明示。
- [x] AC5：`git diff --name-only` 只列 7 个翻译文件、scripts/docs/i18n.mjs、scripts/docs-check.mjs、任务文件。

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
- 可读性人工复核（AC4）：逐段通读 de 与 ja 两份；术语表（Provider、resident/常駐、Cockpit、Quay、Architecture、Inference profiles）七份保持一致；语言切换条顺序与英文 README 相同，当前语言加粗、英文 `../README.md` 可点。局限：本复核由实现者完成，未做母语者终校；语言质量无法机械证明，机械判据只保证结构（标题层级、图片引用、链接集合、Provider 表、同步横幅）。
- 同步横幅记录 `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6`（根 README 最近一次改动）与 `source-date: 2026-12-16`；七份横幅均由 `scripts/docs/i18n.mjs` 机械校验。
- 机械读数：`node scripts/docs-check.mjs --scope i18n` → `docs-check i18n: ok (7 translations, 12 headings, 3 images, 43 links)`（exit 0）；`--self-test` 的 i18n 臂证明少一个标题（heading-level 漂移）或少一张图（image references 漂移）都会 exit 1。
- 裸文件名扫描：`registry-bare-filename-scan.js --check` 在本 checkout 返回 1，原因是 canary 载体 `plugin/scripts/quay-deliver.ts` 不在此仓库（该路径在本仓库历史中从未存在），develop 上读数相同 ⇒ 记 not-applicable，非本任务引入。
- 架构棘轮：本任务只重写 docs/ 翻译并新增 scripts/docs 校验，未改 shared/src/server 的模块边界与导入图；`scripts/tsconfig.json` typecheck 与 oxlint 均绿。
该轴仍暗,理由:本任务只重写 docs/ 七份 README 翻译并新增 scripts/docs/i18n.mjs 结构校验，未改 shared/src/server 的模块边界与导入图，没有可量化的新读数。

## Blocker

**2026-12-16T13:36:42.922Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfidocsi-RGqx8I/quay-run-mfidocsi/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：9e12025c-5e22-47c5-9dfa-cffe3d86eaf0
