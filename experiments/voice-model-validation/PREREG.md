# PREREG — Voice 小模型验证：冻结真实语音语料、参考、上下文档位与门槛

状态：**FROZEN（首次模型运行前冻结）**。冻结时间 = 本文件的 git 首次提交时间
（`git log -1 --format=%ct -- experiments/voice-model-validation/PREREG.md`）。冻结之后改判据 =
登记为偏差（deviation），不得静默改；模型输出必须晚于冻结时间，`check-prereg.mjs` 机械校验这一点。

corpusId: `voice-corpus-0c2e455b90e9b149`

关系：GOAL-066 退出条件 1 的载体；下游三个模型任务（lfm3 / qwen3-asr / moss）只读本文件与
`manifest/voice-corpus.json`，不重新选样、不重算参考。

## 1. 语料与样本 (corpus & samples)

- 来源：本机 `~/.cloudpit/voice-data`（本次只取 `providerId = dashscope-omni-relay` 的记录，即
  当前生产 relay 的真实输入），190 条记录中 96 条同时具备音频与 `finalText`。
- 选样：`select-corpus.mjs` 按分层配额选 48 条（40–50 区间内），每层内按 `ts` 降序、`recordId` 升序
  取最近样本；manifest 按 `ts` 升序输出。样本 id 就是 `recordId`。
- 语料读数：48 条，总时长 1130.5 s，单条 0.4–59.82 s；时间范围 2026-10-23 .. 2026-12-15。
- 分层（`stratum` 为配额归属，`tags` 可多重）：short-instruction 8、medium 12、long-dictation 10、
  identifier-dense 6、self-correction 5、code-switch 5、quiet-noise 2。
- `quiet-noise` 不是纯静音：最近的 relay 记录里没有纯静音样本；本层取 RMS/峰值最低的 2 条真实录音
  （低信噪/轻声），用来观察幻觉与空输出。纯静音不在本语料内，另作合成探针时不能混入本 manifest。
- 原始音频：`/data/home/yale/voice-validation-data/audio/<recordId>.wav`（仓库外，0700/0600）。
  manifest 只保留 id / 相对音频路径 / sha256 / bytes / durationSec / providerId / ts / stratum / tags，
  **不含任何转写文本**。
- 参考（仓库外 `/data/home/yale/voice-validation-data/references.json`）分两层，明确不混同：
  - **逐字层 `verbatim`** = 记录中该段音频的基线 ASR 输出（relay `qwen3.8-omni-flash`）。
    它是 baseline-asr-of-record，**不是独立人工金标**；本窗口没有人工逐字转写。
  - **意图层 `intent`** = 记录中的 `finalText`（relay 改写后的最终编辑框文本，语义意图；可能包含
    此前轮次的编辑框内容）。不得把 `intent` 当逐字参考。
- 二次复核：对排序索引 `% 5 === 0` 的 10 条（20.8%）做 cross-layer diff（逐字层 vs 意图层，
  归一化 Levenshtein 相似度），结果写进 `references.json` 的 `secondPass`；9 条相似度 < 0.5 标记
  `flaggedForHuman: true`。这是机械交叉复核，**不是人工重听**；标记项在打分报告里必须披露。
- 既有补充语料，不进入本 manifest：8 条 TTS 仍在本仓库 `experiments/voice-trim/fixtures/`（合成语音，
  已有自身 hash 与参考）；466 段金标语料原在 `tc-verify/corpus/voice-index-loop/`，本机已不存在
  （见 `tc-verify/corpus/REBUILD-20261118.md`），无法加入，也不以近似数据冒充。

Frozen sample ids（与 manifest 逐一相符）：

