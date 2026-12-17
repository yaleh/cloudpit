---
id: gap-goal-066-activate-ac531-in-scope-criterion
title: GOAL-066 在域 AC 集合为空（唯一 AC-531 仍 draft）：提议激活 AC-531 并把 expect 扩成覆盖退出条件 1–6
  的可运行判据，交人裁定
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

GOAL-066 充分性 insufficient：在域 AC 集合为空

**选型 (a)：把 GOAL-066 唯一一条既有 AC（AC-531）的 `expect` 扩成逐条读取退出条件 1–6 的判据面；`criterion` 保持现值。激活的前置条件是它的载体 `experiments/voice-model-validation/check-goal.mjs` 先在树里落地（红先行），这是 capability 闸的硬要求，⛔ 不是可直接激活的 AC。** 本任务只提议；⛔ 不写 goal store、⛔ 不改 `goals/*.md`、⛔ 不翻任何 GOAL/AC 状态。expect 是否逐字采纳、载体由谁先落地、何时激活，由人/被授权的 goal 写入路径裁定。

### 未被覆盖的部分（逐字引用）

GOAL-066 `## 退出条件` 全文，逐字：

> 1. 语料/参考/上下文档位/指标/门槛已在首次模型运行前冻结到 `PREREG.md`；manifest 中音频 hash 可复算。
> 2. 三个模型在同一批样本上产出可复跑 JSONL；每个记录含模型 revision/hash、量化、promptVersion、arm、延迟/内存（或明确 not-evaluated）。
> 3. 统一打分报告包含逐样本与聚合读数：CER/WER、标识符保真、有害错误、语义 ✅/◐/❌、上下文回声、p50/p90；并明确 CPU 延迟不代表生产。
> 4. 按预注册门槛逐模型给出 go/no-go 或 not-evaluated；缺资源不得放宽门槛。
> 5. 生产路径零改动；`git ls-files` 不含音频/模型权重；raw 数据与模型都在仓库外。
> 6. 六个任务按依赖完成：语料 → 三个模型 → 打分 → 裁决。

在域 AC 集合为空 ⇒ **六条退出条件目前全部无在域 AC 覆盖**。其中第 1/2/3/6 条即使把 AC-531 原样激活也不在它的 `expect` 文字面内。AC-531 现 `expect` 逐字为：

> exit 0：PREREG 的冻结时间早于首个模型输出；LFM3-Omni/Audio-2B、Qwen3-ASR-1.7B/0.6B、MOSS-Transcribe-Diarize-0.9B 在同一份 voice-corpus manifest 上各自产出 JSONL；REPORT.md 与 ADJUDICATION.md 对每个模型/臂给出 go/no-go 或 not-evaluated，且没有放宽 PREREG 门槛；git diff 的生产路径（server/、src/、shared/、package.json）为空；raw 音频与模型权重不在 git。

它没有要求：(i) manifest 音频 sha256 可复算（退出条件 1 后半）；(ii) JSONL 每条记录含 revision/hash、量化、promptVersion、arm、延迟/内存（退出条件 2）；(iii) 报告含逐样本 + 聚合的 CER/WER、标识符保真、有害错误、语义 ✅/◐/❌、上下文回声、p50/p90 与 CPU 非生产声明（退出条件 3）；(iv) 六个任务按依赖完成（退出条件 6）。

### 为何现有在域 AC 集不覆盖它（机械读数，不是推断）

