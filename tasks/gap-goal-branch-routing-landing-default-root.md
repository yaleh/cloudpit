---
id: gap-goal-branch-routing-landing-default-root
title: AC-472 探针的 git 落地证明不可按文档默认根复现：--require-landed 在 linked goal worktree 下报
  outside the repository
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-472
---
<!-- dedup-ref --> 前序任务 `gap-goal-branch-routing-probe`（done）交付了 `scripts/verify-goal-branch-routing.mjs` 与 `docs/evidence/goal-branch-routing-probe.md`；其 DoD 声称「`--require-landed` 的 git 归属检查通过」，但该腿在真实拓扑里只能靠手工 `--main-root` 指到 goal worktree 才成立，按脚本文档默认根实跑必红。本任务是同一机制（goal branch 路由探针）上未被前序任务覆盖的 landing 归属证明腿，不与其重复。

## Proposal

文件级判据当前为真：2026-11-29 在 `/data/home/yale/work/claudecodeui-worktrees/goal-GOAL-057`（HEAD `3d6b6714b`）实跑 AC-472 的 criterion 退出 0，gate 记录 `15:28:13Z` verdict=pass。问题在 AC-472 expect 的另一条腿——「用 git 证明证据提交是 `goal/GOAL-057` 的祖先且不是 develop 的祖先」。按脚本自身文档的默认根（`--main-root` = `git worktree list --porcelain` 第一项 = 主检出）实跑失败：

```
$ cd /data/home/yale/work/claudecodeui-worktrees/goal-GOAL-057
$ node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --require-landed --json
"ok": false,
"reasons": ["landing: evidence /data/home/yale/work/claudecodeui-worktrees/goal-GOAL-057/docs/evidence/goal-branch-routing-probe.md is outside the repository /data/home/yale/work/claudecodeui"]
```

根因在 `readLanding`：它把 `mainRoot`（主检出）同时当作证据仓根，`path.relative(mainRoot, evidence)` 得到 `../claudecodeui-worktrees/goal-GOAL-057/docs/evidence/...`，以 `..` 开头即报 outside the repository 并退出 1。真实拓扑里证据总位于 linked goal worktree，因此这条 git 证明腿无法用文档化默认调用复现。前序任务的 landing 测试只建单仓 fixture（`.quay/` 与 `docs/evidence/` 同根），从未覆盖 linked-worktree；任务 AC2 的实跑也没有带 `--require-landed`。手工 `--main-root /data/home/yale/work/claudecodeui-worktrees/goal-GOAL-057` 时该腿通过（证据提交 `a80bc2be`，onGoal=true、onDevelop=false），说明缺的是默认根解析与覆盖，不是根本不可证明。

本任务不是重建证据文件（文件已存在且文件级判据为绿），而是让 AC-472 expect 的 git 证明腿在真实拓扑下由文档默认调用复现、并把落地 commit 与两条祖先读数写进分支上的证据文件。

## Plan

1. `readLanding` 改为从证据文件所在目录求其 git 仓根（`git -C <dirname(evidence)> rev-parse --show-toplevel`），在该仓根下用仓内相对路径做 `git log -1 -- <rel>` 与两次 `git merge-base --is-ancestor`（linked worktree 与主检出共享对象库与 refs，`goal/GOAL-057`、`develop` 均可解析）。worker-round 仍从 `--main-root`（主检出）读取，保持「路由意图」与「落地归属」两个独立观测。证据确不在任何 git 仓内时仍 fail-closed 具名红。
2. 扩展 `scripts/verify-goal-branch-routing.test.mjs`：新增 linked-worktree 用例——建基础仓，`git worktree add` 出 goal worktree，在 worktree 内提交证据文件，worker-round 放在主根；不传 `--main-root` 覆盖（只传 `--evidence` 指向 linked worktree）时退出 0；再造「证据提交可被 develop 到达」负控，退出 1 且 reason 指明祖先违规。旧实现须在该新用例上红。
3. 更新 `docs/evidence/goal-branch-routing-probe.md`：保留唯一一行 `- mergeTarget=goal/GOAL-057`（AC-472 判据），追加 `landingCommit=<full sha>`、`landingOnGoal=true`、`landingOnDevelop=false`、`verifiedAt=<ts>`、`verifiedBy=<invocation>`；把滞后的 `workerRound=85` 更新为实测最新轮次。
4. 改动只限下方 Touches；不改产品代码，不改 AC/GOAL 记录。Touches 的三个实现文件由前序任务在 `goal/GOAL-057` 上创建、相对 promotion 检查所用的 develop 主检出尚不存在，故按 `(new)` 标注以通过 `touchesResolve`；执行 worktree 基于 goal 分支，实际是对已存在文件的修改（anti-drift 按路径 glob 判定，不受该标注影响）。

