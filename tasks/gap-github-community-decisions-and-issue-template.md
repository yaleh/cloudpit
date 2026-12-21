---
id: gap-github-community-decisions-and-issue-template
title: GitHub P2：Fork/Discussions/Projects/profile/default branch 决策记录 +
  ISSUE_TEMPLATE/config.yml
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

P2 不是品牌替换，而是把 GitHub 社区面的「保留 / 开关 / 确认」变成可审计的决策记录，并只新增一个仓库文件。

当前读回（2026-12-21，`gh api`）：

- `isFork=true`，`parent.full_name=siteboon/claudecodeui`，GitHub 在仓库名下方显示 `forked from siteboon/claudecodeui`。
- `has_discussions=false`；`has_projects=true`，但仓库没有任何 Project。
- `default_branch=develop`；`main` 分支也存在。
- 用户 `yaleh` 的 `bio` 与 `websiteUrl` 为空；pinned repositories 是 `meta-cc`、`meta-prompt`、`archguard`、`baime`，没有 `cloudpit`。

### 需要记录/执行的决策

1. **Fork 标记：保留。** `isFork=true` 与 `forked from siteboon/claudecodeui` 是准确的上游归属，也满足 LICENSE §7 的归属要求。**不 detach、不删除重建**（删除会丢 stars/issues/releases）。
2. **Discussions：由人确认。** 建议开启，用于 Q&A / 公告；确认开启时执行 `PATCH /repos/yaleh/cloudpit` 的 `has_discussions=true`，并把 Discussions 链接加进 issue-template contact links。
3. **Projects：由人确认。** 当前开启但没有 Project；建议关闭 `has_projects=false`，减少仓库顶部 tab。若人决定保留，记录理由。
4. **个人 profile：由人决定。** 是否给 `yaleh` 补 bio/website、是否 pin `yaleh/cloudpit`。这不在仓库文件里，执行者只能读回，不能代写。
5. **Default branch：由人确认。** 当前 GitHub 默认是 `develop`；`main` 存在且 Docs Check 只在 push `main` 时触发。确认保持 `develop` 还是切到 `main`，并记录理由；切换需先审阅 release/fan-in 流程，不能在本任务里擅自改。
6. **Issue template 配置：执行。** 新增 `.github/ISSUE_TEMPLATE/config.yml`：
   - `blank_issues_enabled: false`
   - contact link：Documentation → `https://github.com/yaleh/cloudpit#readme`
   - contact link：Security report → `https://github.com/yaleh/cloudpit/security/advisories/new`
   - 若 Discussions 开启，再加一条 `https://github.com/yaleh/cloudpit/discussions`
   - 不指向 `cloudcli.ai`

### 决策记录

新增 `docs/evidence/github-identity/p2-decisions.json`，每个键至少包含：

- `decision`：`keep` / `enable` / `disable` / `pending-human`
- `reason`：一句话
- `readback`：实际执行的 `gh api` 命令与输出摘要
- `confirmedBy` / `confirmedAt`：人确认者与时间（未确认写 `null`）

键集合：`fork`、`discussions`、`projects`、`profile`、`defaultBranch`。

### 判据承载

新增 `scripts/github-community-config.test.mjs`，用 `yaml` 解析 `.github/ISSUE_TEMPLATE/config.yml`、读取 decisions JSON，断言必需键、contact link 形状、无 `cloudcli.ai`、以及 fork/parent 的 readback；对每个断言做一次 false-form（删 contact link、把 decision 改成非法值、把 URL 指向 cloudcli.ai 都必须变红）。

## Plan

1. 写 `docs/evidence/github-identity/p2-decisions.json` 的初始骨架（pending-human + 当前 readback）。
2. 写 `.github/ISSUE_TEMPLATE/config.yml`（先用 README/security 两条；Discussions 是否加由决策 2 决定）。
3. 写 `scripts/github-community-config.test.mjs`，覆盖正臂与 false-form。
4. 向人确认 Discussions、Projects、profile、default branch 四项；按确认结果执行 `gh api -X PATCH`，并把实际 readback 写回 decisions JSON。
5. 读回 `gh api repos/yaleh/cloudpit --jq '{fork,parent:.parent.full_name,has_discussions,has_projects,default_branch}'` 与 `gh api graphql` 的 profile pinned 状态，逐项对照 decisions JSON。
6. 记录不做的动作：不 detach fork、不删除重建、不擅自切 default branch、不代写个人 profile。

## AC