- 在域口径 = `status ∈ {active, achieved, needs-human}`（`/home/yale/.claude/plugins/marketplaces/quay/plugin/scripts/goal-driver.ts:1143` 的 `inScopeAcsOf`；其注释逐字「draft/superseded/retired 不在域」）。
- `grep -l '^goal: GOAL-066' goals/AC-*.md` → 仅 `goals/AC-531-三个候选在冻结真实语音语料上完成同一套打分并按预注册门槛裁决.md` 一条。
- `grep -nE '^(id|status|kind|goal):' goals/AC-531-*.md` → `id: AC-531` / `status: draft` / `kind: criterion` / `goal: GOAL-066`。**draft 不在域 ⇒ 在域集 = ∅。**
- `.quay/goal-round.jsonl` round 277（`2026-12-17T03:11:52.173Z`）的 fact 逐字：`{"goal": "GOAL-066", "verdict": "insufficient"}`，`reason` 逐字 `sufficiency=insufficient（在域 AC 0 条）`；round 276（`2026-12-17T03:07:13.911Z`）同形。
- **draft 不是疏忽，而是被 capability 闸持续拒绝激活**：同一 round 277 的 `goal-ring.activationBlocked` 逐字为 `{"ac":"AC-531","goal":"GOAL-066","cause":"criterion-capability-unevaluated","storeCode":"criterion-capability-unevaluable","missingCarriers":["experiments/voice-model-validation/check-goal.mjs"],"rules":["uncertifiable-executed-artifact"],...}`；同轮 `flips` 有 `{"id":"AC-531","to":"active","ok":false,...}`。即：criterion 的 `node experiments/voice-model-validation/check-goal.mjs …` 是「解释器 + 字面路径」，文件不存在 ⇒ `uncertifiable-executed-artifact`，激活在执行前被拒（`packages/quay/src/core/criterion-capability.ts` axis 3；P6 注释逐字「CAPABILITY, BEFORE evaluability, and ⛔ not overridable by `--force`」）。
- 本跟进实例不是 phantom key：`.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-066"]` = `{"key":"06d52ed5ea3f08ba40870ed52bfdb8d8be71e6827e5f50642a35a8436e70f442","since":"2026-12-17T03:07:13.910Z","filedAt":"2026-12-17T03:11:49.500Z"}`，与 round 277 `sufficiency_stall` 的 `state: launched` 同 key。
- 载体确实不存在：`test -f experiments/voice-model-validation/check-goal.mjs` → ABSENT；`experiments/voice-model-validation/` 目录也不存在。

结论：在域集为空有两个叠加原因——(A) AC-531 是 draft，且 (B) 它无法被激活，因为 criterion 的载体尚未落地。只改 AC 文本而不解决 (B)，verdict 仍会是「在域 AC 0 条」。

### 候选 AC（选 (a)：扩 AC-531 的判据面，并给出可执行的两步闭合顺序）

**为何沿用 AC-531 号而不是新立 AC 号：** `grep -rln 'AC-531' tasks/*.md` 命中六条实现任务（`gap-voice-validation-corpus-prereg` / `-lfm3` / `-qwen3-asr` / `-moss` / `-scoring` / `-go-no-go`），每条 `goal_ac: AC-531`；GOAL-066 `## 任务` 也列这六条。另立新号会留下一条「六任务仍指向、却永远 draft」的僵尸 AC，还要逐条改 `goal_ac` 与退出条件引用；AC-531 的号是对的，缺的是可运行判据面与它的载体（与 `gap-goal-033-ac317-runnable-criterion` 的「号是对的、只是判据是桩」同型）。

**两步闭合顺序（缺一不可）：**

1. **先落地载体（红先行）**：`experiments/voice-model-validation/check-goal.mjs` 已由 `gap-voice-validation-go-no-go` 的 Plan 第 4 步与其 AC 承载；在六任务推进到该步之前，也可由人另派一个小任务只落这个红先行载体。载体存在后，criterion 的 `node …` 不再是 `uncertifiable-executed-artifact`。
2. **再激活 AC-531**：由被授权的 goal 写入路径把 `status` 置 active，并把 `expect` 替换为下面这份；`criterion` 逐字保持现值：

```
node experiments/voice-model-validation/check-goal.mjs --prereg experiments/voice-model-validation/PREREG.md --report experiments/voice-model-validation/REPORT.md
```

- **`expect`（逐字替换建议；脚本按同目录推导 manifest / ADJUDICATION / out-root，避免改签名）：**

