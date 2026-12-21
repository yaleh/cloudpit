---
id: gap-target-speaker-realtse-tfmap-offline-quality
title: REAL-TSE tfmap_context_100 CPU 离线同语料质量评估
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-target-speaker-tse-model-comparison
---
## Proposal

在冻结 Round1 同语料上真实评估 REAL-TSE 官方预训练模型 `tfmap_context_100` 的 mixture+reference 波形提取能力及 CPU 成本。必须以官方 REAL-TSE/Wesep 实现和权重为对象，不替换成 WeSep2024、VoxLock 或其他嵌入/分离模型；本工作仅评估，不训练、不改产品/Settings。负分或不胜当前模型是可接受的实验结果，不能用未运行或计划代替证据。

<!-- dedup-ref -->
相关但机制不同：`gap-target-speaker-tse-model-comparison` 已 done，提供只读的冻结语料、配对 evaluator 与 VoxLock/WeSep/USEF 实测基线；本任务只读复用其已集成并经校验的工具和产物，不更改其代码、报告或 AC。SoloSpeech 的运行模型与本任务不同。granularity instrument 对本任务文件集返回 peers=[]、mentions=[]，因此独立建项；仅共享同一冻结数据不构成 Touches 重叠。

## Plan

1. 准入与来源固定。检查官方仓库 `https://github.com/REAL-TSE/wesep-real-tse`，核实实际的 `tfmap_context_100` 配置、checkpoint、模型构造和真实 `evaluate.py --pretrain MODEL_DIR --mixture MIX --enroll REF --output OUT` API；钉完整源码 commit、配置与权重 SHA-256/字节数、发布方 digest（若发布方提供）、代码及全部依赖/权重许可原文。REAL-TSE 声明的 Apache-2.0 不能替第三方 WeSpeaker 等组件许可作保证。官方 bundle `https://drive.google.com/uc?export=download&id=1M4UqK2A2EeHmQ0pCevYqBgaYn3RvklgC` 仅允许准备阶段按需下载。若实际 ID/API、资产或许可无法证实，记录准确 blocker 并保持未完成；不得猜文件、改用别的 checkpoint 或把 public download 当许可。

2. 输入和比较固定。只读校验 `$HOME/.local/share/claudecodeui/voice-tse-round1/manifest.json` SHA-256 `e89dff7e648908c69140dbea68e3eeebd2955151d717417a2ed0ac2a0b603b54`，5 clean、20 原 mixture（8 user/12 corpus）、5 个既存显式参考及各原窗口/WAV/float32 PCM hash。用户确认的两条参考仍分别是 `72722c13-8d2e-4e8d-a8fe-0f2ea072792f-0.wav` samples [0:48000] 与 `e1230f2d-2f9c-4509-a1d2-11111862816e-0.wav` samples [3849:51849]；完整身份必须从 manifest 取，禁止自动选 enrollment、换窗或重混。只读消费已落地 `gap-target-speaker-tse-model-comparison` 的 evaluator、同语料 WeSep/USEF/VoxLock 结果并逐项核验身份/hash，不编辑上游文件。所有旧样本/代码/报告保持只读。

3. 仅对实际 `tfmap_context_100` 做 CPU inference，预先声明并验证官方模型输入/重采样/时域尺度语义；不得用其他 backend 冒名。报告 20/20、8 user 主组、12 corpus、overall 和 by-SNR 的 paired SI-SDRi、raw SNR、target retention、interferer-projection proxy；说明算法、固定声明延迟、静音/非有限处理、dtype、时长、增益与采样率。禁止 oracle-best delay、事后 gain-fit/峰值归一化。same-crop ASR 仅在有合法精确 crop GT 时称真值，否则明确 clean-ASR text-agreement proxy 非 GT，拒绝旧 full-transcript CER/WER。

4. 安全、复现与资源。下载/解包各自放入新空目录，先检查第三方代码/归档；自写脚本放可信独立目录，Python 使用 `-I` 并显式加载可信代码，不从下载 cwd 导入。仅 prepare 可联网获取必要公开代码/权重；推理与 ASR 需实际 deny-network 且失败关闭，无上传/外部 ASR/API/telemetry，不创建任何 GPU runtime。设置数值磁盘、RAM、总时限及逐 clip checkpoint，单模型串行、最多 4 inference threads；记录实际 host/load/PSI、CPU/wall、RSS、load time、cold/warm 和 1、4 线程重复基准（各至少两次），区分模型加载和推理，报告分位数。whole-file RTF 不得被称为实时流式保证。不可满足预算或缺资源则留下 blocked/resume，不能削要求冒充成功。

5. 为每个实际评测 clip 留下输出及输入/参考/输出 hashes、模型加载/执行收据和可重算报告；私有音频、权重、代码、输出与报告只放新目录 `$HOME/.local/share/claudecodeui/voice-tse-realtse-offline/` 下独立 runID（目录 0700、文件 0600），绝不进仓库/工作树。测试覆盖 tamper、缺失/fake、错误模型 ID、自动 enrollment、网络阻断、配对统计和资源边界。旧资产前后哈希一致；测试媒体也只放仓库外。

