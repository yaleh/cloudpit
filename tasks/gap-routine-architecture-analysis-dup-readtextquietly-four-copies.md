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
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-readtextquietly-four-copies`（routine `architecture-analysis`，runId `architecture-analysis-1796039503861`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
- 复核：在任务 worktree 上用 archguard 0.1.45 `detectDuplicates(root, sources, options)`（插件 npm-cache 正本）复现 finding —— 修复前 `shared/asr/list` 3/20 得到 4 成员组 `b833dad620bcea93`（恰好四个适配器的 `readTextQuietly`），默认 6/50 为 0 组，与 finding 陈述一致。
- 处置：`shared/asr/contract/transcriptionWire.ts` 导出唯一 `readTextQuietly`（commit `1dc96ace5`），四个适配器删除本地副本改为 import。
- 读数 1：`grep -rn 'function readTextQuietly' shared/asr/list | wc -l` → `0`；唯一实现位于 `shared/asr/contract/transcriptionWire.ts`。
- 读数 2（修复后）：
- L_D archguard duplicates: groups=0 minStatements=6 minTokens=50 scope=shared
- L_D archguard duplicates: groups=0 minStatements=6 minTokens=50 scope=src,server,shared
- L_D archguard duplicates: readTextQuietly_members=0 minStatements=3 minTokens=20 scope=shared/asr/list
- 3/20 下 `shared/asr/list` 仍有 1 个与 finding 无关的既有 2 成员组（`sensevoiceEngineStatus`/`wasmEngineStatus`，hash `3b4186e4f75d0476`），修复前即存在，不在本任务范围。
- 回归：`npm run typecheck` 绿；`vitest run src/shared/asr/tests/multimodalAdapter.test.ts` 28/28 绿；`node --test` 四个 ASR 脚本探针 43/43 绿。

## Touches
- `shared/asr/list/dashscope-omni-relay/dashscope-omni-relay.asr-provider.ts`
- `shared/asr/list/dashscope-omni/dashscope-omni.asr-provider.ts`
- `shared/asr/list/multimodal/multimodal.asr-provider.ts`
- `shared/asr/list/openai-compatible/openai-compatible.asr-provider.ts`
- `shared/asr/contract/transcriptionWire.ts`
- `tasks/gap-routine-architecture-analysis-dup-readtextquietly-four-copies.md`