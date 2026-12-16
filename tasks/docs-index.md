---
id: docs-index
title: 建立 docs/README.md 索引并标注内部工作记录
status: ready
labels:
  - docs
  - feature
parent: null
children: []
extra: {}
depends_on: []
goal_ac: AC-524
---
## Proposal

`docs/` 现有 161 个 Markdown、26 MB，却没有入口：architecture 是稳定技术文档，proposals/plans/evidence/experiments/analysis 是带日期的工作记录，operations 混有用户可用的运维说明与一次性实验。用户已选择纯 Markdown + `docs/README.md` 索引；本任务建立唯一入口，并在不搬迁任何内部路径的前提下标注它们。

## Plan

1. 盘点 `docs/` 顶层目录与现有 `docs/architecture/README.md`、`docs/proposals/*`、`docs/operations/*` 的实际内容。
2. 写 `docs/README.md`：五组（user / admin / reference / development / internal）+ 阅读顺序 + 贡献者入口。
3. internal 组明确标注 `proposals/`、`plans/`、`evidence/`、`experiments/`、`analysis/` 为 dated internal records；`architecture/` 标注为稳定技术文档。
4. 不做任何内部目录的移动/删除；索引链接使用现有相对路径。
5. 跑 `node scripts/docs-check.mjs --scope links`（由 T6/T9 提供；本任务先用 `node -e` 检查本地相对链接）并记录。

## AC

- [ ] AC1：`docs/README.md` 存在，覆盖 user/admin/reference/development/internal 五组，并列出 architecture、proposals、plans、evidence、experiments、analysis。
- [ ] AC2：内部目录标注为 dated internal records；architecture 标注为稳定技术文档；不出现“把这些目录当成产品文档”的误导。
- [ ] AC3：`node -e` 链接检查退出 0；`git diff --name-only` 不含 evidence/proposals/plans/experiments/analysis/architecture 的移动或删除。
- [ ] AC4：README 只链接本索引，不复制目录结构；索引中的用户/运维页面路径与 T4/T5 的落点一致。

## DoD

- 索引是 `docs/` 的唯一入口；人从 README 可在一跳内到达用户指南、运维指南、开发文档与内部记录说明。
- 不搬迁任何被任务 AC/DoD 或证据 JSON 引用的路径。

## Touches

- docs/README.md (new)
- tasks/docs-index.md

## Notes

- 用户明确要求纯 Markdown；不引入静态站点生成器。
- T4/T5 的页面必须从这里可发现；T6 README 只链接本索引。
