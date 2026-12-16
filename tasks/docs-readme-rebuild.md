---
id: docs-readme-rebuild
title: 重建英文 README 为当前产品面并更新包元数据
status: ready
labels:
  - docs
  - feature
parent: null
children: []
extra: {}
depends_on:
  - docs-screenshot-capture
  - docs-index
  - docs-user-guide
  - docs-admin-reference
goal_ac: AC-527
---
## Proposal

README 当前是 fork diff 叙事：首段仍写 Claude Code/Cursor/Codex 三 CLI，自述 2,200 个非 merge 提交/930 个文件（实际自 fork 点 16,179/7,372），Features 缺 7 Provider、Cockpit、Quay、Architecture、Inference、Diagnostics。本任务把 README 重建为落地页：13 节结构、7 Provider 表、16 张相对路径截图、真实链接，并更新 package.json/index.html 元数据；历史 diff 叙事交给 CHANGELOG/Release。

## Plan

1. 读 `docs/README.md`、12 篇用户指南、8 篇运维/参考、T2 manifest，确定 README 的链接与截图落点。
2. 按 13 节写：Hero、Hero screenshot、为什么是 Cloudpit、Quick start、Supported agents、Feature tour、Workspace surfaces、Configuration & data、Security、Development、Releasing、FAQ、Relationship to upstream。
3. 7 Provider 表从 `server/modules/providers/provider.registry.ts` 实读；设置 tab/语言/工作区 tab 从代码实读。
4. 图片只用相对 `docs/screenshots/...`；Hero 用 light/dark `<picture>` + 手机一张；gallery 链到 `docs/user/screenshots.md`。
5. 更新 `package.json` description/keywords 与 `index.html` meta description；删除 `public/screenshots` 引用。
6. 实现 `scripts/docs-check.mjs --scope readme` 与 `scripts/docs/links.mjs`；跑检查并记录。

## AC

- [x] AC1：`node scripts/docs-check.mjs --scope readme` 退出 0；7 Provider 全部出现；不含 `2,200 non-merge`、`930 changed files`、`Claude Code UI`、未授权 `siteboon`；无易漂移的提交/文件数字。
- [x] AC2：README 13 节结构；图片只用相对 `docs/screenshots/...`，全部存在；所有相对链接可解析；不引用 `public/screenshots/`。
- [x] AC3：`package.json` description/keywords 与 `index.html` meta description 更新；`npm pack --dry-run` 含 README.md。
- [x] AC4：Supported agents 表与 registry 一致；Workspace surfaces 与 `WorkspaceTabs.tsx` 一致；设置 tab 数与 `src/modules/settings` 一致。
- [x] AC5：`git diff --name-only` 只列 README.md、package.json、index.html、scripts/docs-check.mjs、scripts/docs/links.mjs、任务文件。

## DoD

- 在 GitHub 渲染语义下检查相对路径、锚点、表格、`<picture>`；npm 页面图片不可见按约定接受，alt 文本可独立读。
- README 不复制用户指南正文；每节一跳内到达目标页。
- Relationship to upstream 压缩到 3–5 句，不写会腐烂的提交数。

## Touches

- README.md
- package.json
- index.html
- scripts/docs-check.mjs (readme scope)
- scripts/docs/links.mjs (new)
- tasks/docs-readme-rebuild.md

## Notes

- 用户已确认相对路径只保证 GitHub；不写绝对 raw/jsDelivr URL。
- `main` 目前停在 fork 点 `fd424f3f`；GitHub 默认分支需另做 ops 决策（切 develop 或发布后 ff main），不在本任务改仓库设置。
- 16 张图必须由 T2 产出；本任务不新截、不合成。


2026-12-16 决定：每次发布后 ff main（不 merge、不 force），由 release-ff-main-after-publish 落地；上文“需另做 ops 决策”已关闭。README 仍只使用相对路径。

## Evidence

实现 commit：`docs: rebuild README as the current product landing page`（worktree `docs-readme-rebuild`，branch `task/docs-readme-rebuild`）。README 为 H1 hero + 12 个 H2（Hero screenshot、Why Cloudpit、Quick start、Supported agents、Feature tour、Workspace surfaces、Configuration & data、Security、Development、Releasing、FAQ、Relationship to upstream），合计 13 节；License 作为结尾段落保留（非第 14 节）。