## AC

- [ ] AC1：`python3 -I -m unittest discover -s experiments/voice-tse-realtse-offline/tests -p test_eval.py -v` exit 0；测试拒收缺失/篡改 manifest、窗口/PCM hash、假输出、错误 backend/model ID、自动 enrollment、私有路径泄漏、网络请求和统计重算不符，并验证配对 user/corpus/SNR 组及资源边界。测试通过不替代真实推理。
- [ ] AC2：`python3 -I experiments/voice-tse-realtse-offline/run_eval.py --prepare --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1` exit 0；preregistration 固定 manifest SHA、5/20/5 输入身份/hash/原窗口、8/12 分组、实际上游工具和只读基线身份、REAL-TSE 完整 commit、确切 `tfmap_context_100` API/config/checkpoint hashes、发布方 digest/大小（可得时）、依赖与代码/权重/第三方许可证据及评分前资源预算。重复 prepare 只校验或拒绝覆盖；无法确定来源/许可时不得伪报 exit 0 完成准入。
- [ ] AC3：`python3 -I experiments/voice-tse-realtse-offline/run_eval.py --run --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1` exit 0；由官方 `tfmap_context_100` 对固定 20 mixtures + 显式 references 真实推理产生恰好 20 个独立输出（8 user+12 corpus），记录每样本实际权重加载、API 调用、CPU/线程/耗时及完整 hashes；不能由 mock、旧输出、别的模型或部分样本满足。
- [ ] AC4：`python3 -I experiments/voice-tse-realtse-offline/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1 --require-real-full-run` exit 0；独立验证 20/20 分组、模型/权重/config/输入/参考/输出身份及哈希，重新计算逐项和汇总质量指标，并拒绝 blocked、伪造 provenance、缺项或改写产物。
- [ ] AC5：`python3 -I experiments/voice-tse-realtse-offline/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1 --check-scoring --check-baseline` exit 0；核对与已集成 WeSep、USEF、VoxLock 的同 item/reference/SNR 配对，分别报告 8 user、12 corpus、20 overall、by-SNR；SI-SDRi/raw SNR/retention/projection proxy 可重算，只用预声明 delay、无 oracle/gain-fit；ASR 正确区分 exact-crop GT 与非 GT proxy。
- [ ] AC6：`python3 -I experiments/voice-tse-realtse-offline/check_eval.py --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1 --check-execution --check-private --check-readonly` exit 0；真实推理/ASR deny-network、无外传/交互/GPU runtime，CPU 线程≤4，报告至少两次 1-thread 和 4-thread 基准的冷/暖加载与推理资源读数；新私有产物权限为 0700/0600，仓库无本实验媒体/权重，冻结输入及旧实现/报告 hash 前后相同。
- [ ] AC7：`python3 -I experiments/voice-tse-realtse-offline/run_eval.py --check --out "$HOME/.local/share/claudecodeui/voice-tse-realtse-offline" --run-id same-corpus-v1` exit 0，等价执行 AC4–AC6；README 记载无人值守 prepare/run/check、预算/续跑、模型与许可边界、CPU 读数和结果限制；最终代码上真实全跑并记录每条命令退出码和 run/artifact identities。负质量分可完成，有 blocker/未实跑不可完成。

## DoD

最终代码及记录经严格 checker 证明对固定 20 条执行了真实、独立、CPU-only `tfmap_context_100` 推理并保留全部可复核原始输出、provenance、指标、配对分组报告和私有 artifacts；1/4 线程 benchmark、隐私、网络阻断和旧输入只读条件真实满足。测试、准备、单样本或意图不算完成；性能/质量胜负不作准入门槛。缺权重、许可、资源或完整运行即保持未完成，写精确 blocker/续跑依据，不降低 AC、不伪造结果、不改生产设置、不手工推进生命周期。

## Touches

- experiments/voice-tse-realtse-offline/run_eval.py (new)
- experiments/voice-tse-realtse-offline/check_eval.py (new)
- experiments/voice-tse-realtse-offline/backend.py (new)
- experiments/voice-tse-realtse-offline/candidates.json (new)
- experiments/voice-tse-realtse-offline/requirements.lock (new)
- experiments/voice-tse-realtse-offline/README.md (new)
- experiments/voice-tse-realtse-offline/tests/test_eval.py (new)
- tasks/gap-target-speaker-realtse-tfmap-offline-quality.md
- ~/.local/share/claudecodeui/voice-tse-realtse-offline/ (new)

## ADR-007 dark-axis record

该轴仍暗,理由:本任务只增加 `experiments/voice-tse-realtse-offline/` 下独立 Python 离线研究实验，不修改 TS 产品依赖图或服务端架构机制；不虚构 L_D/L_G 读数，最终报告记录实际实验及验证结果。
