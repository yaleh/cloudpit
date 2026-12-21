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

- [ ] AC1 `node --test scripts/release/tests/capture-screenshots-pinned.test.mjs` 退出 0，覆盖 worktree 创建于固定 SHA、HEAD 断言通过、清理后 worktree 不存在。
- [ ] AC2 负控：`--candidate` 与 worktree HEAD 不同时脚本/测试非零并打印两侧 SHA。
- [ ] AC3 脚本在真实（或临时）仓库上跑通 create→symlink→capture 桩→回拷→cleanup 全链，退出 0；失败路径也清理临时 worktree（测试断言）。
- [ ] AC4 两处文档含 pinned 流程与暂停 driver 替代；`npm run typecheck`（scripts tsconfig）退出 0。

## DoD

真实跑一次固定 SHA 采集（可用仓库真实 SHA）：worktree 在干净路径、candidate==HEAD 断言通过、docs/screenshots + manifest 回拷、worktree 已清理；不匹配负控真实非零。读数（SHA、路径、清理结果）写入 Evidence。

## Touches

- tasks/gap-release-capture-pinned-worktree.md
- scripts/release/capture-screenshots-pinned.mjs (new)
- scripts/release/tests/capture-screenshots-pinned.test.mjs (new)
- docs/user/screenshots.md
- docs/development/docs.md
