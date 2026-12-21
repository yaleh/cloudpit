---
id: gap-github-visible-brand-workflows-and-attribution
title: GitHub P0：三个 release workflow 的 CloudCLI→Cloudpit 品牌替换 + README/NOTICE 精确归属声明
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

GitHub 仓库的 About 段仍与上游 `siteboon/claudecodeui` 的 description 完全相同，官网字段仍指向 `https://cloudcli.ai`；Releases 页上的 Local Runtime 预发布从 `v2.0.0` 到 `v3.3.0` 仍显示 `CloudCLI Local Server Runtime (...)`，正文也写 `CloudCLI Desktop` / `Local CloudCLI`。这些标题不是手写的，而是三个 release workflow 在发布时生成的：只改已发布 release 而不修 workflow，下一次发布仍会生成旧名。

同时，上游 LICENSE 的 Section 7 附加条款（`LICENSE:665-678`）要求在文档、README 或 Appropriate Legal Notices 中保留精确声明：

`CloudCLI UI (https://github.com/siteboon/claudecodeui)`

当前 `README.md` 的 “Relationship to upstream” 段与 `NOTICE` 只有分开的 `CloudCLI UI` 与 URL，没有这条带括号的精确串。本任务把 P0 收敛为两个可验证改动。

### 1. 三个 workflow 的用户可见品牌串

把所有用户可见的 `CloudCLI` 改成 `Cloudpit`：

- `.github/workflows/desktop-release.yml:189,191,193`：Local Runtime 预发布标题与正文。
- `.github/workflows/desktop-macos-branch-build.yml:40,82,84,86`：产物名、预发布标题与正文。
- `.github/workflows/desktop-windows-branch-build.yml:41,67,69,71`：产物名、预发布标题与正文。

保持不变：内部 env 名 `CLOUDCLI_SEMANTICS_BUILD_REQUIRED`、`cloudcli` 协议/scheme、上游包/镜像/服务名。它们属于兼容面，不是用户可见产品名。

### 2. 精确归属声明

在 `README.md` 的 “Relationship to upstream” 段（约 `README.md:262-270`）与 `NOTICE` 中各补一行：

`CloudCLI UI (https://github.com/siteboon/claudecodeui)`

不改写历史账本（`tasks/`、`goals/`、`adr/`、`experiments/`、`docs/proposals/`、`CHANGELOG.md`）。

### 非目标

本任务**不**重命名已经发布的 GitHub Release（`v2.0.0`–`v3.3.0` 的既有预发布标题）。那是 GitHub 上的外向写操作，需另行授权/任务；本任务只保证下一次 release 由修好的 workflow 生成 `Cloudpit` 名称。

### 判据承载

扩展现有 `scripts/release/tests/fork-release-workflows.test.mjs`（该测试已经读取三个 workflow 与 README，并已有 `LEGACY_TAG_PREFIXES` 的 false-form 模式），新增：

- 三个 workflow 中用户可见 `CloudCLI` 命中数为 0；
- `README.md` 与 `NOTICE` 的精确归属串各 1 处；
- 合成注入 `CloudCLI Local Server Runtime` / 删除归属串时同一检测函数必须变红。

## AC

- [x] `node --test scripts/release/tests/fork-release-workflows.test.mjs` 退出 0，输出含新增读数 `brand.user_visible_hits=0` 与 `attribution.exact=2`。
- [x] 同一测试文件内的 false-form 真实运行：向临时副本注入 `CloudCLI Local Server Runtime` 时检测函数返回非空命中，删除 README 或 NOTICE 的精确归属串时返回缺失；正臂在真实树上返回零命中。
- [x] 精确归属串逐字存在：`test "$(grep -cF 'CloudCLI UI (https://github.com/siteboon/claudecodeui)' README.md)" -eq 1 && test "$(grep -cF 'CloudCLI UI (https://github.com/siteboon/claudecodeui)' NOTICE)" -eq 1` 退出 0。
- [x] 兼容面未被误改：`test "$(grep -h 'CLOUDCLI_SEMANTICS_BUILD_REQUIRED' .github/workflows/desktop-release.yml .github/workflows/desktop-macos-branch-build.yml .github/workflows/desktop-windows-branch-build.yml | wc -l)" -eq 4` 退出 0；`cloudcli` 协议/scheme 与上游服务名不在本任务 diff 内。
- [x] README 结构未被破坏：`node scripts/docs-check.mjs --scope readme` 退出 0。
- [x] anti-drift：`git diff --name-only develop...HEAD` 只列出 `## Touches` 声明的文件。

## DoD

- 三个 workflow 已不再生成任何用户可见的 `CloudCLI` 标题/正文/产物名；下一次 release 会显示 `Cloudpit Local Server Runtime (...)` 与 `Cloudpit Desktop`。
- `README.md` 与 `NOTICE` 在 GitHub 与发布包中都能逐字看到 `CloudCLI UI (https://github.com/siteboon/claudecodeui)`，满足 LICENSE §7；上游归属没有被删除或藏起来。
- 现有 `fork-release-workflows.test.mjs` 的 false-form 证明该守卫不是空转：重新引入旧品牌串或删掉归属串都会让测试变红。

## Touches

- .github/workflows/desktop-release.yml
- .github/workflows/desktop-macos-branch-build.yml
- .github/workflows/desktop-windows-branch-build.yml
- README.md
- NOTICE
- scripts/release/tests/fork-release-workflows.test.mjs
- tasks/gap-github-visible-brand-workflows-and-attribution.md

## 验证记录

该轴仍暗,理由:本次只改三个 GitHub release workflow 的用户可见品牌串与 README/NOTICE 归属声明，无代码结构变更、无 L_D/L_G 架构读数可采（ArchGuard 轴向对文档/workflow 名称变更不适用）。

2026-12-21 续做轮复审（worktree, merge develop 后）：

- 上轮 `exited-not-landed` 的根因是 `scripts/tsconfig.json` 的 strict checkJs 对本任务新增守卫代码报 `TS7034`（`const hits = []`）与 `TS7006`（`readAt` 箭头参数），已补 JSDoc 类型注解修复（提交 `test(release): annotate brand-guard helper types for strict checkJs`）。
- `npm run typecheck` 退出 0（root + server + scripts 三段全绿）。
- `node --test scripts/release/tests/fork-release-workflows.test.mjs` 退出 0，12/12 通过；读数 `brand.user_visible_hits=0`、`attribution.exact=2`、`legacy.upgradeCmds=0`、`legacy.tag_prefixes=0`。
- AC-3 grep 精确归属串 README/NOTICE 各 1 处，退出 0；AC-4 兼容面 grep 计数 = 4，退出 0；AC-5 `node scripts/docs-check.mjs --scope readme` 退出 0。
- anti-drift：6 actual files 全部在 `## Touches` 内。
- `registry-bare-filename-scan --check` 退出 1 是既有环境读数（canary 样本 `supervisor-bus-identity.sh` 的 carrier `plugin/scripts/quay-deliver.ts` 在本仓库不存在），develop 未改动前同样复现；fan-in 记 not-applicable，未造 carrier。

## Blocker

**2026-12-21T06:38:29.751Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=41200 typecheck passed=false end_ms=1797834719799 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：a194a9c2-e276-4899-aacd-34f6c914d0ee
- 已解决：typecheck 修复后全量 typecheck 退出 0（见上）。
