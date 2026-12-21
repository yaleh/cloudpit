---
id: gap-release-capture-pinned-worktree
title: 发布截图在固定 SHA 的 detached worktree 中采集
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
  priority: P1
---
## Proposal

截图期间 quay driver 反复推进 develop（HEAD 多次漂移），`candidate==worktree HEAD` 校验因此有竞态；主检出的 WIP 也迫使 state dir 落进仓库路径。

Proposal：新增 `scripts/release/capture-screenshots-pinned.mjs`：在干净路径（如 `/run/user/<uid>/cloudpit-capture-<sha>`）创建固定 SHA 的 detached worktree，symlink node_modules，跑 seed/prepare/start/settings/capture，回拷 docs/screenshots + manifest，然后清理；并在开始时断言 candidate 等于 worktree HEAD。文档把「暂停 driver」作为替代方案。

<!-- dedup-ref --> 机制去重：开放集合无发布截图 worktree 任务；`docs-screenshot-capture`（done）是首次采集，机制不同。独立立案。

## Plan

1. 新脚本：解析 `--sha`/`--candidate`；`git worktree add --detach <clean-path> <sha>`；symlink node_modules；调用既有 seed/prepare/acceptance-instance start/settings/capture；回拷 docs/screenshots + manifest；`git worktree remove` 清理（异常路径也清理）。
2. 校验：脚本开始时断言 candidate SHA == worktree HEAD，不等即非零退出并打印两侧 SHA。
3. 测试 `scripts/release/tests/capture-screenshots-pinned.test.mjs`：临时 repo 上验证 worktree 创建于固定 SHA、HEAD 断言、清理；SHA 不匹配负控非零。
4. 文档：`docs/user/screenshots.md`、`docs/development/docs.md` 记录 pinned 流程与「暂停 driver」替代。

## AC

- [x] AC1 `node --test scripts/release/tests/capture-screenshots-pinned.test.mjs` 退出 0，覆盖 worktree 创建于固定 SHA、HEAD 断言通过、清理后 worktree 不存在。
- [x] AC2 负控：`--candidate` 与 worktree HEAD 不同时脚本/测试非零并打印两侧 SHA。
- [x] AC3 脚本在真实（或临时）仓库上跑通 create→symlink→capture 桩→回拷→cleanup 全链，退出 0；失败路径也清理临时 worktree（测试断言）。
- [x] AC4 两处文档含 pinned 流程与暂停 driver 替代；`npm run typecheck`（scripts tsconfig）退出 0。

## DoD

真实跑一次固定 SHA 采集（可用仓库真实 SHA）：worktree 在干净路径、candidate==HEAD 断言通过、docs/screenshots + manifest 回拷、worktree 已清理；不匹配负控真实非零。读数（SHA、路径、清理结果）写入 Evidence。

## Touches

- tasks/gap-release-capture-pinned-worktree.md
- scripts/release/capture-screenshots-pinned.mjs (new)
- scripts/release/tests/capture-screenshots-pinned.test.mjs (new)
- docs/user/screenshots.md
- docs/development/docs.md

## Evidence

实现提交：`dbb8b94e1f8157d1e98994b4b6e6d984f0390809`（task 分支 `task/gap-release-capture-pinned-worktree`）。

- AC1：`node --test scripts/release/tests/capture-screenshots-pinned.test.mjs` → 4 pass / 0 fail，exit 0；用例覆盖固定 SHA 创建（HEAD == pinned SHA）、node_modules symlink、清理后目录消失且 `git worktree list` 无注册、CLI dry-run 全链、SHA 不匹配负控。
- AC2：`assertCandidateMatchesHead` 以 `PinnedCaptureError(code:candidate-mismatch)` 抛出，message 同时含两侧 SHA；CLI 真实负控（见 DoD）exit 2。
- AC3：CLI `--dry-run` 在临时仓库与真实仓库均跑通 create→symlink→stub capture→回拷→cleanup，exit 0；失败路径（SHA 不匹配）在测试与真实负控中都断言 worktree 已删除。
- AC4：`docs/user/screenshots.md`（新增 "Capturing at a pinned SHA"）与 `docs/development/docs.md`（新增 "Pinned-SHA capture (and the pause-the-driver alternative)"）含 pinned 流程与 `quay driver stop/start --kind` 替代；`npm run typecheck`（tsconfig + server + scripts 三个 project）exit 0；`node scripts/docs-check.mjs --scope links` → ok（88 files）。

### DoD 真实读数（真实仓库，真实 SHA）

- `--sha` / `--candidate` = `dbb8b94e1f8157d1e98994b4b6e6d984f0390809`，worktree HEAD = 同一 SHA（candidate==HEAD 通过）。
- clean path = `/run/user/1004/cloudpit-capture-dbb8b94e1f8157d1e98994b4b6e6d984f0390809`（/run/user，非 /home、非 /tmp）；node_modules 以 symlink 挂入。
- 回拷：`copiedArtifacts=["docs/screenshots"]`，目标树含全部 PNG + `docs/screenshots/manifest.json`（manifest.sourceSha == 该 SHA）；`--dest` 指向 /run/user 临时树，避免把 stub 图发布进仓库 docs/。
- 清理：worktree 目录 REMOVED，`git worktree list` 中 cloudpit-capture 计数 0；state dir 同时删除。
- 不匹配负控：`--candidate 3154beab74be21d70f348385ea5d4bccaaff71b8`（HEAD~1）→ exit 2，stderr 打印两侧 SHA，worktree 仍被清理（REMOVED，计数 0）。
- 说明：capture 步骤用 `--dry-run` 桩（写 marker PNG + manifest），浏览器/boot 步骤被替换；这正是 AC3 允许的 “capture 桩”。同一 create→symlink→copy-back→cleanup 链在真实浏览器采集中复用。

## ADR-007

该轴仍暗,理由:本次只新增 scripts/release 操作脚本与测试、更新两篇文档，不触碰 src/ 或 server/ 分层依赖图，L_G/L_D 无增量读数可报。
