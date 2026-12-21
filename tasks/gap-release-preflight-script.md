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

- [x] AC1 `node --test scripts/release/tests/preflight.test.mjs` 退出 0，正臂全部通过并打印 push/dispatch 命令。
- [x] AC2 负控：increment default 与 target 不等 ⇒ 非零；migrations 有变更但 notes 含 "no data migration" ⇒ 非零；target tag 已存在 ⇒ 非零。测试断言三者。
- [x] AC3 分支/推送：HEAD != yaleh/develop 或当前分支非 develop（无 override）⇒ 非零并点名；`--branch` override 放行。
- [x] AC4 门禁：`npm run docs:check` 与 `node scripts/docs/sync-version.mjs --check` 的退出码被纳入判定；任一非零 ⇒ preflight 非零。
- [x] AC5 `package.json` 有 preflight 脚本入口；`docs/operations/releasing.md` 记录命令与各断言。

## DoD

在真实仓库跑 preflight：正臂打印精确 push（HEAD:develop）与 dispatch 命令；三类负控在夹具上真实非零。文档更新，读数（每项断言结果、命令）写入 Evidence。

## Evidence

- AC1: `node --test scripts/release/tests/preflight.test.mjs` → exit 0, 14/14 pass（tests 14 pass 14 fail 0）。正臂输出 `preflight: target=3.3.3 checks=9 failures=0`，并打印 `push:     git push yaleh HEAD:develop` 与 `dispatch: gh workflow run release.yml --repo yaleh/cloudpit --ref develop -f increment=3.3.3`。
- AC2: 同一 run 的负控各自断言 exit 1 并点名判据：`increment negative control`（`FAIL workflow-increment: increment.default=3.3.2 target=3.3.3`）；`migration negative control: "no data migration" with a migration change`（`FAIL migration-statement: changed=1 files since v3.3.2 ... notes contain "no data migration"`）；`migration negative control: notes that never mention a migration`；`tag negative control`（`FAIL tag-absent: tag v3.3.3 already exists`）。
- AC3: `branch control` 非 develop 检出 exit 1，点名 `FAIL branch: current branch feature/release-wip != develop`；`branch override` 以 `--branch release/3.3.3` exit 0；`head identity control` 远端不一致 exit 1，点名 `FAIL head-identity: HEAD=... develop=... yaleh/develop=... — the three refs are not the same commit`。
- AC4: `gate control: a red npm run docs:check` 与 `gate control: a red sync-version --check` 各自 exit 1；且 docs 红时 sync-version 那一行仍独立读出 `exit=0`（两门都运行、不短路）。
- AC5: `inventory` test 断言 `package.json` 的 `scripts["release:preflight"] === "node scripts/release/preflight.mjs"`，且 `docs/operations/releasing.md` 含 `npm run release:preflight`、`git push yaleh HEAD:develop`、`gh workflow run release.yml`、`NEW_VERSION`、`increment.default`、`no data migration`；文档新增 "Preflight before dispatching the workflow" 一节。
- 真实仓库读数（task worktree，target 3.3.3，`--branch task/gap-release-preflight-script`）：exit 1，`checks=9 failures=4` — `head-identity: HEAD=7dfe9227 develop=f6d7018a yaleh/develop=e0f0804f — the three refs are not the same commit`、`distribution-version: NEW_VERSION=3.3.2 target=3.3.3`、`workflow-increment: increment.default=3.3.2 target=3.3.3`、`release-notes: docs/operations/cloudpit-v3.3.3-release-notes.md is missing`；其余通过：branch override、`migration-statement: no migration-path changes since v3.3.2`、`tag-absent`、`docs-check: exit=0`、`sync-version: exit=0`。
- 真实仓库内容的正臂（local clone seeded from develop，按一次真实发布准备把 NEW_VERSION/increment default 改为 3.3.3 并写入 v3.3.3 notes）：exit 0，`checks=9 failures=0`，打印上述精确 push/dispatch 两行。
- 静态门：`npx tsc --noEmit -p scripts/tsconfig.json` exit 0；`npx oxlint scripts/release/preflight.mjs scripts/release/tests/preflight.test.mjs` exit 0。

该轴仍暗,理由:仅新增 scripts/release 发布工具与文档，未改动 src/server 模块图（本任务未运行 archguard）。

## Touches

- tasks/gap-release-preflight-script.md
- scripts/release/preflight.mjs (new)
- scripts/release/tests/preflight.test.mjs (new)
- package.json
- docs/operations/releasing.md
