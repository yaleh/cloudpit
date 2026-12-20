---
id: gap-goal-062-retire-old-acp-session-fork-dead-code-ac
title: GOAL-062 范围第 6 条末项「清理旧 ACP session/fork 死代码」无在域 AC 覆盖：提议新增 AC-508（旧 ACP
  fork 死代码退役门），交人裁定
status: superseded
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

选型 **(a)：为 GOAL-062 新增一条在域 AC（建议编号 **AC-508**）——「旧 ACP session/fork 死代码退役门」**：产品 fork 路径不再引用 native ACP `session/fork`，旧 `agy-edit-fork.service.ts` / `AgyAcpClient.forkSession` 被移除或明确标为 experiment-only 且不被产品模块导入；同一测试以 fake ACP 证明产品 fork 全程 `session/fork` 帧数为 0。本任务只提议；⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态；AC 编号、入册与退出条件文本改动由人/被授权的 goal 写入路径裁定。

### 未被覆盖的部分（逐字引用）

GOAL-062 `## 范围` 第 6 条，逐字为：

> - 真实 1.5.30 subagent/checkpoint 验收；capability 在全部通过后翻 true；更新过时注释/descriptor/能力测试；清理旧 ACP session/fork 死代码。

对应的退出条件条目（AC-507），逐字为：

> - AC-507：真实 agy 1.5.30 隔离 app 的两轮 subagent/checkpoint 会话完成 fork 验收（新会话只含第一轮、追问只基于第一轮、搜索/token/reload、二次 fork、源 sha 不变）；capability 翻 true 并更新过时注释/descriptor/能力测试。

**未被覆盖的部分 = 范围第 6 条最后一个分号项「清理旧 ACP session/fork 死代码」**，以及与它同向的 `## 非目标` 逐字项「不使用 native ACP session/fork 作为产品 fork 路径」「不做旧 ACP fork service 的产品接线」所要求的负臂。退出条件 AC-507 与它的 AC 记录只写到「更新过时注释/descriptor/能力测试」；没有任何一条在域 AC 的 title/expect 要求删除/退役旧 ACP fork 代码，也没有任何一条断言产品 fork 路径零 `session/fork` 帧。

### 为何现有在域 AC 集不覆盖它（读数，不是推断）

- 在域 AC 集 = AC-504 / AC-505 / AC-506 / AC-507 四条：`grep -l '^goal: GOAL-062' goals/AC-*.md`。
- 逐字检索：`grep -n "死代码\|session/fork\|experiment-only\|退役" goals/AC-50[4-7]-*.md` → **0 命中**（四条 AC 全无）。
- 代码读数（2026-12-14 本检出）：旧 ACP fork 仍是活文件——`server/modules/providers/list/agy/host/agy-edit-fork.service.ts`（268 行，导出 `agyEditForkService`），其唯一 ACP 动作是 `AgyAcpClient.forkSession`（`server/modules/providers/list/agy/acp/agy-acp-client.ts:343`，发出 `session/fork`）；但 `grep -rn "agy-edit-fork.service\|agyEditForkService\|AgyEditForkService"` 在 `server/ src/ shared/` 除该文件自身外 **0 引用** ⇒ 死代码。edit-and-resend 已改走 `agy-sessions.provider.ts:233 this.historyEdit.applyEdit(...)`（private-store 事务），不再经过它。
- 判官输入面：`buildSufficiencyPrompt`（`/home/yale/.claude/plugins/marketplaces/quay/plugin/scripts/goal-driver.ts:1238`）把 goal title + `## 退出条件` + 全部 `## 范围` 节 + 在域 AC 的 (id,title,expect) 交给判官，并逐字要求 judge the AC set against the scope section。
- 确定性读数（本轮按 `sufficiencyCacheKey` 的同一 canonical JSON 复算，不是照抄 prompt）：key = `3dd48000b10676ae54b37f1e1c31d2740e8e4bebe0159f93e0c1fb64ccd5ab64`，与 `.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-062"].key` 逐字相同；该 key 在 `.quay/goal-sufficiency-cache.json` 的裁决 = `insufficient` @ `2026-12-14T07:32:49.546Z`。`.quay/goal-round.jsonl` round 750 / 751（`07:34:58.284Z` / `07:39:25.188Z`）对 GOAL-062 的 `goal-sufficiency` 均为 `{"verdict":"insufficient"}`（round 749 `07:30:45.083Z` 为 `not-evaluated` cause `samples-disagree`；两次独立取样一致后才写入确定裁决）；followup `since=2026-12-14T07:34:58.282Z`、`filedAt=2026-12-14T07:39:23.797Z`（= 本跟进实例被发起的时刻，本提案即其产物，故不是 phantom key）。
- 结论：只要「清理旧 ACP session/fork 死代码」这一项没有任何在域 AC 承载，判官对范围第 6 条的读法不会变成 covered，goal 结构上无法翻 achieved。