- [x] `node --test scripts/github-community-config.test.mjs` 退出 0；正臂解析 `config.yml` 与 decisions JSON，false-form 对缺失 contact link、非法 decision、`cloudcli.ai` URL 各至少变红一次。
- [x] `.github/ISSUE_TEMPLATE/config.yml` 可被 YAML 解析，`blank_issues_enabled === false`，至少包含 README 与 security advisories 两条 contact link，且没有任何 `cloudcli.ai`。
- [x] `docs/evidence/github-identity/p2-decisions.json` 含 `fork`、`discussions`、`projects`、`profile`、`defaultBranch` 五个键；每个键都有 `decision`、`reason`、`readback`、`confirmedBy`、`confirmedAt`。
- [x] Fork 保留读数：`gh api repos/yaleh/cloudpit --jq '.fork and (.parent.full_name == "siteboon/claudecodeui")'` 返回 `true`，decisions JSON 的 `fork.decision === "keep"`；没有 detach/重建记录。
- [x] `gh api repos/yaleh/cloudpit --jq '{has_discussions,has_projects,default_branch}'` 与 decisions JSON 中已确认的 decision 一致；未确认项保持 `pending-human`，不得先斩后奏。
- [ ] 由人 yale 确认 Discussions 开关并写入 decisions（待外部）
- [ ] 由人 yale 确认 Projects 开关并写入 decisions（待外部）
- [ ] 由人 yale 确认 personal profile 是否补 bio/website 与 pin cloudpit；执行者只读回 `gh api graphql` 的 bio/website/pinned（待外部）
- [ ] 由人 yale 确认 default branch 保持 `develop` 或切到 `main`，并写入理由；未确认前不改（待外部）
- [x] anti-drift：`git diff --name-only develop...HEAD` 只列出 `## Touches` 声明的文件；GitHub 设置变更由 `gh api` 读回承载。

## DoD

- 五个决策都有记录：Fork 标记保留、Discussions 开关、Projects 开关、个人 profile、default branch；每一项都有实际 `gh api` 读回与人的确认（未确认的明确写 `pending-human`）。
- `.github/ISSUE_TEMPLATE/config.yml` 在 GitHub 的 New issue 页面生效：空白 issue 关闭，Docs 与 Security 链接可达，若 Discussions 开启则有 Discussions 入口。
- Fork 仍显示 `forked from siteboon/claudecodeui`，没有被 detach 或重建；没有在未确认时改动 default branch 或个人 profile。
- 决策记录位于 `docs/evidence/github-identity/p2-decisions.json`，能被测试机械解析，不是只存在于会话 transcript。

## Touches

- .github/ISSUE_TEMPLATE/config.yml (new)
- docs/evidence/github-identity/p2-decisions.json (new)
- scripts/github-community-config.test.mjs (new)
- tasks/gap-github-community-decisions-and-issue-template.md

## ADR-007 dark-axis

该轴仍暗,理由:本任务只新增 `.github/ISSUE_TEMPLATE/config.yml`、`docs/evidence/github-identity/p2-decisions.json` 与 `scripts/github-community-config.test.mjs`，三者都落在 architecture-ratchet 的 SCAN_ROOTS（server / src / shared）之外，未新增或拆分模块目录、未新增依赖边，L_D 与 L_G 没有新的量化读数；architecture-ratchet 与 server-import-cycle-budget 读数不变。

## Evidence

Round 2026-12-21 (worktree `gap-github-community-decisions-and-issue-template`, branch `task/gap-github-community-decisions-and-issue-template`):

- AC1 — `node --test scripts/github-community-config.test.mjs` → tests 7, pass 7, fail 0, exit 0. 正臂解析 `config.yml`（`yaml`）与 decisions JSON；false-form 各自变红：缺 Documentation contact link、`decision="maybe"` 非法值、`https://cloudcli.ai` URL、删掉 pending-human 键，四条都由同一 validator 报错。
- AC2 — 直接 YAML 解析：`blank_issues_enabled=false`；contact links = `https://github.com/yaleh/cloudpit#readme` 与 `https://github.com/yaleh/cloudpit/security/advisories/new`；序列化后不含 `cloudcli.ai`；未加 Discussions 链接（其 decision 仍为 `pending-human`）。
- AC3 — decisions JSON 顶层键恰为 `fork,discussions,projects,profile,defaultBranch`；每项都有 `decision`/`reason`/`readback`/`confirmedBy`/`confirmedAt`。
- AC4 — `gh api repos/yaleh/cloudpit --jq '.fork and (.parent.full_name == "siteboon/claudecodeui")'` → `true`；decisions `fork.decision="keep"`；未执行 detach / 删除重建。
- AC5 — `gh api repos/yaleh/cloudpit --jq '{has_discussions,has_projects,default_branch}'` → `{"has_discussions":false,"has_projects":true,"default_branch":"develop"}`；discussions/projects/defaultBranch 三项均记为 `pending-human`，readback 登记上述实测值；三个已确认 decision 之外没有先斩后奏。
- AC6–AC9 — 待外部：Discussions / Projects / personal profile / default branch 四项保持 `pending-human`，本轮只做 `gh api` 读回（`gh api user --jq '{bio,blog}'` → `{"bio":null,"blog":""}`；pinned items → `meta-cc, meta-prompt, archguard, baime`，无 `cloudpit`），未做任何写入。
- AC10 — anti-drift：`anti-drift-touches-check.js --task gap-github-community-decisions-and-issue-template --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: 3 actual file(s), all within declared Touches (4 glob(s))`，exit 0。`registry-bare-filename-scan.js --check --root <wt>` exit 1（`known-sample supervisor-bus-identity.sh not found`）是既有环境读数：本仓库不是 quay-shaped tree（无 `plugin/scripts/registry-bare-filename-scan.ts`），且在 develop 检出上同样 exit 1，非本任务改动所致；fan-in 记为 not-applicable。

## Blocker

**2026-12-21T06:51:07.965Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=39815 typecheck passed=false end_ms=1797835472540 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：4bb8de84-e53a-47fe-b9e2-7ff96ca27dcb
