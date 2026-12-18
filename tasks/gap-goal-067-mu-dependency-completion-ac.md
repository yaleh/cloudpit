---
id: gap-goal-067-mu-dependency-completion-ac
title: GOAL-067 退出条件「MU-01..MU-12 按依赖完成」无在域 AC 覆盖：提议新增 AC-541「MU 任务完成与依赖顺序门」，交人裁定
status: superseded
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

选型 **(a)：为 GOAL-067 新增一条在域 AC（建议编号 **AC-541**）——「MU-01..MU-12 完成与依赖顺序门」**：把退出条件里迄今无人承载的「MU 任务按依赖完成」变成一条可运行判据。本任务只提议；⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态——AC 编号、入册与退出条件文本由人 yale 或经授权的 goal 写入路径裁定。

### 未被覆盖的部分（逐字引用）

GOAL-067 `## 退出条件` 首句逐字为：

> AC-532..AC-540 全部 achieved，且 MU-01..MU-12 按依赖完成。任一未通过保持 active；合并、计划、会话记录都不算证据。

前半句由 9 条在域 AC 的「全部 achieved」自指覆盖；**未被覆盖的是后半句 `且 MU-01..MU-12 按依赖完成。`**——十二条实现任务本身是否完成、以及每条是否在其 `depends_on` 前置之后完成，在域 AC 集里没有任何一条承载。

### 为何现有在域 AC 集不覆盖它（读数，不是推断）

- **在域 AC 集 = AC-532..AC-540 共 9 条，全部 `status: active`**：`grep -l '^goal: GOAL-067' goals/*.md | wc -l` = 9。口径与 `inScopeAcsOf`（status ∈ {active, achieved, needs-human}）一致。
- **判官输入 = `(id,title,expect)` 三元组**（`buildSufficiencyPrompt`）：对 9 条 AC 的 `expect` 逐一读，出现 `MU-0` 的次数为 **9 条全 0**；出现 `tasks/` / `task-status` / `depends_on` / `done` 的次数同样 **9 条全 0**。9 条 AC 测的都是成品系统的行为切片（登录/隔离、Reader 白名单、Writer 能力、撤权、并发、账本、单用户回归、默认拒绝、全套+E2E），没有一条读任务存储，也没有一条断言 12 个任务的存在/完成/先后顺序。
- **可证伪的反例（判官看到的结构缺口）**：假设用一个单体实现一次性做出全部功能并让 AC-532..AC-540 的判据全绿，而 MU-02..MU-12 从未被派发或完成——9 条 AC 全部 achieved 的同时，退出条件后半句仍为假。AC 集合无法排除这种树，故「全部 AC achieved」不蕴含退出条件成立。
- **本轮确定裁决**：`.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-067"].key` = `14d8708729da8ffbb508c6f56ea399f4e8f42ead4f345b4260033c7780c18a8d`；`.quay/goal-sufficiency-cache.json` 中该 key 的裁决为 `{"verdict":"insufficient","ts":"2026-12-18T01:21:36.992Z"}`；round 3（`2026-12-18T01:29:42.485Z`）与 round 4（`2026-12-18T01:41:50.448Z`）的 `goal-sufficiency` 事实均为 `{"goal":"GOAL-067","verdict":"insufficient"}`。两个载体同 key ⇒ 这是当前确定裁决（`not-evaluated` 永不入缓存；入缓存即两次独立取样一致的确定裁决），不是 phantom key。
- **当前任务面读数**：12 个 MU 任务中 MU-01 = `ready`，MU-02..MU-12 = `todo`；`.quay/task-status-events.jsonl` 中没有任何 MU 任务的 `to:"done"` 事件。即退出条件后半句此刻为假，而没有任何在域 AC 会因此判红。

### 候选新 AC（建议 AC-541，编号待人工分配）

- `goal: GOAL-067`、`kind: criterion`、`status: active`、`phase: pre-merge`
- **title**：`MU-01..MU-12 按依赖完成：12 项任务全部 done，且每个依赖边先于其承载任务完成`
- **criterion（裸单命令，逐字）**：`node scripts/shared-instance/mu-completion-check.mjs --check`
- **expect**：在 workspace root（`tasks/` 与 `.quay/` 同处）读取 `tasks/MU-01.md`..`tasks/MU-12.md` 的 frontmatter `status` 与 `depends_on`，以及 `.quay/task-status-events.jsonl` 中每个任务**最后一条**状态事件：① 12 个任务文件都存在；② frontmatter `status: done`；③ 最后一条事件 `to: "done"`；④ 对每个 `depends_on: <前置>` 边，前置的 done 事件 `at` 不晚于本任务 done 事件 `at`。缺任务 / 未 done / 无 done 事件 / 依赖不存在 / 顺序违例 ⇒ 逐条打印 `MISSING` / `NOT-DONE` / `NO-DONE-EVENT` / `DEP-MISSING` / `DEP-ORDER` 并非零退出。`--json` 输出 `{tasks:[{id,status,doneAt,dependsOn}],violations:[]}`，同一输入两次运行字节相同。`.quay/task-status-events.jsonl` 不存在或不可读 ⇒ `STORE-UNAVAILABLE` 非零退出（fail-closed，不静默跳过顺序判定）。**正控**：fixture store 中 12 任务全部 done 且顺序合法 ⇒ 退出 0。**负控**：fixture 中任一任务 `todo` ⇒ 退出 1 点名；fixture 中前置的 done 时间晚于其承载任务 ⇒ 退出 1 点名该边。⛔ 该判据只验证「完成 + 依赖顺序」；每个任务自己的 AC/DoD 证据仍由任务 gate 裁定，本判据不复判、也不代替。
- **红先行**：该 criterion 在今天的树上必然红（12 个 MU 任务无一 done；事件载体中无 MU done 事件），这是诚实读数，不是失败。

