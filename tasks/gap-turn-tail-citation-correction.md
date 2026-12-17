---
id: gap-turn-tail-citation-correction
title: 更正 gap-turn-tail-assistant-timestamp 的 forkAnchorId 覆盖面与 provider 路径引用（纯文档）
status: ready
labels:
  - docs
  - correction
  - transcript
parent: null
children: []
extra:
  schema: execution
---
## Proposal

本任务只做文档更正，不改任何代码、不改目标任务的 AC/DoD 判定。`tasks/gap-turn-tail-assistant-timestamp.md` 的 Proposal（第 24 行）与 Context（第 88 行）存在两处论证事实错误：

1. provider 路径误写为 `server/modules/providers/claude/claude-sessions.provider.ts`；该路径在 git 全历史中不存在（`git log --all -- <该路径>` 为空）。真实路径为 `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts`，行号 698–717 确实对应该文件的锚点搜集调用与盖章点；搜集器本体位于 `server/modules/providers/list/claude/sessions/transcript.ts:582-620`。
2. 覆盖面写反：原文称 `forkAnchorId`「只由 claude provider 在回合完成后盖在一条 assistant 文本上……其它 provider 根本不盖」。实测当前树：claude（`server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`，经 `.../claude/sessions/transcript.ts:582-620`）、codex（`.../list/codex/sessions/codex-sessions.provider.ts:2291-2299`）、agy（`.../list/agy/sessions/agy-sessions.provider.ts:317-320`）、codebuddy（`.../list/codebuddy/sessions/codebuddy-sessions.ts:704-714`）四家 provider 均写 `forkAnchorId`；cursor/dsh/opencode/fake 不写。

实现结论（用位置规则判回合末尾）仍然成立，但否决 `forkAnchorId` 的理由必须改写为四条：① 锚点只落在 assistant 文本行上，而验收 ③a 要求 `tool_use` 行也能当回合末尾，该行没有锚点；② 覆盖面是局部的（cursor/dsh/opencode/fake 完全不盖）；③ 进行中语义各 provider 不一致（claude/agy/codebuddy 传 `running` 扣最后一轮；codex 的 `collectCodexForkAnchorRows` 无 running 抑制）；④ 位置规则与 `src/modules/chat/transcript/ChatMessagesPane.tsx` 的 `inFlightTurnMessages` 使用同一回合边界（下一条不存在，或下一条 `type` 为 `user`/`UNATTENDED_TURN_MESSAGE_TYPE`），对所有 provider 与流式状态都成立。

本更正只为消除永久记录中可被后续设计误用的错误前提，不重判该任务、不改其实现。

## Plan

1. 读 `tasks/gap-turn-tail-assistant-timestamp.md`，定位 Proposal 第 24 行与 Context 第 88 行的 provider 引用。
2. 把两处路径改为 `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`；Context 处同时补上搜集器路径 `server/modules/providers/list/claude/sessions/transcript.ts:582-620`。
3. 把「只由 claude provider 盖、其它 provider 根本不盖」的排他表述改为实测四 provider 列表：claude/codex/agy/codebuddy 盖（各带文件:行号），cursor/dsh/opencode/fake 不盖。
4. 把否决 `forkAnchorId` 的理由改写为 Proposal 中列出的四条。
5. 在文件末尾追加 `## 更正记录` 小节（日期 2026-12-17），写明：原路径错误与真实路径、原覆盖面错误与实测四 provider 读数、四条理由、以及「不影响实现、AC/DoD 与 done 判定」。
6. 复验：`test -f` 新路径通过；旧路径在目标文件中 `grep -c` 为 0；四个 provider 写入点各 `grep` 命中；`git diff --name-only` 只含这两个任务文件；`git diff` 不触及 `## AC` / `## DoD` 区段的文字与勾选。
7. 记录证据（命令 + 输出）并 task_check。全程无代码改动。

## AC

- [x] AC1 路径更正：目标文件不再出现 `server/modules/providers/claude/claude-sessions.provider.ts`（grep -c = 0）；两处引用均为 `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717`；`test -f` 该文件通过。
- [x] AC2 覆盖面更正：目标文件不再含「只由 claude provider……其它 provider 根本不盖」的排他表述；改为四 provider 实测列表，且四个写入点 grep 均命中（claude:711、codex:2293、agy:320、codebuddy:714），cursor/dsh/opencode/fake 目录 grep 零命中。
- [x] AC3 理由四条：目标文件 Proposal 改写后的否决理由包含四个要素——「anchors 只落 assistant 文本行」「覆盖面局部」「进行中语义各 provider 不一致」「同一 inFlightTurnMessages 边界」。
- [x] AC4 更正注记：目标文件末尾存在 `## 更正记录`，含日期 2026-12-17、原错误描述、实测更正、以及不改实现/AC/DoD 的声明。
- [x] AC5 判据不变：`git diff` 显示 `## AC` 与 `## DoD` 区段文字与勾选状态未变（diff 不触及这两段）。
- [x] AC6 范围：`git diff --name-only` 只含 `tasks/gap-turn-tail-assistant-timestamp.md` 与 `tasks/gap-turn-tail-citation-correction.md`；无任何代码文件改动。