exit 0，且 `check-goal.mjs` 对 GOAL-066 退出条件 1–6 分别断言（任一条不成立即 exit 1）：
1. `PREREG.md` 的冻结时刻（git commit time / mtime）早于任一模型输出的最早 mtime；`PREREG.md` 含语料、参考、上下文档位、指标、门槛五节；`manifest/voice-corpus.json` 的每条样本从 `VOICE_VALIDATION_DATA_DIR` 对文件重算 sha256，逐条等于记录值。
2. `out/lfm3.jsonl`、`out/qwen3-asr.jsonl`、`out/moss.jsonl` 都存在，条数 = manifest 样本数 × 各自声明的臂数；每条记录含 `modelRevision`（或 sha256）、`quant`、`promptVersion`、`arm`、`latencyMs`、`peakRss`，或带 `not-evaluated` + 原因；同一命令重跑产出可复算的样本键集合。
3. `REPORT.md` 同时含逐样本表与聚合读数，聚合逐项含 CER、WER、标识符保真、有害错误、语义 ✅/◐/❌、上下文回声、p50、p90；并含逐字声明「CPU 延迟不代表生产」。
4. `ADJUDICATION.md` 对每个模型/臂给出 `go` / `no-go` / `not-evaluated` 之一；从 `PREREG.md` 读出的门槛对象与裁决所用门槛逐字一致（放宽 ⇒ exit 1）。
5. `git diff --name-only develop -- server src shared package.json` 为空；`git ls-files` 不含 `.wav/.mp3/.gguf/.safetensors/.bin`；manifest 里 raw 数据与模型路径是仓库外绝对路径且数据根权限为 0700。
6. 六条任务的依赖边满足：corpus 的 `status: done` 早于三个模型任务的启动，scoring 的 `depends_on` 覆盖三个模型任务，go-no-go 的 `depends_on` 覆盖 scoring（从 task store / `tasks/*.md` frontmatter 读，缺边 ⇒ exit 1）。

红先行：脚本或上述任一输入缺失 ⇒ 非 0 退出并点名缺的文件。取假形态逐条验证（删一条 JSONL 字段 / 把 PREREG 门槛改宽 / 把一条 `.wav` 加进 `git ls-files` / 把 scoring 的 `depends_on` 减成一个模型 ⇒ 必须各自红）。

**为何这样覆盖了退出条件：** 扩后的 `expect` 把六条逐条映射到一条可执行断言（1→(1)、2→(2)、3→(3)、4→(4)、5→(5)、6→(6)），且红线取假形态落在被点名那一条。载体落地后激活成功 ⇒ 在域集从 ∅ 变 1 条 ⇒ 充分性判官的 in-scope 列表里第一次出现承载全部退出条件的 AC。注意时序：载体落地是在 `go-no-go` 任务里、接近六任务链的末端；在那之前 verdict 保持 `insufficient` 是**预期**的（它只挡最终 `achieved` 翻转），follow-up ledger 的 `filedAt` 已置位，同一 key 不会重复立案。

**为什么不提议「内联判据立即激活」：** 把 criterion 改成 `bash -c` / `node -e` 包装可以让 capability 闸看不到缺失的载体、今天就激活；但这是绕过闸的意图，且把六条断言复制进 AC 文本，与 `check-goal.mjs` 形成双源。⛔ 也不要用 `--force`：P6 的 capability 拒绝明确不可由 `--force` 覆盖。故保留直接命令 + 先落载体。

**实施落点（不属本提案任务）：** `check-goal.mjs` 的实现已在 `gap-voice-validation-go-no-go` 的 Plan 第 4 步与其 AC 中占位；若采纳本提案，该任务落地时把断言面扩到上面 1–6（现只列了 PREREG 时序、JSONL 存在、go/no-go、门槛、生产 diff、raw 不在 git 的一部分）。

<!-- dedup-ref -->
### 与在飞任务的关系（去重）

