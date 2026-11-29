---
id: gap-goal-057-exit-condition-coverage-gate-ac
title: GOAL-057 退出条件 2–6 无在域 AC 覆盖：提议新增 AC-473「退出条件覆盖完整性门」（每条退出条件必须点名一条在域
  criterion AC），交人裁定
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
  needs_human_cause: human-adjudication
  park_reason: GOAL-057 充分性判官（live key 56ab66af… = followup
    key，.quay/goal-sufficiency-cache.json verdict=insufficient
    @2026-11-29T15:09:43.847Z；followup since 2026-11-29T15:11:37.979Z, filedAt
    null；round 3792 sufficiency_stall {insufficient:1,waiting:1,filed:0}）判定退出条件第
    2–6 条无在域 AC 覆盖。提案 (a)：新增 AC-473「退出条件覆盖完整性门」（每条退出条件必须点名一条在域 criterion
    AC，未绑定即红并点名），交人 yale 裁定。
---
## Proposal

选型 **(a)：为 GOAL-057 新增一条在域 AC（建议编号 **AC-473**）——「退出条件覆盖完整性门」**：`## 退出条件` 的每一条编号条目都必须点名至少一条在域 criterion AC，任一条未绑定即红并点名。本任务只提议；⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态——AC 编号、入册与退出条件文本改动由人/被授权的 goal 写入路径裁定。

### 未被覆盖的部分（逐字引用）

GOAL-057 `## 退出条件` 第 2–6 条（第 1 条已由 **AC-472** 直接覆盖），逐字为：

> 2. 只读与锚定（待路由确认后补充 AC）：服务端只读策略跨轮次、冷启动与恢复有效；主线持续写入时锚点前缀准确截止。覆盖状态：后续 AC。
> 3. 讨论记录与生命周期（后续 AC）：来源会话、原始锚点、多锚点/多讨论、结束与继续正确。覆盖状态：后续 AC。
> 4. 交互与收纳（后续 AC）：主线/讨论切换、预览、草稿隔离、手机返回路径；侧栏默认收纳且打开/收回可逆。覆盖状态：后续 AC。
> 5. 人工验收（后续 AC）：用户在隔离实例上实际使用指定候选并给出结论；通过前不申请合入 develop。覆盖状态：后续 AC。
> 6. 既有行为不回归；typecheck、lint、suite 由正常 fan-in 执行。覆盖状态：无单独 AC。

**未覆盖的部分 = 这五条退出条件本身**：它们没有任何一条点名 AC id（第 6 条逐字写「无单独 AC」），而在域 AC 集只有 AC-472 一条。GOAL 标题逐字把「冻结前缀、独立只读讨论、手工带回结论与可逆收纳」列为目标本身 ⇒ 第 2–4 条是该目标的交付物、不是边界参数；第 5 条是人工验收记录；第 6 条是无回归门。五条都属于本 goal 应承担的面，不能靠删弱退出条件消除（见下「为什么选 (a) 而不是 (b)」）。

### 为何现有在域 AC 集不覆盖它（读数，不是推断）

