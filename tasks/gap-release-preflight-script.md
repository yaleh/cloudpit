---
id: gap-release-preflight-script
title: 发布 preflight：分支/推送/版本钉/迁移声明/门禁
status: ready
labels:
  - gap
  - P2
parent: null
children: []
extra:
  schema: execution
  priority: P2
---
## Proposal

今天的发布暴露了手做的机械检查：过期的 release.yml increment 默认值；缺失/错误的 release-notes（v3.3.0 声称 "no data migration" 却带了新迁移）；`git push yaleh develop` 因检出在 author 分支而静默 no-op。

Proposal：`scripts/release/preflight.mjs`（含测试）断言：当前分支 develop（或显式 override）；HEAD == local develop == yaleh/develop；distribution-check NEW_VERSION == target；release.yml increment default == target；`docs/operations/cloudpit-v<target>-release-notes.md` 存在；自上一 tag 以来 migrations/schema 有变化时 notes 必须提到 migration 且禁止 "no data migration"；target tag 不存在；`npm run docs:check` 与 `node scripts/docs/sync-version.mjs --check` 绿；并打印精确的 push（HEAD:develop）与 workflow-dispatch 命令。

<!-- dedup-ref --> 机制去重：开放集合无发布 preflight；`docs-check-ci`（done）是 docs:check 与 CI 本体，机制不同。独立立案。

## Plan

1. `scripts/release/preflight.mjs`：实现上述断言，每项独立读取并汇总；失败列出具体项与修复提示；成功打印 push/dispatch 命令。
2. 迁移检测：`git diff <prev-tag>..HEAD -- migrations server/modules/database`（或等价 schema 路径）非空 ⇒ notes 必须匹配迁移词且不得含 "no data migration"。
3. `scripts/release/tests/preflight.test.mjs`：临时 repo/夹具覆盖每项正臂与至少三项负控（increment 漂移、notes 缺迁移声明、tag 已存在）。
4. `package.json` 增加脚本入口；`docs/operations/releasing.md` 记录用法。

## AC

- [ ] AC1 `node --test scripts/release/tests/preflight.test.mjs` 退出 0，正臂全部通过并打印 push/dispatch 命令。
- [ ] AC2 负控：increment default 与 target 不等 ⇒ 非零；migrations 有变更但 notes 含 "no data migration" ⇒ 非零；target tag 已存在 ⇒ 非零。测试断言三者。
- [ ] AC3 分支/推送：HEAD != yaleh/develop 或当前分支非 develop（无 override）⇒ 非零并点名；`--branch` override 放行。
- [ ] AC4 门禁：`npm run docs:check` 与 `node scripts/docs/sync-version.mjs --check` 的退出码被纳入判定；任一非零 ⇒ preflight 非零。
- [ ] AC5 `package.json` 有 preflight 脚本入口；`docs/operations/releasing.md` 记录命令与各断言。

## DoD

在真实仓库跑 preflight：正臂打印精确 push（HEAD:develop）与 dispatch 命令；三类负控在夹具上真实非零。文档更新，读数（每项断言结果、命令）写入 Evidence。

## Touches

- tasks/gap-release-preflight-script.md
- scripts/release/preflight.mjs (new)
- scripts/release/tests/preflight.test.mjs (new)
- package.json
- docs/operations/releasing.md