<!-- sample-ids:begin -->
```
1030736d-8d30-41e1-b4b4-c55111485876
724825fd-57e3-4388-bad3-23352fb2b353
02e8fa2d-c2be-40db-8f02-80240d3fd87a
323b9a44-6585-4ffa-8e0f-bd666ff525a3
4c610892-c4fe-4875-ac9a-2f60499bd899
a20395a9-0f97-4d0c-ac2a-be534350c67f
d95519a1-a956-4dc9-ba72-1708a781c9c4
c944ec1f-9c35-4ce0-91a7-b4ae90ca9838
c489be83-1fdb-4873-bddc-46436669a709
82a59c35-7ef7-4631-a916-e4f02fb78773
967cb292-6ed0-4c0e-82f4-69cc6afe80ec
970202a0-c4c2-4480-a2f4-35abc1cf9189
d3452ff3-8bff-4d70-9a79-3e3c11ad06b2
072756ad-6339-4332-993c-d8c3493dff3d
05405094-41bc-445e-ad87-7025f67be8f0
34b4b172-485e-48a9-8f8f-6f664b5afa73
fca38c4a-d129-44b6-889a-b1b6d8c25c91
26c00c47-d651-43e5-a796-a5b437aa9e79
08a9b7d6-3cbb-4dd6-92d5-7c49d7d2c0f6
82c2b87a-b5d0-41f7-9d8a-7162f32fc51a
f39cdaa3-2047-484d-be6d-83ed64297520
6ce1c033-ccd4-4713-923c-f801ee34e670
de4c6397-7c3f-4c4e-bf75-568ceed0130c
3606ac2a-b399-49e9-9d52-e6f56988d3c7
1f7065c7-0428-418b-be8e-63e524641347
ea5ccd30-7cec-48b7-bc0f-5aebc7e0e1a6
504e543c-da32-4aa9-9a57-8d40e141ec5a
f4219b29-bf32-43cb-bca4-4add28e24727
b8a4e1a3-6423-4595-8936-16acf9a09e1a
6be80bf3-e4b1-438f-a27e-dabd1376575c
474ec22e-78e1-46f0-9e53-069f73cce9ae
8bee6b7d-b633-4f6e-ab99-9f4066681d3d
f2797072-487a-442f-9b3c-f5103cee53ff
c15769e8-13d3-450c-9d8f-bdb1e8616c63
edca28bd-e9ea-4c06-ba9b-d3972e73091c
ae2b5d7f-594b-47c7-bf7a-30185618cdf7
24681cbc-6406-485a-85b1-2cd2af529c98
7eff30e2-70f6-43f4-9d0b-31221e9a1b73
e1ca9648-6344-4aab-8d98-854c815cbdef
16e7fd26-595a-4545-9034-27b752136551
79ed8147-adbe-469c-b82e-f2e32c48d2f4
a6fd6f82-45ee-4c91-9c05-986d2626ca5c
35f82058-eb45-46c9-9923-9f5de88bbf65
172d1aff-f35f-4397-853a-c14188d5299e
17afaeac-71d6-4ec9-ad88-322cc06bae8a
1895cb7c-9397-4bcd-977d-0604fe58db26
11c4d569-0084-4021-8b54-1c9644a958e3
ac28f977-8584-4e3e-a2a8-4a3caa3b4c76
```
<!-- sample-ids:end -->

## 2. 臂 (arms)

每个模型都跑同一批 48 条样本、同一顺序、greedy/温度 0。三个上下文档位在冻结时生成在仓库外；
下表同时是 `check-prereg.mjs` 校验的 context pack 冻结表（文件相对 data root）：

| tier | file | sha256 |
| --- | --- | --- |
| no-context | contexts/no-context.json | c8608f3a2a75da902a976295e863ee43650105679a3219c879d1106196a22a79 |
| oracle-hotwords | contexts/oracle-hotwords.json | 11cd3a87598fd5ee0c490c7dd67dd034f14405241dd585a38f83ab92432e369b |
| project-index-hotwords | contexts/project-index-hotwords.json | 05fa70c363276740ce55b9ca4594cb17a5d0d7c4a93eb8802c0aa1f2550cde35 |

- **A0 `no-context`**：system 只放转写/整理指令，user 只放音频（或 ASR 接口的 audio 字段）。
  hotwords 为空数组。
- **A1 `oracle-hotwords`**：system = A0 指令 + `oracle-hotwords.json` 的 26 个热词。
  词表从**参考**提取，是诊断用的上界，**不可部署**（生产拿不到参考）。
- **A2 `project-index-hotwords`**：system = A0 指令 + `project-index-hotwords.json` 的 64 个热词。
  词表从冻结时的真实 `git ls-files` / `tasks/*.md` / `goals/*.md` / `task/*` 分支生成，不使用参考，
  是可部署的近似。
- 不把用户 profile、历史对话或 relay 当时未保存的 context 当作正向上下文；最近 `voice-data` 没有
  保存当时的 context，因此不得声称重放了当时上下文。
- 各 harness 必须记录两份 system 文本的实际放置（system turn / prompt 后缀），并断言 hotwords 臂
  的请求确实包含热词（下游任务各自的测试）。

## 3. 指标 (metrics)

对每个模型 × 每个臂 × 每条样本计算，逐样本在前、聚合在后：

- **CER（中文，按字符）与 WER（英文，按词）**：对 `verbatim`（基线 ASR）计算，作为**配对相对参考**；
  报告必须显著标明这是 relative reference，不是独立金标。归一化：全半角、空白、中英标点、
  数字写法统一后再算。