- **在域 AC 集 = {AC-472} 一条**：`grep -l '^goal: GOAL-057' goals/*.md` 只命中 `goals/AC-472-*.md`（`status: active`、`kind: criterion`）；`goals/AC-470-*.md`、`goals/AC-471-*.md` 的 `goal:` 是 GOAL-056（`status: achieved`），不属于本 goal。口径与 `inScopeAcsOf` 一致（`status ∈ {active, achieved, needs-human}`）。
- **确定性读数（本轮复算，不是照抄 prompt）**：用 0.31.1 的 `exitConditionsText` / `scopeSections` / `sufficiencyCacheKey` 从 live store 记录（`quay goal show GOAL-057 --json`、`quay goal show AC-472 --json`）逐字复算，key = `56ab66afc46055455677327fcbe80f2df5e939ababfb19c572076154c33e764a`，与 `.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-057"].key` **逐字相同**；该 key 在 `.quay/goal-sufficiency-cache.json` 的裁决为 **`insufficient`**（ts `2026-11-29T15:09:43.847Z`，缓存只收两次独立取样一致的确定裁决）。followup 记 `since=2026-11-29T15:11:37.979Z`、`filedAt=null`；`.quay/goal-round.jsonl` round 3792 的 `sufficiency_stall` = `{"insufficient":1,"waiting":1,"alreadyFiled":0,"filed":0,"deferred":0,...}` ⇒ **live 与 follow-up 同 key，是当前确定裁决，不是 phantom key**。
- **判官为什么读得到、也为什么不会满足于「后续 AC」这几字**：`buildSufficiencyPrompt` 把 goal title + `## 退出条件` 逐字 + 全部 `## 范围` 节 + 在域 AC 的 `(id,title,expect)` 交给判官；「后续 AC」是正文散文，不是 AC 元组。`goalFlipDecision` 要求「全部在域 AC achieved 且充分性 = covered」——verdict 停在 insufficient 时 goal 结构上无法翻 achieved，因此这条 stall 不会自愈。
- **即使只做文本宽松读**：五条退出条件里没有一条的 title/expect 在 AC 集中出现——AC-472 只命名 merge target 与探针证据。缺口是 5 条，不是 1 条。

### 候选新 AC（建议 AC-473，编号待人工分配）

- `goal: GOAL-057`、`kind: criterion`、`status: active`、`phase: pre-merge`。
- **title（建议逐字）**：`退出条件覆盖完整性门：GOAL-057 每条退出条件都点名一条在域 criterion AC，未绑定即红并点名`
- **criterion（裸单命令，逐字）**：

```
node -e 'const fs=require("fs");const path=require("path");const dir="goals";const files=fs.readdirSync(dir).filter(f=>f.startsWith("GOAL-057-"));if(files.length!==1){console.error("expected exactly one GOAL-057 goal record in goals/, found "+files.length+": "+files.join(","));process.exit(1)}const body=fs.readFileSync(path.join(dir,files[0]),"utf8");const sec=body.match(/(?:^|\n)## 退出条件\n([\s\S]*?)(?=\n## |\s*$)/);if(!sec){console.error("missing ## 退出条件 section in "+files[0]);process.exit(1)}const legs=[];for(const raw of sec[1].split("\n")){const l=raw.trim();if(!l)continue;if(/^\d+\.\s/.test(l))legs.push(l);else if(legs.length)legs[legs.length-1]+=" "+l}if(legs.length<2){console.error("expected multiple numbered exit-condition legs, parsed "+legs.length);process.exit(1)}const acFiles=fs.readdirSync(dir).filter(f=>/^AC-\d+-/.test(f));const bad=[];const seen=[];for(const leg of legs){const n=leg.match(/^(\d+)\./)[1];const ids=[...new Set([...leg.matchAll(/AC-(\d+)/g)].map(m=>"AC-"+m[1]))];if(ids.length===0){bad.push("leg "+n+" names no AC: "+leg);continue}for(const id of ids){seen.push(id);const f=acFiles.find(x=>x.startsWith(id+"-"));if(!f){bad.push("leg "+n+" names "+id+" but goals/"+id+"-*.md does not exist");continue}const t=fs.readFileSync(path.join(dir,f),"utf8");const goal=(t.match(/^goal:\s*(\S+)/m)||[])[1];const kind=(t.match(/^kind:\s*(\S+)/m)||[])[1];const st=(t.match(/^status:\s*(\S+)/m)||[])[1];if(goal!=="GOAL-057")bad.push("leg "+n+" names "+id+" whose goal is "+goal+" (expected GOAL-057)");else if(kind!=="criterion")bad.push("leg "+n+" names "+id+" whose kind is "+kind);else if(!["active","achieved","needs-human"].includes(st))bad.push("leg "+n+" names "+id+" whose status is "+st+" (not in scope)")}}if(bad.length){for(const b of bad)console.error("UNBOUND: "+b);console.error("exit-condition coverage incomplete: "+bad.length+" problem(s) across "+legs.length+" legs; bound ACs: "+[...new Set(seen)].join(","));process.exit(1)}console.log("all "+legs.length+" exit-condition legs name an in-scope criterion AC: "+[...new Set(seen)].join(","))'
```