- **AC1**：`node scripts/docs-check.mjs --scope readme` → `docs-check readme: ok (13 sections, 7 providers, 14 settings sections, 8 workspace tabs, 3 images, 50 links)`，exit 0。Supported agents 表含全部 7 个 runtime id：`claude` `codex` `cursor` `opencode` `codebuddy` `dsh` `agy`。`grep -c '2,200 non-merge\|930 changed files\|Claude Code UI' README.md` → 0。`siteboon` 只出现 1 行（`fork of [siteboon/claudecodeui]` 归属句，`scripts/cloudpit-distribution-check.mjs` 的必需形状）；检查器把任何其它行的 siteboon 记为 `"siteboon" outside the fork attribution line`。做了一次真实负控：在临时副本删除 DeepSeek 行并注入旧叙事后，`validateReadme` 返回 forbidden old-narrative、drift-prone commit-count/changed-file-count、`Supported agents is missing runtime id dsh` 等 findings（非空），证明检查非空转。
- **AC2**：readme scope 逐条校验 50 个引用（Markdown + HTML `<a>/<img>/<source>`）；3 张图全部是 `docs/screenshots/{chat-hero,chat-dark,mobile-chat}.png`，`path.posix.normalize` 后都落在 `docs/screenshots/` 且存在、PNG 头可读、非空；`public/screenshots/` 0 命中；`#anchor` 按标题 slug 解析。Hero 为 `<picture>` + `prefers-color-scheme: dark` source（chat-dark）+ 默认 light（chat-hero）+ 独立手机图（mobile-chat）。`node scripts/docs-check.mjs --scope images` exit 0；`--scope screenshots` exit 0（16 条 manifest/文件/读数/画廊）。
- **AC3**：`package.json` description 改为 `Self-hosted web UI for AI coding agents: Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek and Antigravity`；keywords 增加 opencode/codebuddy/deepseek/antigravity/resident sessions/self-hosted，删除 `claude-code-ui`。`index.html` 新增 `<meta name="description">`。`npm pack --dry-run` 输出含 `12.8kB README.md`，exit 0。
- **AC4**：readme scope 从代码实读并逐一比对——`server/shared/types/provider-message.ts` 的 `LLMProvider` union 与 `provider.registry.ts` 的注册键都是 7 个且集合相等，README 表逐 id 出现；`SettingsSidebar.tsx` 的 NAV_ITEMS 14 个，README 句 `Settings has 14 sections:` 与 14 个 label 全中；`WorkspaceTabs.tsx` 的 8 个内置 tab id（chat/quay/architecture/files/git/browser/tasks/shell）各自对应 README 表行。新增/改名 tab 或 provider 会在 readme scope 报 unknown id 或 missing label，因此不是静态快照。
- **AC5**：worktree `git status --porcelain` 仅 `M README.md`、`M index.html`、`M package.json`、`M scripts/docs-check.mjs`、`?? scripts/docs/links.mjs`（本任务文件经 task_write 记录，不在 worktree diff 内）。无其它文件改动。
- **回归读数**：`npm run typecheck`（root + server + scripts）exit 0；`node --test scripts/docs-demo-seed.test.mjs` 6/6 pass；`node scripts/docs-check.mjs --self-test` exit 0。`--scope links` 在 develop 上本就红（`docs/README.md` 指向 docs-check-ci 尚未落地的 `docs/development/docs.md`，另有 dated internal records 的旧链），不在本任务 Touches，未改动。
- **DoD**：表格有 Markdown 分隔行；`<picture>` 与 alt 文本独立可读（hero 两图 + 手机图 alt 都描述页面内容）；每个功能行链接一跳到达对应 user/admin/reference 页；Relationship to upstream 为 4 句、无提交/文件数字。
- **Post-merge（合并 develop 后复验）**：`docs-check --scope readme` 仍 exit 0；anti-drift `ANTI-DRIFT OK: task docs-readme-rebuild — 5 actual file(s), all within declared Touches (6 glob(s))`；`worker-driver --verify-run` → `classification=not-evaluated, reason=no-scoped-command-declared`；`--verify-rerun` → `not-evaluated, reason=verify-state-missing`。registry bare-filename scan `--check` exit 1，报 `known-sample supervisor-bus-identity.sh not found by scan`；在 develop 主 checkout 上同样 exit 1（本仓库不是 quay 的 `plugin/scripts` carrier），属 canary not-applicable，不造 carrier、不改代码。


