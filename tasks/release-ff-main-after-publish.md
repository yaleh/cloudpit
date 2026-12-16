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

- [ ] AC1：`.github/workflows/release.yml` 在 `Release` 后包含 ff main 步骤；YAML 可解析。
- [ ] AC2：dry-run 正臂：`git rev-parse main` 等于 `git rev-parse <tag>`；记录命令与输出。
- [ ] AC3：dry-run 负臂：main 含 tag 之外提交时 `git merge --ff-only` 非 0，且未执行 push；记录 stderr。
- [ ] AC4：工作流无 `--force` / `push -f` / `+refs/...`；`set -euo pipefail`；失败不吞。
- [ ] AC5：`docs/operations/releasing.md` 写明策略与失败处置；`CONTRIBUTING.md` 或 release notes 链接它。
- [ ] AC6：`git diff --name-only` 只列本任务 Touches；不修改产品代码。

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