### 为什么选 (a) 而不是 (b)

退出条件没有「写得比本目标应承担的更多」：「MU-01..MU-12 按依赖完成」是 goal origin 里用户明确同意的 12 项分解与依赖顺序，删掉它等于允许 goal 在只完成行为面、12 项任务一件没落地时关闭——正是「合并、计划、会话记录都不算证据」要防的假完成。缺的不是要求的强度，而是**没有一条在域 AC 去要求「这 12 项任务完成」**。因此正确动作是补一条承载判据（(a)），而不是改写退出条件（(b)）。若采纳，建议由人在 goal 文本的枚举里追加 AC-541（`AC-532..AC-541 全部 achieved`），使枚举与在域集合一致；不改枚举也不影响 `goalFlipDecision`（它遍历全部在域 AC）。

### 粒度与去重

<!-- dedup-ref --> 既有任务中与本提案同域的是 MU-01..MU-12（行为面的实现/证据任务，各自 `goal_ac` 分别指向 AC-532/533/535/536/537/539/540）、`gap-ac-534-writer-role-capability-matrix`（AC-534 的 Writer/Owner 矩阵证据）与 `gap-shared-instance-single-user-default-mode`（AC-538 的单用户开关与回归判据）：它们都是**既有 AC 的任务级证据载体**，没有一条提议新增 AC 或修改退出条件，故不重复。`task-granularity-advice.js --touches tasks/gap-goal-067-mu-dependency-completion-ac.md --touches goals/AC-541-mu-01-mu-12-dependency-completion.md --touches scripts/shared-instance/mu-completion-check.mjs --touches scripts/shared-instance/tests/mu-completion-check.test.mjs --json` 返回 `peers: []`、`mentions: []` ⇒ 独立立案（separate）。本任务不实现脚本，只交人裁定。

## Evidence

- 在域 AC：`grep -l '^goal: GOAL-067' goals/*.md | wc -l` → `9`；9 个文件首部均为 `status: active`（AC-532..AC-540）。
- `expect` 扫描：对 9 个文件取 `expect:` 到 `origin:` 之间文本，`grep -o 'MU-0[0-9]'` 每条命中数 0；`grep -cE 'tasks/|task-status|depends_on|done'` 每条命中数 0。
- 充分性载体：followup key 与 cache key 同为 `14d8708729da…`；cache `verdict: insufficient` @ `2026-12-18T01:21:36.992Z`；round 3 / round 4 的 `goal-sufficiency` 事实均 `insufficient`。
- 任务面：`task_list prefix=MU` → MU-01 `ready`，MU-02..MU-12 `todo`；`.quay/task-status-events.jsonl` 中无 MU 任务的 `to:"done"`。
- 粒度/重叠：`task-granularity-advice.js` 返回 `peers: []`、`mentions: []`，`substantiveInputs: ["scripts/shared-instance/mu-completion-check.mjs"]`。

## Needs-Human

请人 yale 裁定：采纳 / 否决（给出理由）/ 改写。采纳时由被授权的 goal 写入路径按上面的候选 AC 建 `goals/AC-541-*.md`，并（可选）把退出条件枚举扩到 AC-541；随后另立执行任务落地 `scripts/shared-instance/mu-completion-check.mjs` 与其测试。本任务不得以「已提议」完结。

## AC

