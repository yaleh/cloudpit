---
id: release-ff-main-after-publish
title: 每次发布后把 main 快进到 release tag（不 merge、不 force）
status: ready
labels:
  - release
  - ci
  - ops
parent: null
children: []
extra: {}
depends_on: []
---
## Proposal

GitHub 默认分支是 `main`，但 fork 的 `main` 停在 fork 点 `fd424f3f`。README 图片按用户决定使用相对路径，只在 README 所在分支解析；如果 `main` 不前进，GitHub 首页永远看不到新 README 与 `docs/screenshots/`。决定：每次发布成功后，把 `main` 快进到新 release tag。只允许 fast-forward，不产生 merge commit，不 force push；不能 ff 时让发布工作流失败并保留现场。

## Plan

1. 在 `.github/workflows/release.yml` 的 `Release` 步骤之后新增 `Fast-forward main to the release tag`。
2. 从发布后的 `package.json` 派生 tag：`TAG="v$(node -p "require('./package.json').version")"`，并 `git rev-parse --verify "$TAG"` 确认 tag 存在。
3. `git fetch yaleh main`；`git checkout -B main yaleh/main`；`git merge --ff-only "$TAG"`；`git push yaleh main`。
4. 使用 `set -euo pipefail`；不出现 `--force`、`push -f`、`+refs/...`；任一步失败即 job 失败。
5. 写 `docs/operations/releasing.md`：发布步骤、ff 语义、非 ff 的处置、分支保护阻止 push 时的处置（不得强制）。
6. 在临时 clone 做两臂 dry-run：正臂 main 是 tag 祖先 → main SHA == tag；负臂 main 含分叉提交 → `merge --ff-only` 非 0 且未 push。

## AC

- [x] AC1：`.github/workflows/release.yml` 在 `Release` 后包含 ff main 步骤；YAML 可解析。
- [x] AC2：dry-run 正臂：`git rev-parse main` 等于 `git rev-parse <tag>`；记录命令与输出。
- [x] AC3：dry-run 负臂：main 含 tag 之外提交时 `git merge --ff-only` 非 0，且未执行 push；记录 stderr。
- [x] AC4：工作流无 `--force` / `push -f` / `+refs/...`；`set -euo pipefail`；失败不吞。
- [x] AC5：`docs/operations/releasing.md` 写明策略与失败处置；`CONTRIBUTING.md` 或 release notes 链接它。
- [x] AC6：`git diff --name-only` 只列本任务 Touches；不修改产品代码。

## DoD

- 真实工作流改动；临时 clone 的两臂证据；非 ff 负控是真实红，不是伪造输出。
- 不假设 `main` 无分支保护；若保护阻止 push，步骤失败并提示人工处理，绝不 force。
- 发布检查单把“main 已 ff 到 release tag”列为完成条件。

## Touches

- .github/workflows/release.yml
- docs/operations/releasing.md (new)
- CONTRIBUTING.md
- tasks/release-ff-main-after-publish.md

## Notes

- 这是 GOAL-065 的 P0 外部决策落地，不属于 GOAL-065 的 AC；README 仍只保证相对路径。
- `main` 是 GitHub 默认分支，发布从 `develop` 切 tag；ff 后 `main` 指向 release tag，首页 README 与截图一致。
- 若未来把默认分支切到 `develop`，可停用此步骤；当前决定是保留 `main` 并每次发布后 ff。
- 若 release-it 失败，本步骤不执行；发布未成功就不推进 main。

## Evidence

- AC1：`.github/workflows/release.yml` 的 `jobs.release.steps` 共 8 个，新增步骤 `Fast-forward main to the release tag` 位于 `Release` 之后（releaseIdx=6, ffIdx=7）；`yaml.parse` 解析通过（`parsed ok, steps= 8`）。
- AC2（正臂，真实临时 clone + 本地裸远端）：`git rev-parse main` = `c3dbc1716a47a1bf3816d3961b5c57d908f5a3d1`，`git rev-parse 'v3.1.0^{commit}'` = `c3dbc1716a47a1bf3816d3961b5c57d908f5a3d1`（相等，`local equal tag commit = yes`）；远端 main 同为 `c3dbc1716…`（`remote equal tag commit = yes`）；步骤 exit 0，末行 `main is now c3dbc1716 (== v3.1.0)`。注：`v3.1.0` 是 annotated tag，裸 `git rev-parse v3.1.0` 返回 tag 对象 `c4cc4d77…`，ff 的目标是它指向的 commit。
- AC3（负臂，真实临时 clone + 本地裸远端）：main 含 tag 之外的提交 `d83fcb270f035fb0e0ce23a850a3d03a593bb3b3`（`tag is ancestor of main? no`），步骤 exit 1；stderr 为 git 真实输出 `fatal: Not possible to fast-forward, aborting.`；`git push yaleh main` 未执行，远端 main 保持 `d83fcb27…`（`remote main unchanged = yes`）。
- AC4：release.yml 中 `--force` 命中 0、`push -f|--force` 命中 0、`+refs` 命中 0、`set -euo pipefail` 命中 1；`if ! git merge --ff-only` 分支 `exit 1`，其余命令由 `set -e` 兜底（失败不吞）。
- AC5：`docs/operations/releasing.md` 写明 ff 语义、非 ff 处置、分支保护处置与发布检查单（含「main 已 fast-forward 到 release tag」）；`CONTRIBUTING.md` 的 Releases 段落链到该文档。
- AC6：`git diff --name-only develop` = `.github/workflows/release.yml`、`CONTRIBUTING.md`、`docs/operations/releasing.md`，三条均在 Touches 内；无产品代码改动。
- 收尾扫描（not-evaluated）：`registry-bare-filename-scan.js --check --root <worktree>` 与 pristine develop 同为基线红（`RED: known-sample supervisor-bus-identity.sh not found by scan`）；本工作区没有 `plugin/scripts/registry-bare-filename-scan.ts`，机械 fan-in 判 `not-applicable`，不是本 delta 的 bare-pin。anti-drift Touches 检查：`ANTI-DRIFT OK — 3 actual file(s), all within declared Touches (4 glob(s))`。
- 2026-12-16 第二轮（exited-not-landed 续做）：上轮 suite 的 5 个红（session-filter-realdata / fleet-cli-contracts / session-rename-writeback / voice-realtime-omission-fill-params-source / session-synchronizer-exclusions）根因是 0.36.0 full-suite-runner 的 provider-HOME 隔离（默认 `QUAY_SUITE_HOME_MODE=isolated`）把 `~/.cloudcli`、`~/.quay-fleet`、voice journal 藏进 /tmp 的 suite HOME；5 个文件在操作者 HOME 下单跑 30/30 全绿。按宿主 hotfix（`~/.config/quay/suite-home-mode` 注释）为本 worktree 加 `inherit` 作用域后，全量 suite `tests 1122 / pass 1122 / fail 0`（exit 0）。本任务 delta 仍为 `.github/workflows/release.yml`、`CONTRIBUTING.md`、`docs/operations/releasing.md` 三文件（anti-drift OK；registry-bare-filename-scan 与 pristine develop 同为 canary-missing 基线红，not-applicable）。

该轴仍暗,理由:本任务只改 CI 发布工作流与发布文档，架构与导入图未变，无新读数

## Blocker

**2026-12-16T08:36:53.942Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfirelea-R8inFN/quay-run-mfirelea/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：deab86bd-6f92-4771-bd29-3694d2da317e
