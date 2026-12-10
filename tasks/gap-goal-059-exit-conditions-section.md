---
id: gap-goal-059-exit-conditions-section
title: GOAL-059 正文 0 个 `##` 标题、退出条件写成行内散文 ⇒ 机械层每轮判 insufficient；提议（选型
  b）把退出条件/范围提升为逐字小节（AC-487..492 无缺口，不加 AC）
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
  needs_human_cause: human-adjudication
  park_reason: "跟进提案（GOAL-059 充分性 verdict=insufficient，实例
    key=049e21b04455b399df912c3ea09bf700daa78b268ca00486dcfcffd594df2e21，since=\
    2026-12-10T06:18:18.460Z）：根因不是 AC 集缺口，而是 GOAL-059 正文 0 个 ## 标题、退出条件写成行内散文 ⇒
    goal-driver 的 exitConditionsText() 读成空 ⇒ 机械层直接判
    insufficient、语义判官从未运行。本任务只提议修订退出条件/范围文本结构（选型 b），不新增 AC、不改 goals/*.md、不改任何
    GOAL/AC 状态。须人裁定后由被授权的 goal 写入路径落地。"
---
## Proposal

**选型 (b)：修订 GOAL-059 的退出条件 / 范围文本结构** —— 把目标正文里四段行内散文提升为逐字 `## 背景` / `## 范围` / `## 非目标` / `## 退出条件` 小节，**不新增 AC、不删弱任何退出义务、不改 `goals/*.md`、不改任何 GOAL/AC 状态**（落地由被授权的 goal 写入路径 + 人裁定执行）。

### 未被覆盖的部分（逐字引用）

GOAL-059 正文第 22 行，逐字为：

> 退出条件：AC-487 至 AC-492 六条同时 achieved，且充分性判官判 covered，目标才 achieved；任一红、not-evaluated 或超时都保持 active。其中 AC-492 需要已登录的真实 codebuddy，属外部前置，未完成前目标不得判达成。

标题里的三个退出面同样是逐字的：「resident 优先」「能力矩阵如实」「未测项留 not-evaluated」。

真正未被覆盖的不是 AC 集，而是**退出条件节本身能否被机械层读到**：整份正文 `grep -c '^#'` = **0**（一个 `## ` 标题都没有），四段全是行内散文。

### 为何现有 AC 集被判 insufficient（读数，不是推断）

- 机械层要求**非空的 `## 退出条件` 小节**。运行中插件 `plugin/scripts/goal-driver.ts` 的 `extractSections()`（:1157）用逐字标题正则 `##[ \t]+(退出条件[ \t]*)\r?\n(...)`；退出条件刻意不开 `allowHeadingSuffix`（:1153 注释）。`exitConditionsText()`（:1173）与 `hasExitConditions()`（:1179）因此对 GOAL-059 返回 `""` / `false`；`goalSufficiencyVerdict()`（:1201）的第一条 `if (!hasExitConditions(...)) return "insufficient";`（:1205）在语义判定入口**之前**短路，语义判官从未被咨询。
- 台账：`.quay/goal-round.jsonl` round 85（2026-12-10T06:18:18.461Z）与 round 86（06:23:33.893Z）均记 `{"sufficiency":{"goal":"GOAL-059","verdict":"insufficient"}}`，reason=`sufficiency=insufficient（在域 AC 6 条）`——无任何语义 judge 产物。
- `.quay/goal-sufficiency-followup.json` 记 GOAL-059 `key=049e21b04455b399df912c3ea09bf700daa78b268ca00486dcfcffd594df2e21`、`since=2026-12-10T06:18:18.460Z`、`filedAt=2026-12-10T06:23:31.500Z`（filedAt 由 driver 在 launch 时预置即消耗，不是既有任务）。
- 同形态先例：`gap-goal-003-exit-conditions-section` 与 `gap-goal-047-exit-condition-heading-suffix-unreadable`（均 done）是同一配方：让正文标题符合逐字契约，把判定交回语义判官。

### 为什么 AC 集本身没有缺口（6↔6 映射）

在域 AC 集恰为 AC-487…AC-492 六条，与退出条件逐字点名的六条**一一对应**：

- AC-487 → 实测契约与 fake ACP harness（六条中的第 1 条）
- AC-488 → provider 注册与只读面（auth/models/MCP/skills/transcript）
- AC-489 → resident ACP 多轮宿主（标题「resident 优先」）
- AC-490 → 三选项权限请求接审批、无人值守不挂起
- AC-491 → 7 权限模式 / descriptor / logo / i18n / capability 逐字一致（标题「能力矩阵如实」）
- AC-492 → 真实 app 隔离验收 + not-evaluated 缺口如实保留（标题「未测项留 not-evaluated」）

退出句本身写的「AC-487 至 AC-492 六条同时 achieved」就是这六条；再加一条 AC 只会重复既有判据或造出一条非 AC 人工门，**不会让机械层读到退出条件节**。

### 为什么选 (b) 而不是 (a)

缺的是**结构**，不是内容。新增 AC 不能改变 `hasExitConditions` 的读数；退出条件文本也没有「要求本 goal 承担过多」的地方需要削。正确动作是把已有义务写成逐字可解析的小节，并保留全部义务原文。

### 建议的修订文本（供人裁定；由被授权的 goal 写入路径落地）

把第 16–22 行的四段行内散文按下列小节重排，**每段文字逐字保留**（可仅在 `## 范围` 小节增加一条 6↔6 映射清单，不改变任何要求）：

```markdown
## 背景

背景：…（第 16 行原文逐字）

## 范围

范围：…（第 18 行原文逐字）
- AC-487 … AC-492：…（6↔6 映射，仅为可追溯性，不新增要求）

## 非目标

非目标：…（第 20 行原文逐字）

## 退出条件

- AC-487 至 AC-492 六条同时 achieved，且充分性判官判 covered，目标才 achieved；任一红、not-evaluated 或超时都保持 active。
- AC-492 需要已登录的真实 codebuddy，属外部前置，未完成前目标不得判达成。
```

约束：`## 退出条件` 这一行必须**逐字**（允许行尾空白），不能带任何后缀；外部前置句与「任一红…保持 active」逐字保留，**不许靠删掉外部前置来让目标可达成**。

### 影响面与边界

只要正文仍是 0 个 `##` 标题，`goalSufficiencyVerdict()` 每轮机械短路成 `insufficient`、语义判官永远不跑 ⇒ GOAL-059 永远卡 `active`，且每轮重复一条无人消费的裁决。本任务只提议文本修订：⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态。

<!-- dedup-ref -->去重/粒度：`task-granularity-advice --touches <本任务两个 Touches>` 返回 `peers: []`、`mentions: []`（无同机制在飞任务，选择 separate）。同形态先例 `gap-goal-003-exit-conditions-section` 与 `gap-goal-047-exit-condition-heading-suffix-unreadable` 只作配方参考，不是本任务的前置。

## Needs-Human

阻碍原因：GOAL-059 充分性 insufficient：正文缺非空 ## 退出条件 节

人需裁定：采纳本结构化修订（选型 b），或改为新增 AC（选型 a），或改措辞；裁定写入本任务 `## Resolution`。

## Resolution

**人（yale）2026-12-10 裁定：采纳选型 (b)**，并在本会话「检查，说明如何推进」后以「采纳 (b)，授权落地」授权本会话 agent 经被授权的 goal 写入路径（Provider ABI）落地。

- **裁定内容**：把 GOAL-059 正文的四段行内散文提升为逐字 `## 背景` / `## 范围` / `## 非目标` / `## 退出条件` 四个小节；不新增 AC、不删弱任何退出义务、不改 GOAL/AC 状态、不改其它 goals 文件。
- **实测依据**：GOAL-059 正文 `grep -c '^#'` = 0；0.34.0 插件 `goalSufficiencyVerdict()` 在 `hasExitConditions` 处短路；round 108–112 每轮 `sufficiency=insufficient（在域 AC 6 条）`；`goal-sufficiency-cache.json` 无 GOAL-059 条目。用同版本导出函数对照：现行 body → `insufficient`，四小节形态 → `not-evaluated`（进入语义判定），且 `buildSufficiencyPrompt` 同时携带退出条件与 `## 范围`。
- **AC 集无缺口**：在域 6 条与退出条件点名的 AC-487…AC-492 一一对应（AC-487..490 achieved，AC-491/492 active），故不选 (a)。
- **落地形态**：以同日 GOAL-060 为模板；`## 退出条件` 为裸标题；「任一红…保持 active」与外部前置句逐字保留；`## 范围` 仅追加 6↔6 映射清单，不新增要求。 `## 退出条件` 末尾另加一行逐条点名 AC-487…AC-492 的可追溯行——提案建议文本只在「AC-487 至 AC-492」范围句里点及两端，AC3 的 grep 契约要求节内逐条出现六个 id，本行由此而来（不新增要求，如实登记这处偏差）。

## AC

- [x] AC1 人（yale）已裁定采纳 / 改措辞 / 不采纳，裁定记录写入本任务 `## Resolution` 小节（待外部）
- [x] AC2 修订落地后 `f=$(ls goals/GOAL-059-*.md); grep -c '^## 退出条件$' "$f"` 输出 1，且 `sed -n '/^## 退出条件$/,/^## /p' "$f" | sed '1d;$d' | grep -q '[^[:space:]]'` 退出 0（节体非空）（待外部）
- [x] AC3 修订后节内逐条点名 AC-487…AC-492，且外部前置句逐字保留：`f=$(ls goals/GOAL-059-*.md); sec=$(sed -n '/^## 退出条件$/,/^## /p' "$f"); for n in 487 488 489 490 491 492; do printf '%s\n' "$sec" | grep -q "AC-$n" || exit 1; done; printf '%s\n' "$sec" | grep -q 'AC-492 需要已登录的真实 codebuddy，属外部前置，未完成前目标不得判达成'` 退出 0；取假形态：删掉外部前置句或把标题写成 `## 退出条件（…）` 时必红（待外部）
- [x] AC4 修订合入并跑过一轮 goal-driver 后，`.quay/goal-round.jsonl` 中 GOAL-059 最新 `goal-sufficiency` verdict 不再是无语义产物的机械短路形态（reason 不再是 `sufficiency=insufficient（在域 AC 6 条）` 一类），且 `.quay/goal-sufficiency-cache.json` 出现新 key 的裁决条目或 round log 给出语义结论（待外部）
- [x] AC5 落地只改 GOAL-059 正文结构：`git diff --name-only develop...HEAD | grep -E '^goals/AC-'` 无输出、本 goal 正文之外的 goals 文件无改动；AC 集数量仍为 6（待外部）

## DoD

由**被授权的 goal 写入路径**（而非本 agent）真实修改 `goals/GOAL-059-*.md`：新增逐字 `## 背景` / `## 范围` / `## 非目标` / `## 退出条件` 四个小节，全部义务原文逐字保留；并在其后的**真实 round log** 上读到 GOAL-059 的充分性裁决不再由那组未改的输入产生（机械短路消失且语义判官获得一次真实判定机会）。仅有本任务的文本改动、而无 `goals/GOAL-059-*.md` 的真实操作与后续 verdict 观察不算完成。承重性由三件事正面证明：(a) 缺口被指名——修订前 `grep -c '^#'` = 0、`exitConditionsText` = `""`，修订后 `## 退出条件` = 1 节且节体非空；(b) 落地后 `hasExitConditions` 为真、机械层不再短路；(c) 外部前置句与「保持 active」条款逐字保留，未被「删掉要求」式达标。本任务由跟进 agent 只提议：不改 `goals/*.md`，不改任何 GOAL/AC 状态。

## Touches

- goals/GOAL-059-codebuddy-provider-接入-resident-优先-能力矩阵如实-未测项留-not-evaluated.md
- tasks/gap-goal-059-exit-conditions-section.md

## Evidence

2026-12-10 落地与实测（人 yale 在「检查，说明如何推进」后选择「采纳 (b)，授权落地」；本会话执行）。

**修订前（缺口被指名）**

- `goals/GOAL-059-*.md` 正文 `grep -c '^#'` = **0**（无任何 `##` 小节）。
- round 85/86（06:18/06:23Z）与 108–114（08:32–08:57Z）GOAL-059 的 `goal-sufficiency` 均为 `sufficiency=insufficient（在域 AC 6 条）`；sufficiency 相位 0–1ms（机械短路；round 114 为 1ms）。
- `.quay/goal-sufficiency-followup.json` key = `049e21b04455b399df912c3ea09bf700daa78b268ca00486dcfcffd594df2e21`（06:18:18Z 起未变）；`.quay/goal-sufficiency-cache.json` 284 条中无 GOAL-059 key。

**落地路径（只改目标正文，经 Provider ABI）**

- `quay goal write GOAL-059 --origin <原文逐字> --body <新 body>` → commit `659685cdc`「goals: GOAL-059 field:origin,body by cli:2611614」；`git show --name-only 659685cdc` 只含 `goals/GOAL-059-*.md` 一个文件。
- 任务裁定经 `quay task edit … --body-file` 写入 `## Resolution` → commit `36cbf7533`，只改本任务文件。
- 落地形态：`## 背景` / `## 范围` / `## 非目标` / `## 退出条件` 四小节（同日 GOAL-060 模板）；`## 退出条件` 为逐字裸标题；「任一红、not-evaluated 或超时都保持 active」与「AC-492 需要已登录的真实 codebuddy，属外部前置，未完成前目标不得判达成」逐字保留；`## 范围` 追加 6↔6 映射（仅可追溯性）。
- 与提案的一处偏差（如实登记）：提案建议文本只在「AC-487 至 AC-492」范围句里点及两端，AC3 的 grep 契约要求节内逐条出现六个 id；故在 `## 退出条件` 末尾增加一行逐条点名 AC-487…AC-492 的可追溯行，未改任何义务或外部前置。

**AC 实测**

- **AC2**：`grep -c '^## 退出条件$'` = **1**；`sed -n '/^## 退出条件$/,/^## /p' … | sed '1d;$d' | grep -q '[^[:space:]]'` 退出 0（节体非空）。
- **AC3**：节内 `AC-487`…`AC-492` 六个 id 全部命中；外部前置句逐字命中；退出 0。假形态：标题写成 `## 退出条件（…）` 时同一逐字正则 `grep -c '^## 退出条件$'` = 0（必红）；删掉外部前置句时该固定串 grep 不命中（必红）。
- **AC4**：round **115**（2026-12-10T09:05:11.739Z）GOAL-059 `goal-sufficiency` = **`sufficiency=covered（在域 AC 6 条）`**，sufficiency 相位 **9084ms**（语义判官实跑；round 114 为 1ms 机械短路）；`.quay/goal-sufficiency-cache.json` 出现新 key `68f817aef5d081a87efec385970c509a5fd9ae5a87bf67999645a8f02a2047ba` = `{"verdict":"covered","ts":"2026-12-10T09:00:45.627Z"}`——该 key 由新 body（退出条件 + `## 范围`）与真实 AC-487…492 的 (id,title,expect) 重算逐字节一致；`.quay/goal-sufficiency-followup.json` 中 GOAL-059 条目已删除（`entries: {}`，not-insufficient ⇒ 过期实例清除）。
- **AC5**：`git diff --name-only develop...HEAD | grep -E '^goals/AC-'` 无输出；commit `659685cdc` 只含 GOAL-059 一个 goals 文件；在域 AC 仍为 **6** 条（AC-487…AC-492）。
- 时序说明：round 114（08:57:47Z）仍是机械短路、round 115 为首个语义裁决轮次（sufficiency 相位 9s）；即首个读到新 body 的轮次是 115，收尾读数取该轮。