## DoD

两处 provider 引用与 `forkAnchorId` 覆盖面表述已按实测更正，四条否决理由与日期为 2026-12-17 的更正记录已落盘；路径与覆盖率读数可用 grep/test -f 复验；目标任务 `gap-turn-tail-assistant-timestamp` 的 AC/DoD 文字与勾选状态、以及其 done 判定均未被修改或放宽；全程无代码改动。

## Touches

- tasks/gap-turn-tail-assistant-timestamp.md
- tasks/gap-turn-tail-citation-correction.md

## Context

- 立案读数（2026-12-17）：`git log --all -- server/modules/providers/claude/claude-sessions.provider.ts` 为空，证明旧路径从未存在；`grep -rn forkAnchorId server/modules/providers/list/` 命中 claude/codex/agy/codebuddy 四个写入点；cursor/dsh/opencode/fake 目录零命中。
- 旁证：`tasks/gap-fork-from-assistant-reply-anchor.md:28` 早已记录 codex 写 `forkAnchorId`；agy 写入点所在文件最后提交 2026-12-16、codebuddy 2026-12-14，均早于目标任务立案（2026-12-17），故该覆盖面错误在立案时已成立。
- 影响面：仅文档。目标任务实现 commit `6b801f961` 已在 develop；本轮复跑 `turnTailTimestamp.test.tsx` 4/4 通过、`architecture-ratchet.test.ts` 9/9 通过，其 done 证据不受本更正影响。

## Evidence

- AC1：`grep -c "server/modules/providers/claude/claude-sessions.provider.ts" tasks/gap-turn-tail-assistant-timestamp.md` → `0`；`grep -c "server/modules/providers/list/claude/sessions/claude-sessions.provider.ts:698-717"` → `3`（Proposal:24、Context:88、更正记录）；`test -f server/modules/providers/list/claude/sessions/claude-sessions.provider.ts` → PASS。另 `git log --all -- server/modules/providers/claude/claude-sessions.provider.ts` 输出为空（旧路径从未存在）。
- AC2：排他短语 `其它 provider 根本不盖` / `只由 claude provider` 在目标文件 grep -c 均为 `0`；源码实读 `message.forkAnchorId` → claude `claude-sessions.provider.ts:711`、codex `codex-sessions.provider.ts:2293`、agy `agy-sessions.provider.ts:320`、codebuddy `codebuddy-sessions.ts:714`；`forkAnchorId` 在 cursor/dsh/opencode/fake 四个 provider 目录各 `0` 命中。
- AC3：目标文件 Proposal（第 24 行）含四要素原文：「anchors 只落 assistant 文本行」「覆盖面局部」「进行中语义各 provider 不一致」「同一 inFlightTurnMessages 边界」。
- AC4：`## 更正记录` 位于目标文件末尾，含「日期：2026-12-17」、两处原错误与实测更正、以及「不影响实现，不重判 AC/DoD，不改变本任务的 done 判定」声明。
- AC5：`git diff` hunk 头仅 `@@ -21,7 +21,7 @@`、`@@ -85,7 +85,7 @@`、`@@ -131,3 +131,13 @@`；diff 无 `- [ ]`/`- [x]` 行，`## AC`（49–61）与 `## DoD`（62–65）区段未触及。
- AC6：`git diff --name-only` → `tasks/gap-turn-tail-assistant-timestamp.md`（本任务记录文件由 task_write 提交）；无任何代码文件改动。
- 预合并：`git -C <worktree> merge --no-edit develop` → `Already up to date.`（develop = 0301deea1）。
- registry-bare-filename-scan：`--check --root <worktree>` → exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`；本仓库无 quay 的 `plugin/scripts/` carrier，canary 样本在 develop 上同样缺失（环境性 not-applicable），不为此在 Touches 之外造 carrier。
- anti-drift：`anti-drift-touches-check.js --task gap-turn-tail-citation-correction --worktree <worktree> --merge-target develop` → `ANTI-DRIFT OK`。

## ADR-007 暗轴记录

该轴仍暗,理由:纯文档更正（两个任务文件的文字与勾选记录），未新增或删除模块依赖边、未改 runtime 调用面，L_D/L_G 无可量化新读数。