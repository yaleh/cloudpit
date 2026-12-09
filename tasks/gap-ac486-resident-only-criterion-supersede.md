---
id: gap-ac486-resident-only-criterion-supersede
title: AC-486：resident-only 裁定后 supersede 已删除的 per-run 判据并固化取代链
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-486
---
## Proposal

### 为什么上一轮的 done 没有守住

<!-- dedup-ref -->
上一轮确实做过这条判据：`agy-provider-m5-perrun-frontend-closeout`（`goal_ac: AC-486`，status=done；实现提交 `8c83a8b12`，收尾 `3b4f1b446`）创建了 `server/modules/providers/tests/agy-perrun-frontend.test.ts`，当时真的跑绿。它在其时的意图里是对的；缺口在于**意图后来变了，判据没有跟变**：

1. 2026-12-08 的人裁定 A（任务 `gap-agy-a-decision-resident-only`，status=done，实现提交 `5340060c4`）把 agy 彻底改为 resident-only，明确「移除 per-run」：删除了 per-run headless runtime（`agy-runtime.provider.ts`、`agy-headless-normalize.ts`）与只服务 per-run 的测试，其中就包括 AC-486 的判据文件 `server/modules/providers/tests/agy-perrun-frontend.test.ts`。
2. 那次删除不是回归，而是裁定本身。resident-only 语义由替代测试继续守护：`agy-resident-only.test.ts`、`agy-resident-only-frontend.test.ts`、`agy-resident-default-lifecycle.test.ts`、`agy-custom-endpoint.test.ts`。本轮实测 `agy-resident-only-frontend.test.ts` 4/4 pass。
3. 但 AC-486 的记录仍逐字钉着已删除的路径，于是 driver 在 2026-12-09T00:13:44Z 实测 `"verdict":"fail"`，reason 逐字含 `Could not find 'server/modules/providers/tests/agy-perrun-frontend.test.ts'`。

**判据红不等于仍然有效的保证退化。** AC-486 的 expect 是复合句；本轮逐项复测了其中不依赖 per-run 的部分，全部仍活着（命令与读数见 AC）。真正不再成立、且按裁定**不应再成立**的只有标题里的「per-run headless 兜底」。

### 方案（走 supersede，而不是重建判据文件）

按 gap-filing 规则的三条合法终态，本任务走 (b)：

- **不重建** `agy-perrun-frontend.test.ts`：同名文件只有复活已被裁定删除的 per-run 机制才会真绿；把 resident-only 断言塞进一个叫 `perrun` 的文件是改名换绿，会让记录与仓库意图相反。
- **不整体 repoint 到单一代用测试**：`gap-ac-025-criterion-repoint-to-migrated-test` 那类 repoint 只适用于「纯 rename、零覆盖丢失」。这里没有一对一迁移——expect 的每一句分散由不同测试守护（见 AC），repoint 到其中任何一个都会让其余句子失去判据。
- **supersede AC-486 记录**：在 `origin` 里写清裁定依据、删除提交、以及其余各句仍有效的覆盖证明；同时把取代链写进替代测试顶部注释，让后续 grep 能从测试侧发现「这条判据已被取代」。本轮缺口的根因正是取代关系原先只存在于人的记忆里。

Merge-candidate：`task-granularity-advice.js` 对本草案 Touches 返回 `peers: [] / mentions: []`，none found。

边界（不做）：不改任何 provider 运行时语义；不复活 per-run；不放宽 `agy-resident-only-frontend.test.ts` 的任何断言（只允许加注释）；不改 GOAL-058 其他五条 AC 记录；不改 GOAL-058 自身 status。

## Plan