### 候选新 AC（建议 AC-508，编号待人工分配）

- `goal: GOAL-062`、`kind: criterion`、`status: active`、`phase: pre-merge`。
- **title（建议逐字）**：`旧 ACP session/fork 死代码退役：产品 fork 路径零 session/fork 帧，旧 fork service 移除或标 experiment-only`
- **criterion（裸单命令，逐字）**：

```
bash -c 'f=server/modules/providers/tests/agy-fork-retired-acp-session-fork.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec npx tsx --tsconfig server/tsconfig.json --test "$f"'
```

- **expect**：该测试在 target 树上断言：(i) 产品模块（从 `server/modules/providers/provider.routes.ts` 与 provider registry 可达的源码）没有任何 `import` 指向 `agy-edit-fork.service.ts`，且该文件被删除或在首段以 `@experiment-only` 明确标注；(ii) 产品 fork 路径（`sessionsService.forkSessionById` → `AgyProvider.fork` → private-store branch 核）在注入的 fake ACP client 上录制到的 `session/fork` 帧数 = 0，`session/new` 只用于 target provider id 分配；(iii) `AgyAcpClient.forkSession` 被删除，或仅被标为 experiment-only 的模块引用；(iv) 旧 `session_edit_fork_sources` **读取**路径可保留用于旧会话兼容（不在本 AC 判红范围）；(v) `npm run typecheck`、`architecture-ratchet`、`server-import-cycle-budget`、`provider-runtime-contract` 全绿。取假形态：把 `agy-edit-fork.service` 重新 import 进产品路径 ⇒ 红；让 fork 路径调用 `AgyAcpClient.forkSession` ⇒ fake ACP 录到 1 帧 `session/fork` ⇒ 红；把 legacy `session_edit_fork_sources` 读取删掉（若纳入同一测试）⇒ 旧会话 fixture 红。
- **建议的退出条件文本改动（由人/被授权路径落地）**：在 `## 退出条件` 增加上面这条 AC-508，并把末段「四条 AC 同时 achieved…」改为「五条 AC 同时 achieved…」。

### 为什么选 (a) 而不是 (b)

范围第 6 条这一项不是「写得比本目标应承担的更多」：本目标的前提就是 native ACP `session/fork` 是 split store、不能作为产品 fork 路径（`## 非目标` 逐字），而这一前提只有把旧 ACP fork 入口真正退役才对产品成立；保留一个活的、零引用的 `session/fork` 发射器，与「绝不走 native ACP fork」的声明互相矛盾，且下一次重构很容易把它误接回产品面。缺的不是要求，而是没有一条在域 AC 去要求「旧 ACP fork 入口已退役、产品路径零 `session/fork` 帧」。因此选 (a)。

### 与在飞任务的关系（去重）

<!-- dedup-ref -->
`grep -l "GOAL-062" tasks/*.md` 只命中四条实现任务：`gap-agy-private-store-rewrite-core`（ready，AC-504）、`gap-agy-private-store-fork`（todo，AC-505）、`gap-agy-fork-provider`（todo，AC-506）、`gap-agy-fork-real-acceptance`（todo，AC-507）。它们都**不是**「新增 AC / 改退出条件」的提案；`gap-agy-fork-real-acceptance` 的 Plan 第 7 步确实计划「删除或标记 experiment-only 旧 …死代码」，但那是 AC-507 任务内的实现步骤，AC-507 的 criterion/expect 并不要求它——这正是本提案要补的判据面。`grep -rn "AC-508" tasks/ goals/` → 0 命中（AC-508 尚不存在）。据此：无重复提案，独立立案（separate：提案面 vs 实现面，验收不同）。

### 粒度

本任务只提议一条 AC + 退出条件文本映射，不改 `src/`、`server/`、`shared/` 模块图，不与上述四条实现任务的文件编辑并行（实施阶段由人决定并入 AC-507 任务或另开任务）。`task-granularity-advice.js --touches tasks/gap-goal-062-retire-old-acp-session-fork-dead-code-ac.md --touches goals/AC-508-agy-old-acp-session-fork-dead-code-retirement.md --json` → `peers: []`、`mentions: []`。

## AC