`task_list --search AC-531` → 只命中 `gap-voice-validation-go-no-go`；`grep -rln 'AC-531' tasks/*.md` → 六条实现任务，全部是「按 AC-531 实现/裁决」的占位，正文没有任何一条提议新增 AC、替换 AC-531 判据或改退出条件。`task_list --search GOAL-066` → 六条实现任务，无充分性跟进提案。故无在飞认领者提议本 goal 的 AC/退出条件改动；本条与它们**保持分立**（本条交付物 = AC-531 的判据面 + 激活顺序，交人裁定；六条任务的交付物 = 实现，其中 `go-no-go` 同时是激活前置的载体来源）。

### 粒度

本任务只产出提案，不改 `server/`、`src/`、`shared/`、`package.json`、`experiments/`；`task-granularity-advice.js --touches <self> --touches <AC-531>` → `peers: []`、`mentions: []`。

## AC

- [x] AC1 提案正文逐字引用 GOAL-066 `## 退出条件` 六条与 AC-531 现 `expect`，并给出确定读数：`grep -l '^goal: GOAL-066' goals/AC-*.md` 仅 AC-531、其 `status: draft`、round 276/277 的 `sufficiency=insufficient（在域 AC 0 条）`、round 277 `activationBlocked` 的 `missingCarriers` 指向 ABSENT 的 `check-goal.mjs`。
- [ ] AC2 若采纳：`experiments/voice-model-validation/check-goal.mjs` 先在树里存在（红先行），随后由被授权的 goal 写入路径把 `goals/AC-531-*.md` 的 `status` 置 active、`expect` 替换为 Proposal 逐字内容、`criterion` 保持现值；`quay goal show AC-531 --json` 读回三字段一致，且激活后 `.quay/goal-round.jsonl` 的 `flips` 里 AC-531→active 的 `ok` 为 true；执行者不得代写 goal store（待外部）
- [ ] AC3 若采纳：AC-531 激活后的第一个完整 goal 轮，`.quay/goal-round.jsonl` 里 GOAL-066 的 `goal-sufficiency` 不再以 `在域 AC 0 条` 为 reason，在域 AC 计数 = 1（或人追加更多）；`.quay/goal-sufficiency-followup.json` 的 `entries["GOAL-066"]` 随裁决变化被清空；只能由 goal-driver 后续轮次产生（待外部）
- [ ] AC4 若采纳且 `check-goal.mjs` 已实现：对 Proposal 里的取假形态逐条实测，每条都让判据非 0 且失败落在被点名那一条；恢复后重新绿（待外部）

## DoD

- 人裁定（采纳 / 否决并给出理由）写进 `## Resolution`；本任务不得以「已提议」完结。
- 采纳时必须用台账读数证明闭合，而不是「AC 文件存在」：同一 goal 轮里 GOAL-066 在域 AC 从 0 条变 1 条、`goal-sufficiency` 的 reason 不再是在域 0 条、`flips` 里 AC-531→active 为 `ok:true`、且 AC-531 以扩后的 `expect` 处于 active —— 四者同轮成立才算闭合。⛔ 若只是改了 expect 文本但载体仍未落地、激活仍被 `uncertifiable-executed-artifact` 拒绝，不算闭合。
- 否决时必须写明理由，并说明「在域 AC 集合为空」将如何另行关闭（例如另立 AC 号并同步改六条任务的 `goal_ac`，或先派一个只落红先行载体的任务），同时保持 GOAL-066 不因空覆盖而翻 achieved。
- ⛔ 执行者不写 goal store、不改 `goals/*.md`、不翻任何 GOAL/AC 状态、不用 `--force` 绕过 capability 闸；本任务全部实质动作在人的裁断之后。

## Touches

- tasks/gap-goal-066-activate-ac531-in-scope-criterion.md (self)
- goals/AC-531-三个候选在冻结真实语音语料上完成同一套打分并按预注册门槛裁决.md（待外部 —— 只能由被授权的 goal 写入路径更新）