- **Post-merge 复验（第二轮 worker，merge develop 至 `847554e91` 后）**：`node scripts/docs-check.mjs --scope readme` → `ok (13 sections, 7 providers, 14 settings sections, 8 workspace tabs, 3 images, 50 links)`，exit 0；`--scope images` exit 0（185 个 markdown 文件）；`--scope screenshots` exit 0（16 条）；`--self-test` exit 0（good/links/images 接受，bad-link/bad-image 拒绝）。`quay task check docs-readme-rebuild` → `PASS — all AC and DoD checkboxes checked`。anti-drift：`ANTI-DRIFT OK: task docs-readme-rebuild — 5 actual file(s), all within declared Touches (6 glob(s))`。`quay-rerun-failed.sh` 复跑上一轮 suite 点名的 5 个 real-home fixture 文件（fleet-cli-contracts、voice-realtime-omission-fill-params-source、session-synchronizer-exclusions、session-filter-realdata、session-rename-writeback）在 operator HOME 下 RC=0，逐文件 passed=true —— 上一轮的 suite 红是 0.36.0 provider-HOME 隔离把 `~/.cloudcli`/`~/.quay-fleet`/voice journal 藏起来所致，已按宿主机 `~/.config/quay/suite-home-mode` 为本 worktree 加 `inherit /data/home/yale/work/claudecodeui-worktrees/docs-readme-rebuild` 作用域，develop 基线侧本就 `inherit`，两侧读数口径一致。registry bare-filename scan 在本 worktree 与 develop 主检出上同为 exit 1（`known-sample supervisor-bus-identity.sh not found by scan`）—— 本仓不是 quay 的 `plugin/scripts` carrier，属 canary not-applicable。`--verify-run` → `classification=not-evaluated, reason=no-scoped-command-declared`。
- **Post-merge 复验（第三轮 worker，merge develop 至 `b7da0654e`，merge commit `9c0a49a66`）**：`node scripts/docs-check.mjs --scope readme` → `ok (13 sections, 7 providers, 14 settings sections, 8 workspace tabs, 3 images, 50 links)`，exit 0；`--scope images` / `--scope screenshots` / `--self-test` 均 exit 0。`npm pack --dry-run` 含 `12.8kB README.md`。anti-drift → `ANTI-DRIFT OK: task docs-readme-rebuild — 5 actual file(s), all within declared Touches (6 glob(s))`。`quay task check docs-readme-rebuild` → PASS。registry bare-filename scan 在本 worktree 与 develop 主检出同为 exit 1（`known-sample supervisor-bus-identity.sh not found by scan`）——本仓不是 quay 的 `plugin/scripts` carrier，canary not-applicable，未造 carrier、未改代码。
- **上一轮 exited-not-landed 的真因（单飞槽排队，不是本任务代码）**：fan-in suite 在宿主机上是单飞槽（`suite-slot-lib.sh`，S=1；槽 `.git/full-suite.lock.0`）。上一轮 suite-start 12:41:00 时另两个 in-flight 任务的 suite 轮番持槽，本任务的 `suite_slot_holder` 在 `flock -w 1` 循环里静默排队；suite 日志 `fan-in-suite-docs-readme-rebuild~wk-prod-anchor~1797424859843-b33e7a.log` 为 0 字节即排队等待（不是测试 hung），15 分钟后被 driver 静默看门狗 SIGKILL。本轮退出前复核：槽上只有一个 suite（gap-screenshot，已运行约 3 分钟），排队等待应远低于 15 分钟阈值；本任务 delta 未触及测试基础设施。

## ADR-007

该轴仍暗,理由:本任务只改 README、包元数据（package.json/index.html 非运行时代码）与 scripts/docs 的检查器，未触碰 server/src/shared 的模块、导入边或导出符号，无 L_D/L_G 可测。

## Blocker

**2026-12-16T13:08:55.597Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=validated-candidate-stale: fan-in-ff-merge: suite 证书 — suite_head..tip 恰为本任务的单个 flip-done 提交（身份判定：仅 M tasks/docs-readme-rebuild.md）⇒ 判惰性，⛔ 未调分类器
fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7 observed 7fc94b0d37c39488676a3eca825e571229124f7f. The pre-landing checks verified fdd0b689975b266c38b5d4619eb7c9008a978fcf on base 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7; develop is now 7fc94b0d37c39488676a3eca825e571229124f7f. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate fdd0b689975b266c38b5d4619eb7c9008a978fcf was verified on base 90055b0fae703c400a9c5d5dabd8ee176cc7a9e7; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：cc43959d-74f8-40c8-982b-920cb5cba1d6