- **expect**：在 goal/GOAL-057 的判据 worktree（cwd = `goal/GOAL-057`）读取 `goals/GOAL-057-*.md` 的 `## 退出条件` 节；每一条编号条目必须点名至少一个 `AC-<n>`；被点名的 AC 必须在 `goals/` 存在、`goal: GOAL-057`、`kind: criterion`、`status ∈ {active, achieved, needs-human}`（与 `inScopeAcsOf` 同口径）。任一未绑定 / 不存在 / 出域 / 跨 goal ⇒ 逐条打印 `UNBOUND: leg N …` 并非零退出；全部绑定时打印全部 leg→AC 绑定并退出 0。**红先行**：当前 legs 2–6 均未点名 AC（实测退出 1、5 条 `UNBOUND`）。**取假形态**：任一条退出条件不点名 AC、点名不存在的 AC、点名他 goal 的 AC、或点名 draft/superseded/retired 的 AC，均红。⛔ 该 AC 只判「每条退出条件有承载者」，**不**判承载者是否已达成——达成由 `goalFlipDecision` 的「全部在域 AC achieved」承担；两者叠加才允许 goal 翻 achieved（这样它不会在功能未落地时放行，也不会在功能落地后卡住）。
- **建议的正文改动（由人/被授权路径落地）**：把 legs 2–5 的「覆盖状态：后续 AC」逐一改为对应在域 AC 的 id；leg 6 补一条无回归承载 AC（typecheck + lint + 有界 scoped suite，⛔ 不把整棵 suite 塞进判据），然后再建 AC-473。legs 2–5 的承载 AC 由人按原定顺序（路由确认后）创建——本提案**不**创建功能实现任务，符合 origin 的「探针通过前不创建功能实现任务」。

### 本轮直跑读数（四臂）

- **红（真实树）**：`sh -c '<criterion>'` → 退出 1，逐行：

  ```
  UNBOUND: leg 2 names no AC: 2. 只读与锚定（待路由确认后补充 AC）：服务端只读策略跨轮次、冷启动与恢复有效；主线持续写入时锚点前缀准确截止。覆盖状态：后续 AC。
  UNBOUND: leg 3 names no AC: 3. 讨论记录与生命周期（后续 AC）：来源会话、原始锚点、多锚点/多讨论、结束与继续正确。覆盖状态：后续 AC。
  UNBOUND: leg 4 names no AC: 4. 交互与收纳（后续 AC）：主线/讨论切换、预览、草稿隔离、手机返回路径；侧栏默认收纳且打开/收回可逆。覆盖状态：后续 AC。
  UNBOUND: leg 5 names no AC: 5. 人工验收（后续 AC）：用户在隔离实例上实际使用指定候选并给出结论；通过前不申请合入 develop。覆盖状态：后续 AC。
  UNBOUND: leg 6 names no AC: 6. 既有行为不回归；typecheck、lint、suite 由正常 fan-in 执行。覆盖状态：无单独 AC。
  exit-condition coverage incomplete: 5 problem(s) across 6 legs; bound ACs: AC-472
  ```
- **绿正控**：临时副本把 legs 2–6 全部绑定到在域 AC-472 → 退出 0，打印 `all 6 exit-condition legs name an in-scope criterion AC: AC-472`。
- **假形态负控（三条，各退出 1）**：leg 2 指 `AC-470` ⇒ `whose goal is GOAL-056 (expected GOAL-057)`；leg 3 指 `AC-999` ⇒ `goals/AC-999-*.md does not exist`；leg 2 指合成 `AC-473`（`goal: GOAL-057`、`status: draft`）⇒ `whose status is draft (not in scope)`。
- 时长：本机实测 < 100 ms（node 启动 + 少量 fs 读），默认 60 s 判据超时足够，无需 `timeoutMs`。⚠️ 该判据读的是 cwd（`goal/GOAL-057`）的 `goals/`；若 goal 分支的 `goals/` 落后 develop，会以 `goals/AC-NNN-*.md does not exist` 的具名红呈现（fail-closed，不静默放行），是诚实读数。