- [ ] AC1 `grep -l '^goal: GOAL-067' goals/*.md | wc -l` 输出 9，且 9 个文件均为 `status: active`；`.quay/goal-sufficiency-followup.json` 的 GOAL-067 key 在 `.quay/goal-sufficiency-cache.json` 中读回 `verdict: insufficient`；两项读数与本提案正文逐字一致（待外部）
- [ ] AC2 正文逐字包含退出条件子句 `且 MU-01..MU-12 按依赖完成。`，`grep -F '且 MU-01..MU-12 按依赖完成。' tasks/gap-goal-067-mu-dependency-completion-ac.md` 命中 1 行；且正文点名 12 个 MU 任务 id 与 9 条在域 AC id（待外部）
- [ ] AC3 若采纳：被授权的 goal 写入路径创建 `goals/AC-541-mu-01-mu-12-dependency-completion.md`（`goal: GOAL-067`、`kind: criterion`、`status: active`、`phase: pre-merge`），`criterion` 逐字为 `node scripts/shared-instance/mu-completion-check.mjs --check`；`goal_get AC-541` 读回一致；该行只能由人 yale 写入（待外部）
- [ ] AC4 若采纳：该 criterion 在 workspace root 红并逐条点名 `NOT-DONE`/`NO-DONE-EVENT`，在 12 任务全 done 的 fixture store 上退出 0；负控（`todo` fixture、依赖顺序倒置 fixture、缺事件载体 fixture）各非零退出并点名（待外部）
- [ ] AC5 若采纳后的第一个完整 goal 轮：`.quay/goal-round.jsonl` 中 GOAL-067 的 `goal-sufficiency` 为 `{"goal":"GOAL-067","verdict":"covered"}`，且 `.quay/goal-sufficiency-followup.json` 的 GOAL-067 条目消失（待外部）

## DoD

人裁定（采纳 / 否决并给出理由）写进 `## Resolution`；本任务不得以「已提议」完结。若采纳，闭合必须用台账读数证明而不是「AC 文件存在」：同一轮 goal-round 中在域 AC 由 9 条变 10 条、`goal-sufficiency.verdict` 由 `insufficient` 翻 `covered`、且 AC-541 的 criterion 真实读数成立（当前树红 → 全 done fixture 绿，负控均红）——三者同轮成立才算闭合。

## Touches

- tasks/gap-goal-067-mu-dependency-completion-ac.md (self)
- goals/AC-541-mu-01-mu-12-dependency-completion.md (new)
- scripts/shared-instance/mu-completion-check.mjs (new)
- scripts/shared-instance/tests/mu-completion-check.test.mjs (new)

## Resolution

**2026-12-18T13:06+08:00（05:06Z）人 yale 指示重判停车理由 ⇒ 原停车判据已连续 6 轮转绿，本提案不再需要，撤案（superseded）。**

### 原停车理由（本任务立案时的读数）

- `goal-sufficiency` 对 GOAL-067 判 `insufficient`：followup key = cache key = `14d8708729da8ffbb508c6f56ea399f4e8f42ead4f345b4260033c7780c18a8d` @ `2026-12-18T01:21:36.992Z`；round 3（01:29:42Z）、round 4（01:41:50Z）同判。
- 推论：GOAL-067 退出条件后半句「且 MU-01..MU-12 按依赖完成。」无在域 AC 承载。

### 现读数（同一判据，逐轮回读）

- `.quay/goal-round.jsonl` round 5–10（`2026-12-18T03:58:53Z` … `04:48:43Z`）的 `goal-sufficiency` 事实全部为 `{"goal":"GOAL-067","verdict":"covered"}`（6/6 轮，无 `insufficient`）。
- `.quay/goal-sufficiency-followup.json` 的 `entries` 仅剩 `GOAL-066`；GOAL-067 条目已消失——本任务 AC5 点名的第二个条件由系统自身满足。
- 在域 AC 仍为 9 条：`grep -l '^goal: GOAL-067' goals/*.md | wc -l` → `9`。
- GOAL-067 正文退出条件子句仍在：`grep -c 'MU-01..MU-12 按依赖完成'` → `1`。即 goal 文本未改写；转绿的是充分性判官（该条件的唯一自动判据）。
- 编号冲突：本提案建议的 `AC-541` 已被 GOAL-068 的 Voxt 判据占用（`goals/AC-541-*.md` → `goal: GOAL-068`、`status: draft`），即使采纳也不能沿用该编号。

### 裁定

**superseded（撤案），不是 done，也不是「已提议」完结。**

1. 停车纪律：原 Needs-Human 点名的判据已连续 6 轮为 `covered`，属陈旧停车，不能继续挂 `needs-human` 等待。
2. 权限边界：本任务只提议新增 AC；AC 编号、入册与 goal 文本只能由人或经授权的 goal 写入路径决定。本次人 yale 要求的动作是「重判停车理由」，未授权新增 AC，因此 **未创建** `goals/AC-541-mu-01-mu-12-dependency-completion.md`、**未修改** GOAL-067。
3. 若将来仍需要机械承载「MU-01..MU-12 按依赖完成」，应另立**新编号**任务，并在 goal 退出条件枚举中同步声明；不要复活本提案的 AC-541 编号。

### 未做 / 未声称

- 未写 goal store、未改 `goals/*.md`、未翻任何 GOAL/AC 状态。
- AC1–AC5 均未勾选：AC3–AC5 以「若采纳」为前提，本次裁定为不采纳，故不成立；AC1/AC2 是提案当时的快照读数，保留未勾以如实反映它们已成历史。
- 未声称 GOAL-067 已 achieved：成立与否仍由 GOAL-067 自己的退出条件与在域 AC 裁定。