- [x] AC1 提案正文逐字引用 GOAL-062 `## 范围` 第 6 条与退出条件 AC-507 条，并给出「在域 AC 集 = {AC-504, AC-505, AC-506, AC-507}、无一条命中『死代码 / session/fork / experiment-only / 退役』」的确定读数（grep 计数 + `sufficiencyCacheKey` 复算 = `3dd48000…` + cache 裁决 `insufficient` + round 750/751）。（待外部：本任务停在 needs-human，由人 yale 裁定）
- [ ] AC2 若采纳：由被授权的 goal 写入路径创建 `goals/AC-508-*.md`（`goal: GOAL-062`、`kind: criterion`、`status: active`、`phase: pre-merge`），criterion/expect 与提案逐字一致；`quay goal show AC-508 --json` 读回一致。（待外部：执行者不得代写 goal store）
- [ ] AC3 若采纳：`## 退出条件` 增加 AC-508 条并把「四条 AC 同时 achieved」改为「五条 AC 同时 achieved」；在 goal 判据 worktree 里 `sh -c '<AC-508 criterion>'` 直跑，红先行（测试文件缺失 ⇒ exit 1 且点名路径），实现后退出 0。（待外部：退出条件文本由人裁定，判据落地后实测）
- [ ] AC4 若采纳后的第一个完整 goal 轮：`.quay/goal-round.jsonl` 中 GOAL-062 的 `goal-sufficiency` 为 `{"verdict":"covered"}`，且 `.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-062"]` 消失；同轮 GOAL-062 在域 AC 计数为 5。（待外部：driver 跑一轮）
- [ ] AC5 本任务未写 goal store、未改 `goals/*.md`、未翻任何 GOAL/AC 状态：本任务落地提交的 `git show --name-only --format= <commit>` 只列出 `tasks/gap-goal-062-retire-old-acp-session-fork-dead-code-ac.md`，不列任何 `goals/` 路径；`quay goal show GOAL-062 --json` 的 status 仍为 `active`、`statusLog` 与立案前逐字一致。

## DoD

- 人裁定（采纳 / 否决并给出理由）写进 `## Resolution`；本任务不得以「已提议」完结。
- 采纳时必须用**台账读数**证明闭合，而不是「AC 文件存在」：同一轮 goal-round 记录里 GOAL-062 在域 AC 从 4 条变 5 条、`goal-sufficiency.verdict` 由 `insufficient` 翻 `covered`、且 AC-508 的 criterion 在判据 worktree 退出 0 —— 三者同轮成立才算闭合。
- 否决时必须写出理由，并说明范围第 6 条该项将如何另改（例如从 `## 范围` 移除并另立独立清理任务），同时保持 goal 不因 AC-504..AC-507 单独达成而翻 achieved。
- ⛔ 执行者不写 goal store、不改 `goals/*.md`、不翻任何 GOAL/AC 状态；本任务全部实质动作在人的裁断之后。

## Touches

- tasks/gap-goal-062-retire-old-acp-session-fork-dead-code-ac.md
- goals/AC-508-agy-old-acp-session-fork-dead-code-retirement.md (new)

## Resolution

**2026-12-20，人 yale 授权收尾 → `superseded`（不以 `done` 结案）。**

- **处置**：本提案已被实际落地的 AC-508 消费。提案本身没有被采纳成新任务，故不是完成；再次派发只会重开一个已闭合的裁定。
- **提案要补的那条 AC 已经存在且 achieved**：`goals/AC-508-旧-acp-session-fork-死代码退役-产品-fork-路径零-session-fork-帧-旧-fork-s.md` → `goal: GOAL-062`、`status: achieved`；其 criterion 为 `agy-fork-retired-acp-session-fork.test.ts`，expect 明确接受「旧 fork service 被删除**或在首段以 @experiment-only 明确标注**」。
- **代码面读数（develop）**：`server/modules/providers/list/agy/host/agy-edit-fork.service.ts` 首段为 `EXPERIMENT-ONLY (AC-507): the native ACP session/fork experiment.`，与 AC-508 接受的退役形态一致；产品 fork 路径已不再走该文件。
- **GOAL-062 已是 `achieved`**（`goals/GOAL-062-*.md` 的 frontmatter `status: achieved`），其范围第 6 条末项不再缺在域承载。
- **本任务 AC 的去向**：AC1 是立案时的快照读数，保留原样；AC2–AC5 都以「若采纳」为前提，本次裁定为不再新增 AC，因而永远不成立。
- **未做 / 未声称**：未写 goal store、未改 `goals/*.md`、未翻任何 GOAL/AC 状态。