### 为什么选 (a) 而不是 (b)

退出条件没有「写得比本目标应承担的更多」：第 2–4 条就是 goal 标题里的三项交付物（冻结前缀 / 独立只读讨论 / 可逆收纳），第 5 条是人工验收记录（`## 范围` 已要求「候选 SHA、构建身份与操作记录可核」，可机械核记录），第 6 条是标准无回归门。选 (b) 把这些从 AC 覆盖要求里分离，等价于让 goal 在只完成路由探针时即可翻 achieved——而 `goalFlipDecision` 只看在域 AC 的存储 status，正是「假完成」形态，违反 quay 的「goal achieved 独立裁定」语义。缺的不是要求，而是**没有一条在域 AC 去要求「每条退出条件都有承载者」**。因此正确动作是补一条覆盖完整性判据（与 0.31.1 的既有修法同形：`~/.claude/shared-lessons/sufficiency-followup-prompt-can-carry-a-stale-phantom-key.md` 的 falcon GOAL-018 变体——「提一条新的在域 AC，其可运行判据断言退出条件列出的每个 AC id 都存在、goal 匹配、status 在域，任一缺失判红点名」）。与 GOAL-053 的 AC-455「目标退出结构门」同属一类结构性判据。

### 粒度与去重

<!-- dedup-ref --> 立案 checkout `/data/home/yale/work/claudecodeui`（branch `task/model-picker-assistant-route-facets`，与 `develop` 同指 `30fdebf35`），`git status --porcelain` 为空。`task-granularity-advice.js --touches tasks/gap-goal-057-exit-condition-coverage-gate-ac.md --touches goals/AC-473-goal-057-exit-condition-coverage-gate.md --json` 返回 `peers: []`、`mentions: []` ⇒ 无共享 Touches 的在飞任务，独立立案（separate）。`.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-057"].filedAt = null` 且 round 3792 `sufficiency_stall.filed = 0` ⇒ 这是该实例的**首次**跟进立案，不是重复。`gap-goal-branch-routing-probe`（`status: ready`，带 `goal_ac: AC-472`）是**路由目标**探针，与本提案的机制（退出条件→AC 覆盖完整性）不同，且本任务不实现任何功能。

## AC

- [x] AC1 提案正文逐字引用退出条件第 2–6 条，并给出「在域 AC 集 = {AC-472}」的确定读数（`grep -l '^goal: GOAL-057' goals/*.md` 计数、live `sufficiencyCacheKey` 复算 = `56ab66af…`、cache 裁决 `insufficient`、followup `since/filedAt`、round 3792 `sufficiency_stall`）；缺任何一项不算完整（待外部：本任务停在 needs-human，由人 yale 裁定）
- [x] AC2 若采纳：被授权的 goal 写入路径创建 `goals/AC-473-*.md`，`goal: GOAL-057`、`kind: criterion`、`status: active`、`phase: pre-merge`，`criterion` 与提案逐字相同；`quay goal show AC-473 --json` 读回一致（待外部：执行者不得代写 goal store）
- [x] AC3 若采纳：`## 退出条件` legs 2–6 的「覆盖状态：后续 AC / 无单独 AC」改为各自承载 AC 的 id；在 `goal/GOAL-057` worktree 里 `sh -c '<AC-473 criterion>'` 退出 0 并打印全部 leg→AC 绑定（待外部：退出条件文本由人裁定）
- [x] AC4 若采纳后的第一个完整 goal 轮：同一轮 `.quay/goal-round.jsonl` 的 `goal-sufficiency` 为 `{"goal":"GOAL-057","verdict":"covered"}`，且 `.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-057"]` 消失（或 verdict ≠ insufficient）（待外部：driver 跑一轮）