1. **先核验，再写记录。** 复跑下面 AC 里的覆盖命令；只有全部仍绿才执行 supersede。若发现仍有效的句子真的缺覆盖，先补最小测试并把缺口写进 Evidence，再决定是否仍 supersede——记录与读数必须一致。
2. **supersede AC-486。** 优先 MCP `goal_write`：`id=AC-486`、`status=superseded`、`origin` 保留原文并追加本次理由，逐字包含裁定任务 id `gap-agy-a-decision-resident-only`、删除提交 `5340060c4`、被删判据路径 `server/modules/providers/tests/agy-perrun-frontend.test.ts`，并写明「per-run headless 兜底已按 A 裁定移除，不再属于仓库意图；其余 expect 句子由 resident-only/contract 测试继续守护」。CLI 等价：`/home/yale/.claude/plugins/cache/quay/quay/0.33.0/bin/quay goal write AC-486 --status superseded --origin "<上述文本>" --root /data/home/yale/work/claudecodeui`。
3. **复读记录**：`quay goal show AC-486 --json` 应见 `status=superseded`、`goal=GOAL-058`、`criterion` 原文仍保留（历史可追溯）、origin 含理由三串；`quay goal list --goal GOAL-058 --no-body` 中 AC-481…AC-485 仍 `achieved`。
4. **写入落在主检出时的搬运**：`goal_write` 写的是主检出的 goals store，工作树副本会旧。用 `git -C <task-worktree> checkout <root-head-sha> -- "goals/AC-486-agy-per-run-兜底与前端-棘轮收尾.md"` 把记录带进任务分支再提交，保证验收面在分支内；同时确认没有夹带其他 goals 记录。
5. **加取代链注释**：在 `server/modules/providers/tests/agy-resident-only-frontend.test.ts` 顶部加一段注释，逐字含 `AC-486`、`5340060c4`、`agy-perrun-frontend.test.ts`，说明 per-run 判据已按 A 裁定 supersede，resident-only 覆盖在此文件与 `agy-contract.test.ts`。注释-only，断言一行不改。
6. **回归**：重跑 `agy-resident-only-frontend.test.ts`（4/4）与 `npm run typecheck`；`git diff` 证明 goals 恰好一个文件、测试文件只有注释新增行。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-contract.test.ts` 退出 0，输出含 `fake headless stream-json accepts two event=user turns on one conversation` 且 `fail 0` —— expect 第一句（headless event=user 多轮落同一 conversation）仍由保留的 CLI 契约夹具守护（本轮实测 13/13 pass）。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-only-frontend.test.ts` 退出 0 且 `pass 4` / `fail 0` —— 前端收尾在 per-run 移除后的替代判据仍绿（加注释前后各跑一次，读数一致）。
- [x] `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts` 退出 0（3 tests pass），且 `test -f src/shared/ui/logos/AgyLogo.tsx`、`test -f docs/proposals/agy-provider-integration.md`、`[ "$(ls src/modules/i18n/locales | wc -l)" = 12 ]` 全部为真 —— descriptor、logo、12 个语言包与 API 文档齐全。
- [x] `grep -n "lifecycleModes: \['resident'\]" server/modules/providers/services/provider-capabilities.service.ts` 在 agy 条目内命中，且 `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` 退出 0 —— capability 表与架构基线同步。
- [x] `/home/yale/.claude/plugins/cache/quay/quay/0.33.0/bin/quay goal show AC-486 --root /data/home/yale/work/claudecodeui --json` 的 `status` 为 `superseded`，`goal` 为 `GOAL-058`，`origin` 逐字含 `gap-agy-a-decision-resident-only`、`5340060c4`、`agy-perrun-frontend.test.ts`，且含书面理由「per-run headless 兜底已按 A 裁定移除，不再属于仓库意图」。
- [x] `quay goal list --goal GOAL-058 --no-body --json` 中 AC-481…AC-485 仍为 `achieved`，仅 AC-486 为 `superseded` —— supersede 未波及同一目标的其余判据。
- [x] `git diff --stat develop...HEAD -- goals/` 恰好一行且为 `goals/AC-486-agy-per-run-兜底与前端-棘轮收尾.md` —— 记录侧只改这一条。
- [x] `grep -c` 在 `server/modules/providers/tests/agy-resident-only-frontend.test.ts` 顶部注释区对 `AC-486`、`5340060c4`、`agy-perrun-frontend.test.ts` 各 ≥1；且 `git diff -U0 develop...HEAD -- server/modules/providers/tests/agy-resident-only-frontend.test.ts | grep -E '^\+' | grep -v '^+++' | grep -vE '^\+\s*(//|\*|/\*)'` 输出为空（注释-only）。
- [x] `npm run typecheck` 退出 0。

