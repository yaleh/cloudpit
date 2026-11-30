---
id: gap-routine-architecture-analysis-dup-readtextquietly-four-copies
title: "architecture-analysis: Four byte-identical 7-line
  readTextQuietly(response):Promise<string> helpers across the ASR adapters;
  each is 3 statements/28 tokens, below archguard's defau"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
Four byte-identical 7-line readTextQuietly(response):Promise<string> helpers across the ASR adapters; each is 3 statements/28 tokens, below archguard's default 6-statement AND 50-token floor, so the instrument reports 0 groups — at its own documented lower reading (3/20) this is the 4-member group.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796039503861` · ts `2026-11-30T11:51:43.861Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readTextQuietly`
- 涉及文件：
- `shared/asr/list/dashscope-omni-relay/dashscope-omni-relay.asr-provider.ts:267`
- `shared/asr/list/dashscope-omni/dashscope-omni.asr-provider.ts:616`
- `shared/asr/list/multimodal/multimodal.asr-provider.ts:545`
- `shared/asr/list/openai-compatible/openai-compatible.asr-provider.ts:137`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Export one readTextQuietly from an existing shared/asr contract module (asrContract.ts is 786 lines and must stay <800 per the oversize ratchet; transcriptionWire.ts has headroom) and import it in the four adapters; AC: grep 'function readTextQuietly' shared/asr/list returns 0 and archguard_detect_duplicates stays at 0 groups.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-30T11:51:43.861Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-readtextquietly-four-copies`（routine `architecture-analysis`，runId `architecture-analysis-1796039503861`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `shared/asr/list/dashscope-omni-relay/dashscope-omni-relay.asr-provider.ts`
- `shared/asr/list/dashscope-omni/dashscope-omni.asr-provider.ts`
- `shared/asr/list/multimodal/multimodal.asr-provider.ts`
- `shared/asr/list/openai-compatible/openai-compatible.asr-provider.ts`
- `tasks/gap-routine-architecture-analysis-dup-readtextquietly-four-copies.md`