## AC

- [x] AC1 `node --test scripts/verify-goal-branch-routing.test.mjs` 退出 0，tests>0、fail=0；含新增 linked-worktree 默认根正臂与「证据提交可被 develop 到达」负臂；并把新用例跑在改动前 `readLanding` 上的失败输出记入任务记录（旧脚本可用 `git show <goal-branch>:scripts/verify-goal-branch-routing.mjs` 取到）。
- [x] AC2 在基于 `goal/GOAL-057` 的任务 worktree（linked worktree；主检出 `/data/home/yale/work/claudecodeui`）执行文档默认调用 `node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --require-landed --json`（不传 `--main-root`/`--evidence`），退出 0，输出 `ok=true`、`landing.commit` 非空、`landing.onGoal=true`、`landing.onDevelop=false`、`reasons=[]`。
- [x] AC3 `docs/evidence/goal-branch-routing-probe.md` 恰有一行匹配 `^- mergeTarget=goal\/GOAL-057$`，且含 `landingCommit=`、`landingOnGoal=true`、`landingOnDevelop=false`、`verifiedAt=`；AC-472 criterion 原命令在该 worktree 退出 0。
- [x] AC4 `npm run typecheck` 与 `npm run lint` 退出 0（脚本受 `scripts/tsconfig.json` strict + checkJs 约束）。
- [x] AC5 用 git 独立复查：`git -C <worktree> merge-base --is-ancestor <landingCommit> goal/GOAL-057` 成功、对 `develop` 失败；两条命令与退出码写进任务记录。

## DoD

- AC-472 expect 的两条独立观测与 git 落地归属，在真实 linked goal worktree 拓扑下由文档默认调用一次产出，并把 commit、onGoal、onDevelop 写入分支上的证据文件；AC-472 的文件级判据保持退出 0。
- 真实落地在 `goal/GOAL-057`（不是 develop）；无产品代码改动；typecheck/lint 全绿；负控（证据提交在 develop 上）仍红。
- 若 linked worktree 的 refs 解析与主检出不共享（实测不成立），不得放宽检查：park needs-human 并写清观测到的命令与输出，不把「无法证明」改写成通过。

## 验证记录

实跑于 worktree `/data/home/yale/work/claudecodeui-worktrees/gap-goal-branch-routing-landing-default-root`（基于 `goal/GOAL-057` 3d6b6714b，已 merge develop）。落地提交 `a80bc2bea28d7ea157f43f3e33d3ed3d7f6c8cb2`（`probe: verify goal-branch routing for goal_ac tasks`）。

- **AC1**（red-first）：把旧 `goal/GOAL-057` 版脚本（`git show goal/GOAL-057:scripts/verify-goal-branch-routing.mjs`）配新测试跑 → `tests 10 / pass 8 / fail 2`，两条新用例红，正臂 reason 为 `landing: evidence … is outside the repository /data/home/yale/work/claudecodeui`。修复后 `node --test scripts/verify-goal-branch-routing.test.mjs` 退出 0，`tests 10 / pass 10 / fail 0`。
- **AC2**：`cd <worktree> && node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --require-landed --json` 退出 0，`ok=true`、`landing.commit=a80bc2bea28d7ea157f43f3e33d3ed3d7f6c8cb2`、`onGoal=true`、`onDevelop=false`、`reasons=[]`、`landing.evidencePath=docs/evidence/goal-branch-routing-probe.md`（仓内相对，非 `..` 前缀）；提交后再跑仍绿。
- **AC3**：`grep -cE '^- mergeTarget=goal/GOAL-057$'` = 1；含 `landingCommit=`、`landingOnGoal=true`、`landingOnDevelop=false`、`verifiedAt=`；AC-472 文件级 criterion 保持退出 0。
- **AC4**：`npm run typecheck` 退出 0；`npm run lint` 退出 0（仅既有 warning）。
- **AC5**：`git -C <worktree> merge-base --is-ancestor a80bc2bea28d7ea157f43f3e33d3ed3d7f6c8cb2 goal/GOAL-057` → exit 0；对 `develop` → exit 1。

## Touches

- scripts/verify-goal-branch-routing.mjs (new)
- scripts/verify-goal-branch-routing.test.mjs (new)
- docs/evidence/goal-branch-routing-probe.md (new)
- tasks/gap-goal-branch-routing-landing-default-root.md

## ADR-007 暗轴记录

该轴仍暗，理由：只改 scripts 探针与 docs 证据，不触碰 src/server/shared 模块图，无 L_G/L_D 读数。