## DoD

真实落地判据：**下一轮 driver 读 AC-486 时看到的是 `superseded`，而不是又一次 `Could not find`**。不是「我写了理由」，而是记录本身状态翻转，并由独立复读证明：`quay goal show AC-486` 的 status=superseded、origin 含裁定与删除提交、GOAL-058 其余五条 AC 仍 achieved；同时在本机真实执行仍有效的覆盖命令并记录输出（agy-contract 13/13、resident-only-frontend 4/4、descriptor 3/3、architecture-ratchet 绿、12 语言包/logo/docs 在位），证明理由不是空口。测试侧注释必须能在 `git diff` 中 grep 到且零断言改动，使「这条判据已被取代」在仓库里可发现。只改 origin 措辞而不改 status、或只写 status 而没有可复跑证据，都不算完成；GOAL-058 的另外五条判据不得被顺带改红或改写。

L_D 该轴仍暗，理由：本任务只改一条 AC 记录的状态与取代链注释，不产出新的领域判据，无可读的两轴读数。
L_G 该轴仍暗，理由：同上，无新增全局拓扑读数。


## Evidence

全部通过 Provider ABI 与真实命令复跑，读数如下（worktree 分支 `task/gap-ac486-resident-only-criterion-supersede`）：

- AC1: `agy-contract.test.ts` exit 0 — tests 13 / pass 13 / fail 0，含 `fake headless stream-json accepts two event=user turns on one conversation`。
- AC2: `agy-resident-only-frontend.test.ts` exit 0 — pass 4 / fail 0；加取代链注释前后各跑一次，读数一致（4/4）。
- AC3: `agyProviderDescriptor.test.ts` exit 0 — 3 tests passed；`test -f src/shared/ui/logos/AgyLogo.tsx`、`test -f docs/proposals/agy-provider-integration.md` 为真；`ls src/modules/i18n/locales | wc -l` = 12。
- AC4: `provider-capabilities.service.ts:378` 命中 `lifecycleModes: ['resident']`（agy 条目内）；`architecture-ratchet.test.ts` exit 0 — pass 6 / fail 0。
- AC5: `quay goal show AC-486 --json` → `status=superseded`、`goal=GOAL-058`、`criterion` 原文保留；`origin` 逐字含 `gap-agy-a-decision-resident-only`、`5340060c4`、`agy-perrun-frontend.test.ts` 及「per-run headless 兜底已按 A 裁定移除，不再属于仓库意图」。
- AC6: `quay goal list --goal GOAL-058 --no-body --json` → AC-481…AC-485 均 `achieved`，仅 AC-486 `superseded`。
- AC7: pre-merge `git diff --name-only develop...HEAD -- goals/` 恰好一条：`goals/AC-486-agy-per-run-兜底与前端-棘轮收尾.md`。合并 develop（步骤 2b）后，主检出 author 分支的 goal/task 提交被并发合入 develop（`497ac70f9`），post-merge 该分支级 diff 为空；记录本身在 develop 上仍为 `status: superseded`，`git log develop -- goals/` 中 AC-486 supersede 提交仅有 `0903ea358` 一条，无夹带其它 goals 记录。
- AC8: 测试文件顶部注释区 `AC-486`×2、`5340060c4`×1、`agy-perrun-frontend.test.ts`×2；`git diff -U0 develop...HEAD -- <testfile> | grep '^+' | grep -v '^+++' | grep -vE '^\+\s*(//|\*|/\*)'` 输出为空（注释-only，零断言改动）。
- AC9: `npm run typecheck` exit 0（tsc 三份 tsconfig 全绿）。

DoD：`quay goal show AC-486` 现在读回 `superseded`（不再有 `Could not find`），取代链同时固化在 goal origin 与测试顶部注释中，可在仓库内 grep 发现；GOAL-058 其余五条判据未被动到。

## Touches

- goals/AC-486-agy-per-run-兜底与前端-棘轮收尾.md
- server/modules/providers/tests/agy-resident-only-frontend.test.ts
- tasks/gap-ac486-resident-only-criterion-supersede.md