- **标识符保真**：参考中提取的标识符（热词/文件名/ID）逐字命中率；插入错误标识符单独计数。
- **有害错误**：凭空插入、漏掉否定/数字、替换成错误标识符、把静音/噪声说成内容。
- **语义 ✅/◐/❌**：以 `intent` 为语义目标，由固定 judge 模型（revision 记录）逐条判；❌ 必须给出理由。
- **上下文回声**：输出原样复述 system 热词或指令的比例；区分“命中正确标识符”与“回声”。
- **延迟与内存**：p50/p90、峰值 RSS；CPU/本地数值**不代表生产**，不作为 go 门槛。
- **N 与置信区间**：N=48；比例类读数给 Wilson 95% CI，不拿单点百分比外推。

## 4. 门槛 (thresholds)

门槛按“每个模型/臂”判定，**任何一条不满足即 no-go**；冻结后不得放宽：

1. 配对非劣：候选的 CER/WER 不高于基线 + 0.02（绝对）。
2. 标识符保真：不低于基线 − 0.05；插入错误标识符数不高于基线。
3. 有害错误数不高于基线。
4. no-context 臂的上下文回声/凭空插入 ≤ 2% 样本；hotwords 臂只有在提高标识符保真且不增加
   有害错误时才算有增益。
5. 语义 ✅+◐ 比例不低于基线 − 0.05。
6. 可复跑：JSONL 条数 = 48 × 臂数，每条含模型 revision/hash、量化、promptVersion、arm、
   latency/内存（或 not-evaluated）。

- **go**：六条全部满足。
- **no-go**：任一不满足。
- **not-evaluated**：见第 6 节；not-evaluated 不等于 go，也不参与“满足”计数。
- 只报聚合不报逐样本 = 未完成；只用单个百分比外推 = 未完成。

## 5. 排除规则 (exclusions)

- 非 `dashscope-omni-relay` 记录（53 条）、缺 `finalText` 的 relay 记录（41 条）、不可解析记录（0 条）。
- 音频解码失败、sha256 与 manifest 不符、`recordId` 重复、基线文本为空/只剩标点的记录。
- 单条时长 > 60 s（本批最大 59.82 s，未触发）。
- 纯静音不存在于本批 relay 记录；`quiet-noise` 用最低能量真实录音代替，不合成、不冒充。
- 466 段金标与 8 条 TTS 不进入本 manifest（理由见第 1 节）；不得把它们与 48 条真实样本混在一起
  做同一份 CER 聚合。

## 6. not-evaluated 规则

- 模型权重缺失、revision/hash/bytes 不匹配、运行时不可用（无 GPU 且 CPU 不可行）、llama.cpp 等
  运行时拒绝音频输入：对应模型/臂标 `not-evaluated: <具体原因>`。
- 基础设施失败（进程被杀、OOM、网络代理不可达）不等于模型能力；该样本重跑，不能记 0 分。
- not-evaluated 臂不进入 go/no-go 的“满足”集合；缺资源不得放宽门槛，也不得写成 go。
- 报告与裁决必须列出每个 not-evaluated 的臂与原因；goal 不因 not-evaluated 判 achieved。

## 7. 冻结与完整性 (freeze & integrity)

- 本文件首次提交后，`check-prereg.mjs` 用 `git log -1 --format=%ct` 取冻结时间，并要求
  `<data root>/out/` 下没有任何文件的 mtime 早于该时间；没有输出时明确打印 `no model output yet`。
- `check-prereg.mjs` 同时校验：PREREG 的 48 个样本 id 与 `manifest/voice-corpus.json` 逐一相符、
  manifest 每条有 sha256/duration/tags、外部音频与 references 的 hash/权限、三个 context pack 的
  sha256 与上表一致、data root 为 0700、references/音频/context 为 0600。
- 重跑 `select-corpus.mjs` 必须从原始 `voice-data` 复算相同 manifest 字节（选样与 JSON 序列化均为
  确定性；manifest 不含时间戳等易变字段）。
- 生产路径零改动：`server/`、`src/`、`shared/`、`package.json` 不在本任务 diff 内；`git ls-files`
  不因本任务新增音频或模型权重（仓库既有实验 fixture 与本任务无关，见任务 Evidence 的双读数）。
- 原始音频、references、context packs、模型权重全部在仓库外：
  `/data/home/yale/voice-validation-data/`（0700）、`/data/home/yale/models/voice-validation/`。