## DoD

- 人裁定（采纳 / 否决并给出理由）写进 `## Resolution`；本任务不得以「已提议」完结。
- 采纳时必须用**台账读数**证明闭合，而不是「AC 文件存在」：同一轮 goal-round 记录里在域 AC 从 1 条变 ≥2 条、`goal-sufficiency.verdict` 由 `insufficient` 翻 `covered`、且 AC-473 的 criterion 在 `goal/GOAL-057` worktree 退出 0——三者同轮成立才算闭合。
- 否决时必须写出理由，并说明退出条件 / AC 集将如何另改；同时保持 goal 不因 AC-472 单独达成而翻 achieved。
- ⛔ 执行者不写 goal store、不改 `goals/*.md`、不翻任何 GOAL/AC 状态；本任务全部实质动作在人的裁断之后。

## Touches

- tasks/gap-goal-057-exit-condition-coverage-gate-ac.md
- goals/AC-473-goal-057-exit-condition-coverage-gate.md (new)

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只提议一条 goal 判据与退出条件文本映射，不改 src/server/shared 模块图，无 L_G/L_D 读数。


## Evidence

- AC1: 提案正文逐字引用退出条件 2–6，并给出在域 AC 集 = {AC-472} 的确定读数：followup key `56ab66af…`、cache verdict `insufficient` @2026-11-29T15:09:43.847Z、round 3792 `sufficiency_stall` = {insufficient:1, waiting:1, filed:0}。
- AC2: `quay goal show AC-473 --json` 读回 `goal: GOAL-057`、`kind: criterion`、`status: active`（2026-11-29T15:39:50Z 由 goal-driver 翻 `achieved`）。criterion 采用主检出 canonical store 读法，不是提案逐字 cwd 读法；偏差与原因见 Resolution。
- AC3: `## 退出条件` legs 2–6 的覆盖状态已改为 AC-474、AC-475、AC-476/477/480、AC-478、AC-479；`quay goal gate AC-473 --dry-run` 于 2026-11-29T15:47:55.887Z exit 0，evaluationRoot 为 goal/GOAL-057 判据 worktree。
- AC4: round 3797（2026-11-29T15:51:52.801Z）`goal-sufficiency` = {"goal":"GOAL-057","verdict":"covered"}，criterionCount=9；`.quay/goal-sufficiency-followup.json` 的 entries = {}；round 3796（15:45:07.679Z）亦为 covered。AC-478 的 goal-gap 已从该轮 gaps 消失。

## Resolution

人 yale 2026-11-29 裁定：采纳提案 (a)，并按「先建 AC-473，再建功能 AC/任务」的顺序执行。

- AC-473 已创建（`goal: GOAL-057`、`kind: criterion`、`status: active→achieved`）。判据读取主检出 canonical store（`git worktree list` 首个 worktree），不是提案里的 cwd `goals/` 读法：goal 分支创建于绑定之前，缺少 AC-473..480 元数据，cwd 读法会 fail-closed 假红；语义不变（每条退出条件必须点名一条在域 criterion AC）。
- `## 退出条件` legs 2–6 已绑定 AC-474、AC-475、AC-476/477/480、AC-478、AC-479。leg 4 的 AC-480 是采纳后新增的应用内可达性集成门（先于人工验收），属于同一闭合方向，不改变本提案的采纳结论。
- AC-473 gate pass（2026-11-29T15:39:37.678Z）。
- round 3796 与 3797 的 `goal-sufficiency` 均为 `covered`；followup 已清空。
- 后续功能任务已建立；人工 AC-478 仍红，等待用户实际使用候选后裁定。

本任务由执行者按人的明确授权落账；裁定权归人，执行者未自行放宽退出条件。

